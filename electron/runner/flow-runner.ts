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
 * - 循环起点：第一轮执行全部步骤，之后各轮从起点开始。
 * - 无人值守：执行到循环起点及之后的步骤时检测失效规则（步骤开始前一次、执行期间后台定时），
 *   命中则中断当前步骤，等待递增的间隔后从规则指定的步骤重新执行；连续超过上限则中止。
 * - 空闲告警：一轮持续超过设定时长仍未结束时告警一次。
 * - 超时为 0（不限时）的等待类步骤与滚动步骤，看门狗按“多久没有进展”判断卡死。
 * - 步骤开始前依次检查：每键一次（onceKey）→ 执行条件（runIf）→ 观察模式（observed，读最新配置，切换立即生效）。
 *   观察模式下前两项都通过才记“将执行”，并同样计入每键一次，日志与真实运行一致、只是不动手。
 */
import { mkdir, readdir, stat, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { preview } from '../../shared/data-match';
import type { LogEntry, LogLevel, RunnerState } from '../../shared/ipc';
import type { AppConfig, Flow, RecoveryRule, Step, StepType } from '../../shared/types';
import type { DialogGuard } from '../browser/dialogs';
import type { ScriptHost } from '../browser/scripts';
import type { BrowserSession } from '../browser/sessions';
import type { RuntimeData } from '../runtime-data';
import { sleep, StopError, type RunContext, type StepComputeJob } from './context';
import { PopupGuard } from './popup-guard';
import { describeCondition, describeStep } from '../../shared/describe';
import { executeStep, readPlan } from './steps';
import { checkCondition, ConfigError, resolveText } from './targets';

export interface FlowRunnerDeps {
  getSession(): BrowserSession | null;
  getScriptHost?(): ScriptHost | null;
  getDialogs?(): DialogGuard | null;
  getData?(): RuntimeData | null;
  /** 页面崩溃或卡死后换上新页面；未提供时直接中止 */
  recoverPage?(reason: string): Promise<void>;
  /** 当前账号 id；未配置账号时为 null */
  getAccountId?(): string | null;
  /** 换成指定账号的浏览器会话（运行数据随之清空），完成后 getConfig 返回按新账号覆盖变量的配置 */
  switchAccount?(accountId: string): Promise<void>;
  getConfig(): AppConfig;
  screenshotDir: string;
  onLog(entry: LogEntry): void;
  onState(state: RunnerState): void;
  /** 在隔离环境中执行计算脚本 */
  compute?(job: StepComputeJob, timeoutMs: number, signal: AbortSignal): Promise<unknown>;
  /** 系统通知（运行中止、失效恢复、空闲告警） */
  notify?(title: string, body: string): void;
}

class AbortRun extends Error {}

/** 页面崩溃或卡死：需恢复页面后重跑本轮 */
class PageLost extends Error {}

/** 失效规则命中：中断当前步骤，按规则恢复 */
class RecoveryNeeded extends Error {
  constructor(
    readonly rule: RecoveryRule,
    readonly ruleName: string,
  ) {
    super(`检测到失效「${ruleName}」`);
  }
}

/** 步骤超出自身超时多久仍未结束，视为页面卡死 */
export const HANG_GRACE_MS = 5000;
const MAX_RECOVERIES = 3;
const MAX_FAILURE_SHOTS = 100;
const FAILURE_SHOT_PREFIX = '失败_';
const WATCH_INTERVAL_MS = 200;
/** 不限时步骤多久没有进展视为页面卡死 */
export const PROGRESS_HANG_MS = 2 * HANG_GRACE_MS;
/** 失效恢复前等待的上限 */
const MAX_RETRY_DELAY_MS = 30 * 60_000;
/** 内部轮询、会报告进展的步骤类型（超时为 0 时按进展看守） */
const POLLING_STEPS = new Set<StepType>(['click', 'input', 'wait', 'waitData']);

/** 循环起点在步骤中的下标；未设置或已删除为 0 */
export function loopStartIndex(flow: Flow): number {
  const i = flow.repeat.fromStepId ? flow.steps.findIndex((s) => s.id === flow.repeat.fromStepId) : -1;
  return Math.max(0, i);
}

/** 每个步骤记住的已执行键上限（超出丢弃最早的） */
const MAX_ONCE_KEYS = 1000;

type Gate = { skip: string; key: string | null } | { skip: null; key: string | null };

const duration = (ms: number) => (ms >= 60_000 ? `${Math.round(ms / 6000) / 10} 分钟` : `${Math.round(ms / 1000)} 秒`);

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
  /** 不限时步骤的进展计数（ctx.progress 递增） */
  private progressTick = 0;
  /** 本轮已执行时长（不含暂停）与是否已空闲告警 */
  private roundActiveMs = 0;
  private idleAlerted = false;
  private currentLabel = '';
  /** 失效条件配置有误时只提示一次 */
  private ruleErrors = new Set<string>();
  /** 本次运行中各步骤已执行过的 onceKey */
  private executedKeys = new Map<string, Set<string>>();
  /** 本次运行中被换号规则标记为用尽的账号 */
  private exhausted = new Set<string>();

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
      progress: () => void this.progressTick++,
      compute: deps.compute?.bind(deps),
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

  pause(quiet = false): void {
    if (this.state.status !== 'running') return;
    this.pauseGate = deferred();
    this.setState({ status: 'paused' });
    if (!quiet) this.log('info', '已暂停');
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
    this.executedKeys.clear();
    this.exhausted.clear();
    let recoveries = 0;
    /** 连续失效恢复次数；完整跑完一轮清零 */
    let attempts = 0;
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
        const loopStart = loopStartIndex(flow);
        let index = i === 1 ? 0 : loopStart;
        this.setState({
          iteration: i,
          stepStatuses: Object.fromEntries(flow.steps.map((s, k) => [s.id, k < index ? 'skipped' : 'pending'] as const)),
        });
        if (repeat.mode !== 'once') this.log('info', index > 0 ? `本轮开始（从步骤 ${index + 1} 循环）` : '本轮开始');
        if (configChanged) this.log('info', '配置已更新，本轮起使用新配置');
        this.roundActiveMs = 0;
        this.idleAlerted = false;

        try {
          while (index < flow.steps.length) {
            const step = flow.steps[index]!;
            await ctx.waitIfPaused();
            if (!step.enabled) {
              this.setStepStatus(step.id, 'skipped');
              index++;
              continue;
            }
            const monitor = index >= loopStart && flow.unattended.enabled && flow.unattended.rules.some((r) => r.enabled);
            try {
              if (monitor) {
                const hit = await this.findExpired(ctx, flow);
                if (hit) throw hit;
              }
              await this.runStep(ctx, step, index, guard, monitor ? flow : null);
            } catch (e) {
              if (!(e instanceof RecoveryNeeded)) throw e;
              const r = await this.recover(ctx, flow, e, ++attempts);
              index = r.index;
              if (r.switched) attempts = 0; // 新账号重新计数
              continue;
            }
            if (this.stepMode) this.pause();
            index++;
          }
          recoveries = 0;
          attempts = 0;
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
        this.deps.notify?.(`流程「${title}」已中止`, message);
        throw e;
      }
    }
  }

  private async runStep(ctx: RunContext, step: Step, index: number, guard: PopupGuard, monitor: Flow | null): Promise<void> {
    const label = step.name ? `步骤 ${index + 1}「${step.name}」` : `步骤 ${index + 1} · ${describeStep(ctx.config, step)}`;
    const { policy, retries, retryIntervalMs } = step.onFailure;
    this.currentLabel = label;
    this.setState({ currentStepId: step.id });
    this.setStepStatus(step.id, 'running');

    for (let attempt = 0; ; attempt++) {
      try {
        const gate = await this.gate(ctx, step);
        if (gate.skip !== null) {
          if (gate.key !== null) this.remember(step.id, gate.key);
          this.setStepStatus(step.id, 'skipped');
          this.log('info', `${label} 跳过：${gate.skip}`);
          return;
        }
        if (attempt === 0) this.log('info', `${label} 开始`);
        await this.watched(ctx, step, guard, monitor);
        if (gate.key !== null) this.remember(step.id, gate.key);
        this.setStepStatus(step.id, 'done');
        this.log('info', `${label} 完成`);
        return;
      } catch (e) {
        if (e instanceof StopError || ctx.signal.aborted) throw new StopError();
        if (e instanceof RecoveryNeeded) {
          this.setStepStatus(step.id, 'skipped');
          this.log('warn', `${label} 已中断：${e.message}`);
          throw e;
        }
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
        if (policy === 'pause') {
          await this.waitForHuman(ctx, label, reason);
          this.setStepStatus(step.id, 'running');
          this.log('info', `${label} 重新执行`);
          continue;
        }
        throw new AbortRun(`${label} 失败：${reason}`);
      }
    }
  }

  /** 失败暂停：通知并等待人工处理，点「继续」（或单步）后返回；停止则抛 StopError */
  private async waitForHuman(ctx: RunContext, label: string, reason: string): Promise<void> {
    const message = `${label} 失败：${reason}`;
    this.log('warn', `${message}。已暂停，请在页面上处理后点「继续」从本步重新执行，或点「停止」结束`);
    this.pause(true);
    this.setState({ error: `${message}（已暂停，等待人工处理）` });
    const flow = this.deps.getConfig().flows.find((f) => f.id === this.state.flowId);
    this.deps.notify?.(`流程「${flow?.name || flow?.id || ''}」等待人工处理`, message);
    await ctx.waitIfPaused();
    this.setState({ error: undefined });
  }

  /**
   * 执行步骤并看守：停止立即生效；页面崩溃、步骤超时后仍未结束（卡死）抛 PageLost；
   * 对话框“视为失败”时让步骤失败。被放弃的步骤 Promise 在后台自行结束。
   */
  private watched(ctx: RunContext, step: Step, guard: PopupGuard, monitor: Flow | null): Promise<void> {
    const dialogs = this.deps.getDialogs?.();
    dialogs?.takeFailure(); // 清掉步骤开始前的旧记录
    // 不限时的轮询步骤、滚动步骤：按“多久没有进展”判断卡死；其余按“超时 + 宽限”
    const byProgress = step.type === 'scroll' || step.type === 'clickPlan' || (step.timeoutMs === 0 && POLLING_STEPS.has(step.type));
    const extra = step.type === 'sleep' ? Math.max(step.durationMs, step.maxDurationMs) : 0;
    const limit = byProgress || step.timeoutMs === 0 ? Infinity : step.timeoutMs + extra + HANG_GRACE_MS;
    const checkEvery = monitor?.unattended.checkIntervalMs ?? Infinity;
    // 步骤级中止：步骤结束或被放弃（卡死、失效、对话框失败）时让其内部轮询 / 延时立即停下，
    // 不限时的等待不会在后台一直跑，也不会在之后误取用运行数据
    const stepAbort = new AbortController();
    const stepCtx: RunContext = Object.create(ctx, { signal: { value: AbortSignal.any([ctx.signal, stepAbort.signal]) } });
    const work = executeStep(stepCtx, step, guard);
    return new Promise<void>((resolve, reject) => {
      let active = 0;
      let lastTick = this.progressTick;
      let stalled = 0;
      let sinceCheck = 0;
      let checking = false;
      let done = false;
      const finish = (err?: unknown) => {
        if (done) return;
        done = true;
        clearInterval(timer);
        stepAbort.abort();
        if (err === undefined) resolve();
        else reject(err);
      };
      const timer = setInterval(() => {
        if (ctx.signal.aborted) return finish(new StopError());
        if (this.deps.getSession()?.crashed) return finish(new PageLost('页面崩溃'));
        const dialog = this.deps.getDialogs?.()?.takeFailure();
        if (dialog) return finish(new Error(dialog));
        if (this.state.status === 'paused') return;
        active += WATCH_INTERVAL_MS;
        this.roundActiveMs += WATCH_INTERVAL_MS;
        if (active > limit) return finish(new PageLost(`页面无响应（步骤 ${Math.round(limit / 1000)} 秒未结束）`));
        if (byProgress) {
          if (this.progressTick !== lastTick) {
            lastTick = this.progressTick;
            stalled = 0;
          } else if ((stalled += WATCH_INTERVAL_MS) > PROGRESS_HANG_MS) {
            return finish(new PageLost(`页面无响应（${Math.round(PROGRESS_HANG_MS / 1000)} 秒没有进展）`));
          }
        }
        this.checkIdle(ctx);
        // 失效检测：后台定时，上一次检测未结束时不叠加
        if (monitor && !checking && (sinceCheck += WATCH_INTERVAL_MS) >= checkEvery) {
          sinceCheck = 0;
          checking = true;
          void this.findExpired(ctx, monitor).then((hit) => {
            checking = false;
            if (hit) finish(hit);
          });
        }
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

  /** 步骤开始前的检查：返回跳过原因（null = 执行）与要记住的 onceKey；条件配置有误、键无法解析时抛错，按失败策略处理 */
  private async gate(ctx: RunContext, step: Step): Promise<Gate> {
    let key: string | null = null;
    if (step.onceKey.trim()) {
      const r = resolveText(ctx, step.onceKey.trim());
      if (!r.ok) throw new Error(`“每个键只执行一次”的键无法解析：${r.reason}`);
      key = r.value;
      if (this.executedKeys.get(step.id)?.has(key)) return { skip: `已对「${key}」执行过`, key: null };
    }
    if (step.runIf) {
      const r = await checkCondition(ctx, step.runIf);
      if (!r.ok) return { skip: `执行条件不成立（${r.reason}）`, key: null };
    }
    if (step.observed && this.deps.getConfig().observeMode) {
      // 点击计划：说明本来要点什么（计划有误时照常报错）
      let what = '';
      if (step.type === 'clickPlan') {
        const plan = readPlan(ctx, step);
        what = typeof plan === 'string' ? `（${plan}）` : `（本应点击：${plan.map((p) => `${p.name}${p.times > 1 ? ` ×${p.times}` : ''}`).join(' → ')}）`;
      }
      return { skip: `观察模式，满足执行要求但未执行${what}`, key };
    }
    return { skip: null, key };
  }

  private remember(stepId: string, key: string): void {
    let keys = this.executedKeys.get(stepId);
    if (!keys) this.executedKeys.set(stepId, (keys = new Set()));
    keys.add(key);
    if (keys.size > MAX_ONCE_KEYS) keys.delete(keys.values().next().value!);
  }

  /** 依次检测启用的失效规则，返回第一个成立的；条件配置有误时提示一次并视为不成立 */
  private async findExpired(ctx: RunContext, flow: Flow): Promise<RecoveryNeeded | null> {
    for (const rule of flow.unattended.rules) {
      if (!rule.enabled) continue;
      const name = rule.name || describeCondition(ctx.config, rule.condition);
      try {
        const r = await checkCondition(ctx, rule.condition);
        if (r.ok) return new RecoveryNeeded(rule, name);
      } catch (e) {
        if (e instanceof ConfigError && !this.ruleErrors.has(rule.id)) {
          this.ruleErrors.add(rule.id);
          this.log('warn', `失效规则「${name}」配置有误，已忽略：${e.message}`);
        }
      }
    }
    return null;
  }

  /** 失效恢复：超过上限则中止；否则等待递增的间隔，返回重新执行的步骤下标 */
  private async recover(ctx: RunContext, flow: Flow, e: RecoveryNeeded, attempt: number): Promise<{ index: number; switched: boolean }> {
    const u = flow.unattended;
    const title = flow.name || flow.id;
    let target = e.rule.restartFromStepId ? flow.steps.findIndex((s) => s.id === e.rule.restartFromStepId) : 0;
    if (target < 0) {
      this.log('warn', `失效规则「${e.ruleName}」的恢复起点步骤已删除，改为从第一步开始`);
      target = 0;
    }
    if (e.rule.action === 'nextAccount') {
      if (u.autoSwitchAccount) return { index: await this.nextAccount(ctx, flow, e, target), switched: true };
      if (!this.ruleErrors.has(`${e.rule.id}:switch`)) {
        this.ruleErrors.add(`${e.rule.id}:switch`);
        this.log('warn', `失效规则「${e.ruleName}」设为换号，但未开启“允许自动换号”，按重新执行处理`);
      }
    }
    if (attempt > u.maxAttempts) throw new AbortRun(`失效规则「${e.ruleName}」持续成立，已连续恢复 ${u.maxAttempts} 次仍未恢复正常`);
    const delay = Math.min(u.retryDelayMs * 3 ** (attempt - 1), MAX_RETRY_DELAY_MS);
    const plan = `${duration(delay)}后从步骤 ${target + 1} 重新执行（第 ${attempt}/${u.maxAttempts} 次恢复）`;
    this.log('warn', `${e.message}，${plan}`);
    this.deps.notify?.(`流程「${title}」检测到失效`, `${e.ruleName}：${plan}`);
    await this.failureShot(ctx, `失效_${e.ruleName}`);
    await sleep(ctx, delay);
    this.resetFrom(flow, target);
    return { index: target, switched: false };
  }

  /** 换号：当前账号标记为用尽，按顺序换到下一个启用且未用尽的账号；都用尽则中止 */
  private async nextAccount(ctx: RunContext, flow: Flow, e: RecoveryNeeded, target: number): Promise<number> {
    const accounts = ctx.config.accounts.filter((a) => a.enabled);
    if (!this.deps.switchAccount || !accounts.length) throw new AbortRun(`失效规则「${e.ruleName}」要求换号，但方案中没有启用的账号`);
    const label = (id: string | null) => accounts.find((a) => a.id === id)?.name || '未命名账号';
    const cur = this.deps.getAccountId?.() ?? null;
    if (cur) this.exhausted.add(cur);
    const at = accounts.findIndex((a) => a.id === cur);
    const next = [...accounts.slice(at + 1), ...accounts.slice(0, at + 1)].find((a) => !this.exhausted.has(a.id));
    if (!next) throw new AbortRun(`失效规则「${e.ruleName}」成立，${accounts.length} 个账号均已用尽`);
    const plan = `账号「${label(cur)}」已用尽，换到账号「${label(next.id)}」，从步骤 ${target + 1} 重新执行`;
    this.log('warn', `${e.message}，${plan}`);
    this.deps.notify?.(`流程「${flow.name || flow.id}」自动换号`, `${e.ruleName}：${plan}`);
    await this.failureShot(ctx, `换号_${e.ruleName}`);
    await this.deps.switchAccount(next.id);
    // 之后的步骤按新账号的变量取值
    ctx.config = this.deps.getConfig();
    this.resetFrom(flow, target);
    return target;
  }

  private resetFrom(flow: Flow, target: number): void {
    this.setState({
      stepStatuses: { ...this.state.stepStatuses, ...Object.fromEntries(flow.steps.slice(target).map((s) => [s.id, 'pending'] as const)) },
    });
  }

  /** 空闲告警：本轮执行时长（不含暂停）超过设定值时告警一次 */
  private checkIdle(ctx: RunContext): void {
    const flow = ctx.config.flows.find((f) => f.id === this.state.flowId);
    const u = flow?.unattended;
    if (!u || u.idleAlertMs <= 0 || this.idleAlerted || this.roundActiveMs < u.idleAlertMs) return;
    this.idleAlerted = true;
    const key = u.idleAlertDataKey.trim();
    const entry = key ? ctx.data?.get(key) : undefined;
    const extra = key ? `；${key}：${entry ? preview(entry.value) : '（无数据）'}` : '';
    const message = `本轮已持续 ${duration(this.roundActiveMs)} 仍未结束，当前：${this.currentLabel}${extra}`;
    this.log('warn', message);
    this.deps.notify?.(`流程「${flow!.name || flow!.id}」长时间未完成`, message);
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
