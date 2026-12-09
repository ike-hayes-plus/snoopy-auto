/**
 * 流程执行器：按流程循环策略逐轮执行步骤，支持暂停 / 继续 / 单步 / 停止。
 *
 * - 每轮开始时读取最新配置（流程步骤、循环设置、变量、弹窗规则等），一轮之内保持不变；
 *   运行中修改配置无需停止，下一轮生效。流程被删除则结束运行。
 * - 暂停在步骤之间生效；条件等待、延时、动作轮询中会立即挂起（暂停时长不计入超时）。
 * - 单步：空闲时启动并在第一步后暂停；暂停时执行下一步后再暂停。
 * - 失败策略：abort 中止整次运行；skip 记为跳过继续；retry 重试 N 次，仍失败则中止。
 * - 看门狗：步骤超过“超时 + 宽限”仍未结束视为页面卡死；页面崩溃或卡死时恢复页面并重跑本轮，
 *   连续 MAX_RECOVERIES 次仍失败则中止。停止请求与“对话框视为失败”也经看门狗立即生效。
 * - 步骤最终失败（跳过或中止）时自动截图，只保留最近 MAX_FAILURE_SHOTS 张。
 */
import { mkdir, readdir, stat, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import type { LogEntry, LogLevel, RunnerState } from '../../shared/ipc';
import type { AppConfig, Flow, Step } from '../../shared/types';
import type { DialogGuard } from '../browser/dialogs';
import type { ScriptHost } from '../browser/scripts';
import type { BrowserSession } from '../browser/sessions';
import type { RuntimeData } from '../runtime-data';
import { sleep, StopError, type RunContext } from './context';
import { PopupGuard } from './popup-guard';
import { describeCondition, describeStep } from '../../shared/describe';
import { executeStep } from './steps';
import { checkCondition } from './targets';

export interface FlowRunnerDeps {
  getSession(): BrowserSession | null;
  getScriptHost?(): ScriptHost | null;
  getDialogs?(): DialogGuard | null;
  getData?(): RuntimeData | null;
  /** 页面崩溃或卡死后换上新页面；未提供时直接中止 */
  recoverPage?(reason: string): Promise<void>;
  getConfig(): AppConfig;
  screenshotDir: string;
  onLog(entry: LogEntry): void;
  onState(state: RunnerState): void;
}

class AbortRun extends Error {}

/** 页面崩溃或卡死：需恢复页面后重跑本轮 */
class PageLost extends Error {}

/** 步骤超出自身超时多久仍未结束，视为页面卡死 */
export const HANG_GRACE_MS = 5000;
const MAX_RECOVERIES = 3;
const MAX_FAILURE_SHOTS = 100;
const FAILURE_SHOT_PREFIX = '失败_';
const WATCH_INTERVAL_MS = 200;

interface Deferred {
  promise: Promise<void>;
  resolve(): void;
}

function deferred(): Deferred {
  let resolve!: () => void;
  const promise = new Promise<void>((r) => (resolve = r));
  return { promise, resolve };
}

export class FlowRunner {
  private state: RunnerState = { status: 'idle', iteration: 0, totalIterations: null, stepStatuses: {} };
  private abort: AbortController | null = null;
  private pauseGate: Deferred | null = null;
  private stepMode = false;
  private running: Promise<void> | null = null;

  constructor(private readonly deps: FlowRunnerDeps) {}

  getState(): RunnerState {
    return structuredClone(this.state);
  }

  /** 开始运行；已在运行则报错 */
  start(flowId: string, opts: { stepMode?: boolean } = {}): Promise<void> {
    if (this.state.status !== 'idle') throw new Error('已有流程在运行');
    const config = this.deps.getConfig();
    const flow = config.flows.find((f) => f.id === flowId);
    if (!flow) throw new Error(`流程不存在（${flowId}）`);
    const session = this.deps.getSession();
    if (!session || session.page.isClosed()) throw new Error('浏览器未打开');

    this.abort = new AbortController();
    this.stepMode = opts.stepMode ?? false;
    this.pauseGate = null;
    this.setState({
      status: 'running',
      flowId,
      iteration: 0,
      totalIterations: flow.repeat.mode === 'forever' ? null : flow.repeat.mode === 'once' ? 1 : flow.repeat.times,
      currentStepId: undefined,
      stepStatuses: Object.fromEntries(flow.steps.map((s) => [s.id, 'pending'] as const)),
      error: undefined,
    });

    const deps = this.deps;
    // 页面崩溃恢复后会换成新的 Page，这里始终取当前的
    const ctx: RunContext = {
      get page() {
        return (deps.getSession() ?? session).page;
      },
      pointerScale: () => (deps.getSession() ?? session).pointerScale,
      get scripts() {
        return deps.getScriptHost?.() ?? null;
      },
      get data() {
        return deps.getData?.() ?? null;
      },
      config,
      screenshotDir: this.deps.screenshotDir,
      signal: this.abort.signal,
      log: (level, message) => this.log(level, message),
      waitIfPaused: () => this.waitIfPaused(),
    };
    this.running = this.run(ctx, flow).finally(() => {
      this.running = null;
      this.abort = null;
      this.pauseGate = null;
      this.setState({ status: 'idle', currentStepId: undefined });
    });
    return this.running;
  }

  /** 单步：空闲时以单步模式启动；暂停时执行一步 */
  step(flowId: string): void {
    if (this.state.status === 'idle') {
      void this.start(flowId, { stepMode: true }).catch(() => undefined);
    } else if (this.state.status === 'paused') {
      this.stepMode = true;
      this.release();
    }
  }

  pause(): void {
    if (this.state.status !== 'running') return;
    this.pauseGate = deferred();
    this.setState({ status: 'paused' });
    this.log('info', '已暂停');
  }

  resume(): void {
    if (this.state.status !== 'paused') return;
    this.stepMode = false;
    this.release();
    this.log('info', '继续执行');
  }

  /** 请求停止，等待当前动作结束 */
  async stop(): Promise<void> {
    if (!this.abort) return;
    this.setState({ status: 'stopping' });
    this.abort.abort();
    this.pauseGate?.resolve();
    await this.running?.catch(() => undefined);
  }

  private release(): void {
    const gate = this.pauseGate;
    this.pauseGate = null;
    this.setState({ status: 'running' });
    gate?.resolve();
  }

  private async waitIfPaused(): Promise<number> {
    if (!this.pauseGate) {
      if (this.abort?.signal.aborted) throw new StopError();
      return 0;
    }
    const started = Date.now();
    await this.pauseGate.promise;
    if (this.abort?.signal.aborted) throw new StopError();
    return Date.now() - started;
  }

  private async run(ctx: RunContext, initial: Flow): Promise<void> {
    const guard = new PopupGuard(ctx);
    let flow = initial;
    const title = flow.name || flow.id;
    this.log('info', `开始执行流程「${title}」`);
    let recoveries = 0;
    try {
      for (let i = 1; ; i++) {
        let configChanged = false;
        const latest = this.deps.getConfig();
        if (latest !== ctx.config) {
          const next = latest.flows.find((f) => f.id === flow.id);
          if (!next) {
            this.log('warn', '流程已被删除，结束运行');
            break;
          }
          ctx.config = latest;
          flow = next;
          this.setState({ totalIterations: flow.repeat.mode === 'forever' ? null : flow.repeat.mode === 'once' ? 1 : flow.repeat.times });
          configChanged = i > 1;
        }
        const { repeat } = flow;
        if (repeat.mode === 'once' && i > 1) break;
        if (repeat.mode === 'times' && i > repeat.times) break;
        await ctx.waitIfPaused();
        if (repeat.stopWhen) {
          const r = await checkCondition(ctx, repeat.stopWhen);
          if (r.ok) {
            this.log('info', `满足停止条件「${describeCondition(ctx.config, repeat.stopWhen)}」，结束循环`);
            break;
          }
        }
        this.setState({
          iteration: i,
          stepStatuses: Object.fromEntries(flow.steps.map((s) => [s.id, 'pending'] as const)),
        });
        if (repeat.mode !== 'once') this.log('info', '本轮开始');
        if (configChanged) this.log('info', '配置已更新，本轮起使用新配置');

        try {
          for (const [index, step] of flow.steps.entries()) {
            await ctx.waitIfPaused();
            if (!step.enabled) {
              this.setStepStatus(step.id, 'skipped');
              continue;
            }
            await this.runStep(ctx, step, index, guard);
            if (this.stepMode) this.pause();
          }
          recoveries = 0;
        } catch (e) {
          if (!(e instanceof PageLost)) throw e;
          if (!this.deps.recoverPage || recoveries >= MAX_RECOVERIES) {
            throw new AbortRun(recoveries ? `${e.message}，已连续恢复 ${recoveries} 次仍失败` : e.message);
          }
          recoveries++;
          await this.deps.recoverPage(e.message);
          this.log('warn', `页面已恢复，重新执行本轮（第 ${recoveries}/${MAX_RECOVERIES} 次恢复）`);
          i--;
          continue;
        }

        const more = repeat.mode === 'forever' || (repeat.mode === 'times' && i < repeat.times);
        if (more && repeat.intervalMs > 0) await sleep(ctx, repeat.intervalMs);
      }
      this.log('info', `流程「${title}」执行完成`);
    } catch (e) {
      if (e instanceof StopError) {
        this.log('warn', '已停止');
      } else {
        const message = (e as Error).message;
        this.setState({ error: message });
        this.log('error', `流程中止：${message}`);
        throw e;
      }
    }
  }

  private async runStep(ctx: RunContext, step: Step, index: number, guard: PopupGuard): Promise<void> {
    const label = step.name ? `步骤 ${index + 1}「${step.name}」` : `步骤 ${index + 1} · ${describeStep(ctx.config, step)}`;
    const { policy, retries, retryIntervalMs } = step.onFailure;
    this.setState({ currentStepId: step.id });
    this.setStepStatus(step.id, 'running');
    this.log('info', `${label} 开始`);

    for (let attempt = 0; ; attempt++) {
      try {
        await this.watched(ctx, step, guard);
        this.setStepStatus(step.id, 'done');
        this.log('info', `${label} 完成`);
        return;
      } catch (e) {
        if (e instanceof StopError || ctx.signal.aborted) throw new StopError();
        if (e instanceof PageLost) {
          this.setStepStatus(step.id, 'failed');
          this.log('error', `${label} 失败：${e.message}`);
          throw e;
        }
        const reason = (e as Error).message.split('\n')[0] ?? '未知错误';
        if (policy === 'retry' && attempt < retries) {
          this.log('warn', `${label} 失败：${reason}，${retryIntervalMs}ms 后第 ${attempt + 1}/${retries} 次重试`);
          await sleep(ctx, retryIntervalMs);
          continue;
        }
        this.setStepStatus(step.id, policy === 'skip' ? 'skipped' : 'failed');
        await this.failureShot(ctx, `步骤${index + 1}_${step.name || step.type}`);
        if (policy === 'skip') {
          this.log('warn', `${label} 失败，已跳过：${reason}`);
          return;
        }
        throw new AbortRun(`${label} 失败：${reason}`);
      }
    }
  }

  /**
   * 执行步骤并看守：停止立即生效；页面崩溃、步骤超时后仍未结束（卡死）抛 PageLost；
   * 对话框“视为失败”时让步骤失败。被放弃的步骤 Promise 在后台自行结束。
   */
  private watched(ctx: RunContext, step: Step, guard: PopupGuard): Promise<void> {
    const dialogs = this.deps.getDialogs?.();
    dialogs?.takeFailure(); // 清掉步骤开始前的旧记录
    const limit = step.timeoutMs + (step.type === 'sleep' ? step.durationMs : 0) + HANG_GRACE_MS;
    const work = executeStep(ctx, step, guard);
    return new Promise<void>((resolve, reject) => {
      let active = 0;
      const finish = (err?: unknown) => {
        clearInterval(timer);
        if (err === undefined) resolve();
        else reject(err);
      };
      const timer = setInterval(() => {
        if (ctx.signal.aborted) return finish(new StopError());
        if (this.deps.getSession()?.crashed) return finish(new PageLost('页面崩溃'));
        const dialog = this.deps.getDialogs?.()?.takeFailure();
        if (dialog) return finish(new Error(dialog));
        if (this.state.status !== 'paused') active += WATCH_INTERVAL_MS;
        if (active > limit) finish(new PageLost(`页面无响应（步骤 ${Math.round(limit / 1000)} 秒未结束）`));
      }, WATCH_INTERVAL_MS);
      work.then(
        () => {
          // 步骤结束前刚弹出的“视为失败”对话框也要算上
          const dialog = this.deps.getDialogs?.()?.takeFailure();
          finish(dialog ? new Error(dialog) : undefined);
        },
        (e: unknown) => finish(this.deps.getSession()?.crashed ? new PageLost('页面崩溃') : e),
      );
    });
  }

  /** 失败现场截图，只保留最近 MAX_FAILURE_SHOTS 张 */
  private async failureShot(ctx: RunContext, what: string): Promise<void> {
    if (this.deps.getSession()?.crashed) return;
    try {
      const dir = this.deps.screenshotDir;
      await mkdir(dir, { recursive: true });
      const stamp = new Date().toISOString().replace(/[:.]/g, '-');
      const file = join(dir, `${FAILURE_SHOT_PREFIX}${stamp}_${what.replace(/[\\/:*?"<>|\s]+/g, '_').slice(0, 60)}.png`);
      await ctx.page.screenshot({ path: file, timeout: 5000 });
      this.log('info', `已保存失败截图：${file}`, file);
      const shots = (await readdir(dir)).filter((f) => f.startsWith(FAILURE_SHOT_PREFIX));
      if (shots.length > MAX_FAILURE_SHOTS) {
        const dated = await Promise.all(shots.map(async (f) => ({ f, t: (await stat(join(dir, f))).mtimeMs })));
        dated.sort((a, b) => b.t - a.t);
        await Promise.all(dated.slice(MAX_FAILURE_SHOTS).map(({ f }) => unlink(join(dir, f)).catch(() => undefined)));
      }
    } catch (e) {
      this.log('warn', `失败截图未保存：${(e as Error).message.split('\n')[0]}`);
    }
  }

  private setStepStatus(stepId: string, status: RunnerState['stepStatuses'][string]): void {
    this.setState({ stepStatuses: { ...this.state.stepStatuses, [stepId]: status } });
  }

  private setState(patch: Partial<RunnerState>): void {
    this.state = { ...this.state, ...patch };
    this.deps.onState(this.getState());
  }

  private log(level: LogLevel, message: string, file?: string): void {
    const prefix = this.state.totalIterations !== 1 && this.state.iteration > 0 ? `[第${this.state.iteration}轮] ` : '';
    this.deps.onLog({ time: Date.now(), level, message: prefix + message, ...(file ? { file } : {}) });
  }
}
