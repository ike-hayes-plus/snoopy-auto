/**
 * 流程执行器：按流程循环策略逐轮执行步骤，支持暂停 / 继续 / 单步 / 停止。
 *
 * - 暂停在步骤之间生效；条件等待、延时、动作轮询中会立即挂起（暂停时长不计入超时）。
 * - 单步：空闲时启动并在第一步后暂停；暂停时执行下一步后再暂停。
 * - 失败策略：abort 中止整次运行；skip 记为跳过继续；retry 重试 N 次，仍失败则中止。
 */
import type { LogEntry, LogLevel, RunnerState } from '../../shared/ipc';
import type { AppConfig, Flow, Step } from '../../shared/types';
import type { ScriptHost } from '../browser/scripts';
import type { BrowserSession } from '../browser/sessions';
import { sleep, StopError, type RunContext } from './context';
import { PopupGuard } from './popup-guard';
import { describeCondition, describeStep } from '../../shared/describe';
import { executeStep } from './steps';
import { checkCondition } from './targets';

export interface FlowRunnerDeps {
  getSession(): BrowserSession | null;
  getScriptHost?(): ScriptHost | null;
  getConfig(): AppConfig;
  screenshotDir: string;
  onLog(entry: LogEntry): void;
  onState(state: RunnerState): void;
}

class AbortRun extends Error {}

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

    const ctx: RunContext = {
      page: session.page,
      pointerScale: () => session.pointerScale,
      scripts: this.deps.getScriptHost?.() ?? null,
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

  private async run(ctx: RunContext, flow: Flow): Promise<void> {
    const guard = new PopupGuard(ctx);
    const { repeat } = flow;
    const title = flow.name || flow.id;
    this.log('info', `开始执行流程「${title}」`);
    try {
      for (let i = 1; ; i++) {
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

        for (const [index, step] of flow.steps.entries()) {
          await ctx.waitIfPaused();
          if (!step.enabled) {
            this.setStepStatus(step.id, 'skipped');
            continue;
          }
          await this.runStep(ctx, step, index, guard);
          if (this.stepMode) this.pause();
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
        await executeStep(ctx, step, guard);
        this.setStepStatus(step.id, 'done');
        this.log('info', `${label} 完成`);
        return;
      } catch (e) {
        if (e instanceof StopError || ctx.signal.aborted) throw new StopError();
        const reason = (e as Error).message.split('\n')[0] ?? '未知错误';
        if (policy === 'retry' && attempt < retries) {
          this.log('warn', `${label} 失败：${reason}，${retryIntervalMs}ms 后第 ${attempt + 1}/${retries} 次重试`);
          await sleep(ctx, retryIntervalMs);
          continue;
        }
        this.setStepStatus(step.id, policy === 'skip' ? 'skipped' : 'failed');
        if (policy === 'skip') {
          this.log('warn', `${label} 失败，已跳过：${reason}`);
          return;
        }
        throw new AbortRun(`${label} 失败：${reason}`);
      }
    }
  }

  private setStepStatus(stepId: string, status: RunnerState['stepStatuses'][string]): void {
    this.setState({ stepStatuses: { ...this.state.stepStatuses, [stepId]: status } });
  }

  private setState(patch: Partial<RunnerState>): void {
    this.state = { ...this.state, ...patch };
    this.deps.onState(this.getState());
  }

  private log(level: LogLevel, message: string): void {
    const prefix = this.state.totalIterations !== 1 && this.state.iteration > 0 ? `[第${this.state.iteration}轮] ` : '';
    this.deps.onLog({ time: Date.now(), level, message: prefix + message });
  }
}
