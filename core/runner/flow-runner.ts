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
import { getPath, preview } from '../../shared/data-match';
import type { LogEntry, LogLevel, RunnerState } from '../../shared/ipc';
import type { StepOutcome, StepResult } from '../../shared/report';
import type { AppConfig, Flow, OcrMode, RecoveryRule, Step, StepType } from '../../shared/types';
import type { DialogGuard } from '../browser/dialogs';
import type { ScriptHost } from '../browser/scripts';
import type { BrowserSession } from '../browser/sessions';
import type { RuntimeData } from '../runtime-data';
import { duration, ObserveStop, sleep, StopError, type RunContext, type StepComputeJob } from './context';
import { PopupGuard } from './popup-guard';
import { accountLabel } from '../../shared/accounts';
import { describeCondition, describeStep } from '../../shared/describe';
import { MAX_FLOW_DEPTH } from '../../shared/packs';
import { computeJob, describePlan, executeStep, readPlan } from './steps';
import { checkCondition, conditionName, ConfigError, resolveText } from './targets';
import { t } from '../../shared/i18n';

/** 循环时一轮至少这么久（毫秒） */
const MIN_ROUND_MS = 100;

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
  /** 运行前校验（调用关系、包的问题）；有问题返回说明 */
  validate?(flowId: string): string | undefined;
  screenshotDir: string;
  onLog(entry: LogEntry): void;
  onState(state: RunnerState): void;
  /** 在隔离环境中执行计算脚本 */
  compute?(job: StepComputeJob, timeoutMs: number, signal: AbortSignal): Promise<unknown>;
  /** 文字识别 */
  ocr?(png: Buffer, mode: OcrMode): Promise<string>;
  /** 一律按观察模式执行（分析模式自己启动的流程），不管方案的观察模式开没开 */
  forceObserve?(): boolean;
  /** 系统通知（运行中止、失效恢复、空闲告警） */
  notify?(title: string, body: string): void;
  /** 流程因为出错停下来了：中止，或暂停等人工处理 */
  onFault?(why: string): void;
  /** 每一步结束时的结果（运行报告用） */
  onStep?(result: StepResult): void;
  /** 没人能点「继续」（命令行运行）：失败策略为“暂停”的步骤按“中止”处理 */
  noHumanResume?: boolean;
}

class AbortRun extends Error {}

/** 页面崩溃或卡死：需恢复页面后重跑本轮 */
class PageLost extends Error {}

/** 失效规则命中：中断当前步骤，由规则所在的那一层（depth，0 为最外层）按规则恢复 */
class RecoveryNeeded extends Error {
  constructor(
    readonly rule: RecoveryRule,
    readonly ruleName: string,
    readonly depth: number,
  ) {
    super(t(`检测到失效「${ruleName}」`, `Recovery rule "${ruleName}" matched`));
  }
}

/** 子流程的失效规则要求交给上层：调用它的步骤按失败处理 */
class Escalated extends Error {}

/** 失效检测：要检测的规则（连同所在的层，外层在前）与间隔 */
interface Monitor {
  rules: { rule: RecoveryRule; depth: number }[];
  every: number;
}

/** 调用链上的一层：0 为最外层；flow 在配置刷新时换成最新版本 */
interface Level {
  depth: number;
  flow: Flow;
  index: number;
  iteration: number;
  /** 连续失效恢复次数：本层或更内层完整跑完一轮时清零 */
  attempts: number;
}

/**
 * 当前要检测的失效规则：每一层在执行到本层循环起点及之后时检测本层规则，之前只检测“等人工处理”（如登录时的滑块验证码）；
 * 外层规则在子流程运行期间照样检测，排在前面（同时命中时外层优先）。没有则为 null
 */
function monitorOf(levels: readonly Level[]): Monitor | null {
  const rules: Monitor['rules'] = [];
  let every = Infinity;
  for (const level of levels) {
    const u = level.flow.unattended;
    if (!u.enabled) continue;
    const started = level.index >= loopStartIndex(level.flow);
    const own = u.rules.filter((r) => r.enabled && (started || r.action === 'human'));
    if (!own.length) continue;
    rules.push(...own.map((rule) => ({ rule, depth: level.depth })));
    every = Math.min(every, u.checkIntervalMs);
  }
  return rules.length ? { rules, every } : null;
}

const totalOf = (flow: Flow) => (flow.repeat.mode === 'forever' ? null : flow.repeat.mode === 'once' ? 1 : flow.repeat.times);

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
/** 这几种步骤返回的说明值得列进动态（点了什么、脚本决定了什么）；其他的是过程 */
const TELLING_STEPS = new Set<Step['type']>(['clickPlan', 'compute', 'injectScript']);
/** 内部轮询、会报告进展的步骤类型（超时为 0 时按进展看守） */
const POLLING_STEPS = new Set<StepType>(['click', 'input', 'select', 'upload', 'wait', 'waitData']);

/** 循环起点在步骤中的下标；未设置或已删除为 0 */
export function loopStartIndex(flow: Flow): number {
  const i = flow.repeat.fromStepId ? flow.steps.findIndex((s) => s.id === flow.repeat.fromStepId) : -1;
  return Math.max(0, i);
}

/** 每个步骤记住的已执行键上限（超出丢弃最早的） */
const MAX_ONCE_KEYS = 1000;

/** skip：跳过原因（null = 执行）；quiet：常态下的跳过（条件不满足、做过了、决定不下），日志只进文件 */
type Gate = { skip: string; key: string | null; quiet: boolean } | { skip: null; key: string | null };

/** 一步超过这么久还没完，写一条日志说明卡在哪 */
const SLOW_STEP_MS = 30_000;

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
  private state: RunnerState = { status: 'idle', stack: [], stepStatuses: {} };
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
  /** 调用链（[0] 为最外层）与页面连续恢复次数（任一层完整跑完一轮清零） */
  private levels: Level[] = [];
  private pageRecoveries = 0;

  constructor(private readonly deps: FlowRunnerDeps) {}

  getState(): RunnerState {
    return structuredClone(this.state);
  }

  /** 开始运行；已在运行则报错 */
  start(flowId: string, opts: { stepMode?: boolean } = {}): Promise<void> {
    if (this.state.status !== 'idle') throw new Error(t('已有流程在运行', 'A flow is already running'));
    const config = this.deps.getConfig();
    const flow = config.flows.find((f) => f.id === flowId);
    if (!flow) throw new Error(t(`流程不存在（${flowId}）`, `Flow not found (${flowId})`));
    const problem = this.deps.validate?.(flowId);
    if (problem) throw new Error(problem);
    const session = this.deps.getSession();
    if (!session || session.page.isClosed()) throw new Error(t('浏览器未打开', 'Browser is not open'));

    this.abort = new AbortController();
    this.stepMode = opts.stepMode ?? false;
    this.pauseGate = null;
    this.levels = [];
    this.setState({
      status: 'running',
      stack: [{ flowId, iteration: 0, totalIterations: totalOf(flow) }],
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
      observing: () => deps.getConfig().observeMode || !!deps.forceObserve?.(),
      screenshotDir: this.deps.screenshotDir,
      signal: this.abort.signal,
      log: (level, message, brief) => this.log(level, message, { brief }),
      waitIfPaused: () => this.waitIfPaused(),
      progress: () => void this.progressTick++,
      compute: deps.compute?.bind(deps),
      ocr: deps.ocr?.bind(deps),
    };
    this.running = this.run(ctx, flow).finally(() => {
      this.running = null;
      this.abort = null;
      this.pauseGate = null;
      this.levels = [];
      this.setState({ status: 'idle', stack: this.state.stack.slice(0, 1).map(({ currentStepId: _, ...f }) => f) });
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
    if (!quiet) this.log('info', t('已暂停', 'Paused'));
  }

  resume(): void {
    if (this.state.status !== 'paused') return;
    this.stepMode = false;
    this.release();
    this.log('info', t('继续执行', 'Resumed'));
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
    const title = flow.name || flow.id;
    this.log('info', t(`开始执行流程「${title}」`, `Starting flow "${title}"`));
    this.executedKeys.clear();
    this.exhausted.clear();
    this.pageRecoveries = 0;
    try {
      await this.loop(ctx, flow, guard);
      this.log('info', t(`流程「${title}」执行完成`, `Flow "${title}" completed`));
    } catch (e) {
      if (e instanceof StopError) {
        this.log('warn', t('已停止', 'Stopped'));
      } else {
        const message = (e as Error).message;
        this.setState({ error: message });
        this.log('error', t(`流程中止：${message}`, `Flow aborted: ${message}`));
        this.deps.notify?.(t(`流程「${title}」已中止`, `Flow "${title}" aborted`), message);
        this.deps.onFault?.(message);
        throw e;
      }
    }
  }

  /**
   * 执行一层流程的轮次循环（最外层与子流程共用）：
   * - 每轮开始时刷新配置，调用链上各层的流程对象一起换成最新版本；
   * - 本层的失效规则命中时在本层恢复；外层的规则向上抛出（子流程就此结束）；交给上层（escalate）抛 Escalated；
   * - 页面崩溃或卡死由最外层处理：从本轮的起点重新执行（子流程随之重来）；
   * - 本层完整跑完一轮，本层及外层的连续恢复计数清零。
   */
  private async loop(ctx: RunContext, initial: Flow, guard: PopupGuard): Promise<void> {
    const level: Level = { depth: this.levels.length, flow: initial, index: 0, iteration: 0, attempts: 0 };
    this.levels.push(level);
    const top = level.depth === 0;
    try {
      for (let i = 1; ; i++) {
        let configChanged = false;
        const latest = this.deps.getConfig();
        if (latest !== ctx.config) {
          ctx.config = latest;
          this.refreshLevels(latest);
          const next = latest.flows.find((f) => f.id === level.flow.id);
          if (!next) {
            this.log(
              'warn',
              top
                ? t('流程已被删除，结束运行', 'Flow was deleted; ending the run')
                : t(`子流程「${level.flow.name || level.flow.id}」已被删除，返回上层`, `Sub-flow "${level.flow.name || level.flow.id}" was deleted; returning to the caller`),
            );
            break;
          }
          configChanged = i > 1;
        }
        const flow = level.flow;
        const { repeat } = flow;
        if (repeat.mode === 'once' && i > 1) break;
        if (repeat.mode === 'times' && i > repeat.times) break;
        await ctx.waitIfPaused();
        if (repeat.stopWhen) {
          const r = await checkCondition(ctx, repeat.stopWhen);
          if (r.ok) {
            const cond = conditionName(ctx.config, repeat.stopWhen);
            this.log('debug', t(`满足停止条件（${cond}），不再循环`, `Stop condition met (${cond}); ending the loop`));
            break;
          }
        }
        const loopStart = loopStartIndex(flow);
        level.iteration = i;
        level.index = i === 1 ? 0 : loopStart;
        this.setState({
          stepStatuses: { ...this.state.stepStatuses, ...Object.fromEntries(flow.steps.map((s, k) => [s.id, k < level.index ? 'skipped' : 'pending'] as const)) },
        });
        this.syncStack();
        if (repeat.mode !== 'once') {
          this.log(
            'debug',
            level.index > 0
              ? t(`本轮开始（从步骤 ${level.index + 1} 起）`, `Round started (from step ${level.index + 1})`)
              : t('本轮开始', 'Round started'),
          );
        }
        if (configChanged) this.log('info', t('配置已更新，本轮起使用新配置', 'Configuration updated; using it from this round on'));
        this.roundActiveMs = 0;
        this.idleAlerted = false;
        const startedAt = Date.now();

        try {
          await this.round(ctx, level, guard);
          // 本层完整跑完一轮：本层与外层的恢复计数都清零（外层调用的是不会结束的子流程时，外层自己永远跑不完一轮）
          for (const l of this.levels) l.attempts = 0;
          this.pageRecoveries = 0;
        } catch (e) {
          if (!(e instanceof PageLost) || !top) throw e;
          if (!this.deps.recoverPage || this.pageRecoveries >= MAX_RECOVERIES) {
            throw new AbortRun(
              this.pageRecoveries
                ? t(`${e.message}，已连续恢复 ${this.pageRecoveries} 次仍失败`, `${e.message}; still failing after ${this.pageRecoveries} consecutive recoveries`)
                : e.message,
            );
          }
          this.pageRecoveries++;
          await this.deps.recoverPage(e.message);
          this.log('warn', t(`页面已恢复，重新执行本轮（第 ${this.pageRecoveries}/${MAX_RECOVERIES} 次恢复）`, `Page recovered; rerunning this round (recovery ${this.pageRecoveries}/${MAX_RECOVERIES})`));
          i--;
          continue;
        }

        const more = repeat.mode === 'forever' || (repeat.mode === 'times' && i < repeat.times);
        // 一轮里的步骤可能全都立即完成或跳过：不隔开的话整个进程一直在这里空转，界面卡死、页面事件也进不来
        if (more) await sleep(ctx, Math.max(repeat.intervalMs, MIN_ROUND_MS - (Date.now() - startedAt)));
      }
    } finally {
      this.levels.pop();
      this.syncStack();
    }
  }

  /** 执行一轮的步骤（从 level.index 开始） */
  private async round(ctx: RunContext, level: Level, guard: PopupGuard): Promise<void> {
    while (level.index < level.flow.steps.length) {
      const flow = level.flow;
      const step = flow.steps[level.index]!;
      await ctx.waitIfPaused();
      if (!step.enabled) {
        this.setStepStatus(step.id, 'skipped');
        this.report(level, step, describeStep(ctx.config, step), Date.now(), 1, 'skipped', { reason: t('已停用', 'Disabled') });
        level.index++;
        continue;
      }
      const monitor = monitorOf(this.levels);
      try {
        if (monitor) {
          const hit = await this.findExpired(ctx, monitor);
          if (hit) throw hit;
        }
        await this.runStep(ctx, step, level.index, guard, monitor);
      } catch (e) {
        if (!(e instanceof RecoveryNeeded)) throw e;
        let hit = e;
        // 等人工处理：在正在执行的这一层原地等，处理完从被中断的步骤接着执行
        if (hit.rule.action === 'human') {
          if (await this.awaitHuman(ctx, hit, monitor?.every ?? 2000)) {
            this.setStepStatus(step.id, 'pending');
            continue;
          }
          const then = hit.rule.onHumanTimeout;
          if (then === 'abort') throw new AbortRun(t(`「${hit.ruleName}」等待人工处理超时`, `"${hit.ruleName}": timed out waiting for manual handling`));
          hit = new RecoveryNeeded({ ...hit.rule, action: then }, hit.ruleName, hit.depth);
        }
        // 外层的规则：结束本层，交给那一层恢复
        if (hit.depth < level.depth) throw hit;
        if (hit.rule.action === 'escalate') {
          const msg = t(`失效规则「${hit.ruleName}」要求交给上层处理`, `Recovery rule "${hit.ruleName}" asks to hand over to the caller`);
          throw level.depth === 0 ? new AbortRun(t(`${msg}，但这已是最外层流程`, `${msg}, but this is already the top-level flow`)) : new Escalated(msg);
        }
        const r = await this.recover(ctx, flow, hit, ++level.attempts);
        level.index = r.index;
        if (r.switched) level.attempts = 0; // 新账号重新计数
        continue;
      }
      if (this.stepMode) this.pause();
      level.index++;
    }
  }

  /** 配置刷新后，调用链上各层换成最新版本的流程，并按步骤 id 找回当前位置 */
  private refreshLevels(config: AppConfig): void {
    for (const level of this.levels) {
      const next = config.flows.find((f) => f.id === level.flow.id);
      if (!next) continue;
      const current = level.flow.steps[level.index]?.id;
      level.flow = next;
      const at = current ? next.steps.findIndex((s) => s.id === current) : -1;
      if (at >= 0) level.index = at;
    }
  }

  /** 运行状态里的调用栈 */
  private syncStack(): void {
    if (!this.levels.length) return;
    this.setState({
      stack: this.levels.map((l) => ({
        flowId: l.flow.id,
        iteration: l.iteration,
        totalIterations: totalOf(l.flow),
        currentStepId: l.flow.steps[l.index]?.id,
      })),
    });
  }

  /** 调用子流程：在当前调用链上执行一层；子流程交给上层时本步骤失败 */
  private async callFlow(ctx: RunContext, step: Extract<Step, { type: 'runFlow' }>, guard: PopupGuard): Promise<void> {
    const flow = ctx.config.flows.find((f) => f.id === step.flowId);
    if (!flow) throw new Error(step.flowId ? t(`调用的流程不存在（${step.flowId}）`, `Called flow not found (${step.flowId})`) : t('未选择要调用的流程', 'No flow selected to call'));
    if (this.levels.length >= MAX_FLOW_DEPTH) throw new Error(t(`流程嵌套超过 ${MAX_FLOW_DEPTH} 层`, `Flows nested more than ${MAX_FLOW_DEPTH} levels deep`));
    if (this.levels.some((l) => l.flow.id === flow.id)) throw new Error(t(`流程「${flow.name}」已在调用链上，不能循环调用`, `Flow "${flow.name}" is already in the call chain; circular calls are not allowed`));
    this.log('debug', t(`进入子流程「${flow.name || flow.id}」`, `Entering sub-flow "${flow.name || flow.id}"`));
    try {
      await this.loop(ctx, flow, guard);
    } catch (e) {
      // 子流程中止（步骤失败且策略为中止、恢复次数用尽等）：本步骤失败，按本步骤的失败策略处理
      if (e instanceof AbortRun) throw new Error(t(`子流程「${flow.name || flow.id}」中止：${e.message}`, `Sub-flow "${flow.name || flow.id}" aborted: ${e.message}`));
      throw e;
    }
    this.log('debug', t(`子流程「${flow.name || flow.id}」结束`, `Sub-flow "${flow.name || flow.id}" finished`));
  }

  private async runStep(ctx: RunContext, step: Step, index: number, guard: PopupGuard, monitor: Monitor | null): Promise<void> {
    const label = step.name
      ? t(`步骤 ${index + 1}「${step.name}」`, `Step ${index + 1} "${step.name}"`)
      : t(`步骤 ${index + 1}「${describeStep(ctx.config, step)}」`, `Step ${index + 1} · ${describeStep(ctx.config, step)}`);
    const { policy, retries, retryIntervalMs } = step.onFailure;
    this.currentLabel = label;
    this.syncStack();
    this.setStepStatus(step.id, 'running');
    const level = this.levels.at(-1)!;
    const startedAt = Date.now();
    const report = (attempt: number, outcome: StepOutcome, extra: Partial<StepResult> = {}) =>
      this.report(level, step, step.name || describeStep(ctx.config, step), startedAt, attempt + 1, outcome, extra);

    for (let attempt = 0; ; attempt++) {
      let key: string | null = null;
      try {
        const gate = await this.gate(ctx, step);
        key = gate.key;
        if (gate.skip !== null) {
          if (gate.key !== null) this.remember(step.id, gate.key);
          this.setStepStatus(step.id, 'skipped');
          this.log(gate.quiet ? 'debug' : 'info', t(`${label}：${gate.skip}`, `${label}: ${gate.skip}`), { brief: null });
          report(attempt, 'skipped', { reason: gate.skip });
          return;
        }
        // 调用子流程不受超时与卡死检测约束：子流程的每一步各自受检测，失效检测也在子流程里进行（含外层规则）
        // 进入、结束子流程有自己的日志
        if (step.type === 'runFlow') await this.callFlow(ctx, step, guard);
        else {
          const began = Date.now();
          const slow = setTimeout(() => {
            if (this.state.status === 'running') this.log('info', t(`${label}还在进行，已 ${duration(SLOW_STEP_MS)}`, `${label} is still running after ${duration(SLOW_STEP_MS)}`), { brief: null });
          }, SLOW_STEP_MS);
          const detail = await this.watched(ctx, step, guard, monitor).finally(() => clearTimeout(slow));
          const took = Date.now() - began;
          const time = took >= 1000 ? t(`（${duration(took)}）`, ` (${duration(took)})`) : '';
          // 等待通过、计算脚本没什么可说的：只进文件；等得久、提示过“还在进行”的，面板上也交代一声
          const quiet = !detail && (step.type === 'wait' || step.type === 'sleep' || step.type === 'compute') && took < SLOW_STEP_MS;
          this.log(quiet ? 'debug' : 'info', t(`${label}${detail ? `：${detail}` : ''}${time}`, `${label}${detail ? `: ${detail}` : ''}${time}`), { brief: detail && TELLING_STEPS.has(step.type) ? t(`${step.name || describeStep(ctx.config, step)}：${detail}`, `${step.name || describeStep(ctx.config, step)}: ${detail}`) : null });
        }
        if (gate.key !== null) this.remember(step.id, gate.key);
        this.setStepStatus(step.id, 'done');
        report(attempt, 'done');
        return;
      } catch (e) {
        if (e instanceof StopError || ctx.signal.aborted) throw new StopError();
        if (e instanceof ObserveStop) {
          if (key !== null) this.remember(step.id, key); // 可能已经点了一部分，同一个键不再执行
          this.setStepStatus(step.id, 'skipped');
          this.log('warn', t(`${label}中途停止：${e.message}`, `${label} stopped midway: ${e.message}`));
          report(attempt, 'skipped', { reason: e.message });
          return;
        }
        if (e instanceof RecoveryNeeded) {
          this.setStepStatus(step.id, 'skipped');
          this.log('warn', t(`${label}已中断：${e.message}`, `${label} interrupted: ${e.message}`));
          report(attempt, 'interrupted', { reason: e.message });
          throw e;
        }
        if (e instanceof PageLost) {
          this.setStepStatus(step.id, 'failed');
          this.log('error', t(`${label}失败：${e.message}`, `${label} failed: ${e.message}`));
          report(attempt, 'interrupted', { reason: e.message });
          throw e;
        }
        const reason = (e as Error).message.split('\n')[0] ?? t('未知错误', 'Unknown error');
        if (policy === 'retry' && attempt < retries) {
          this.log('warn', t(`${label}失败：${reason}，${retryIntervalMs ? `${duration(retryIntervalMs)}后` : '马上'}重试（第 ${attempt + 1}/${retries} 次）`, `${label} failed: ${reason}; retry ${attempt + 1}/${retries} in ${duration(retryIntervalMs)}`));
          await sleep(ctx, retryIntervalMs);
          continue;
        }
        this.setStepStatus(step.id, policy === 'skip' ? 'skipped' : 'failed');
        const screenshot = await this.failureShot(ctx, `步骤${index + 1}_${step.name || step.type}`);
        report(attempt, 'failed', { reason, screenshot, continued: policy === 'skip' || undefined });
        if (policy === 'skip') {
          this.log('warn', t(`${label}失败，已跳过：${reason}`, `${label} failed, skipped: ${reason}`));
          return;
        }
        if (policy === 'pause' && !this.deps.noHumanResume) {
          await this.waitForHuman(ctx, label, reason);
          this.setStepStatus(step.id, 'running');
          this.log('info', t(`${label}重新执行`, `${label} rerunning`));
          continue;
        }
        throw new AbortRun(t(`${label}失败：${reason}`, `${label} failed: ${reason}`));
      }
    }
  }

  /** 失败暂停：通知并等待人工处理，点「继续」（或单步）后返回；停止则抛 StopError */
  private async waitForHuman(ctx: RunContext, label: string, reason: string): Promise<void> {
    const message = t(`${label}失败：${reason}`, `${label} failed: ${reason}`);
    this.log(
      'warn',
      t(
        `${message}。已暂停，请在页面上处理后点「继续」从本步重新执行，或点「停止」结束`,
        `${message}. Paused: fix it on the page, then click "Resume" to rerun this step, or "Stop" to end`,
      ),
    );
    this.pause(true);
    this.setState({ error: t(`${message}（已暂停，等待人工处理）`, `${message} (paused, waiting for manual handling)`) });
    const flow = this.levels[0]?.flow;
    this.deps.notify?.(t(`流程「${flow?.name || flow?.id || ''}」等待人工处理`, `Flow "${flow?.name || flow?.id || ''}" is waiting for manual handling`), message);
    this.deps.onFault?.(message);
    await ctx.waitIfPaused();
    this.setState({ error: undefined });
  }

  /**
   * 执行步骤并看守：停止立即生效；页面崩溃、步骤超时后仍未结束（卡死）抛 PageLost；
   * 对话框“视为失败”时让步骤失败。被放弃的步骤 Promise 在后台自行结束。
   */
  private watched(ctx: RunContext, step: Step, guard: PopupGuard, monitor: Monitor | null): Promise<string | void> {
    const dialogs = this.deps.getDialogs?.();
    dialogs?.takeFailure(); // 清掉步骤开始前的旧记录
    // 不限时的轮询步骤、滚动步骤：按“多久没有进展”判断卡死；其余按“超时 + 宽限”
    const byProgress = step.type === 'scroll' || step.type === 'clickPlan' || (step.timeoutMs === 0 && POLLING_STEPS.has(step.type));
    const extra = step.type === 'sleep' ? Math.max(step.durationMs, step.maxDurationMs) : 0;
    const limit = byProgress || step.timeoutMs === 0 ? Infinity : step.timeoutMs + extra + HANG_GRACE_MS;
    const checkEvery = monitor?.every ?? Infinity;
    // 步骤级中止：步骤结束或被放弃（卡死、失效、对话框失败）时让其内部轮询 / 延时立即停下，
    // 不限时的等待不会在后台一直跑，也不会在之后误取用运行数据
    const stepAbort = new AbortController();
    const stepCtx: RunContext = Object.create(ctx, { signal: { value: AbortSignal.any([ctx.signal, stepAbort.signal]) } });
    const work = executeStep(stepCtx, step, guard);
    return new Promise<string | void>((resolve, reject) => {
      let active = 0;
      let lastTick = this.progressTick;
      let stalled = 0;
      let sinceCheck = 0;
      let checking = false;
      let done = false;
      const finish = (err?: unknown, detail?: string | void) => {
        if (done) return;
        done = true;
        clearInterval(timer);
        stepAbort.abort();
        if (err === undefined) resolve(detail);
        // 失效中断：等被打断的步骤真正停下（如点击计划点完当前这一下）再恢复，最多等一个宽限期
        else if (err instanceof RecoveryNeeded) void Promise.race([work.catch(() => undefined), new Promise((r) => setTimeout(r, HANG_GRACE_MS))]).then(() => reject(err));
        else reject(err);
      };
      const timer = setInterval(() => {
        if (ctx.signal.aborted) return finish(new StopError());
        if (this.deps.getSession()?.crashed) return finish(new PageLost(t('页面崩溃', 'Page crashed')));
        const dialog = this.deps.getDialogs?.()?.takeFailure();
        if (dialog) return finish(new Error(dialog));
        if (this.state.status === 'paused') return;
        active += WATCH_INTERVAL_MS;
        this.roundActiveMs += WATCH_INTERVAL_MS;
        if (active > limit) return finish(new PageLost(t(`页面无响应（步骤 ${Math.round(limit / 1000)} 秒未结束）`, `Page unresponsive (step not finished after ${Math.round(limit / 1000)}s)`)));
        if (byProgress) {
          if (this.progressTick !== lastTick) {
            lastTick = this.progressTick;
            stalled = 0;
          } else if ((stalled += WATCH_INTERVAL_MS) > PROGRESS_HANG_MS) {
            return finish(new PageLost(t(`页面无响应（${Math.round(PROGRESS_HANG_MS / 1000)} 秒没有进展）`, `Page unresponsive (no progress for ${Math.round(PROGRESS_HANG_MS / 1000)}s)`)));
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
        (detail) => {
          // 步骤结束前刚弹出的“视为失败”对话框也要算上
          const dialog = this.deps.getDialogs?.()?.takeFailure();
          finish(dialog ? new Error(dialog) : undefined, detail);
        },
        (e: unknown) => finish(this.deps.getSession()?.crashed ? new PageLost(t('页面崩溃', 'Page crashed')) : e),
      );
    });
  }

  /** 步骤开始前的检查：返回跳过原因（null = 执行）与要记住的 onceKey；条件配置有误、键无法解析时抛错，按失败策略处理 */
  private async gate(ctx: RunContext, step: Step): Promise<Gate> {
    let key: string | null = null;
    if (step.onceKey.trim()) {
      const r = resolveText(ctx, step.onceKey.trim());
      if (!r.ok) throw new Error(t(`“每个键只执行一次”的键无法解析：${r.reason}`, `Could not resolve the "once per key" key: ${r.reason}`));
      key = r.value;
      if (this.executedKeys.get(step.id)?.has(key)) return { skip: t(`已对「${key}」执行过`, `Already ran for "${key}"`), key: null, quiet: true };
    }
    if (step.runIf) {
      const r = await checkCondition(ctx, step.runIf);
      if (!r.ok) return { skip: r.reason, key: null, quiet: true };
    }
    // 点击计划有误时照常报错
    const plan = step.type === 'clickPlan' ? readPlan(ctx, step) : null;
    if (typeof plan === 'string') return { skip: plan, key, quiet: true };
    if (step.observed && ctx.observing()) {
      return { skip: plan ? t(`观察模式不点击：${describePlan(plan)}`, `observe mode, not clicking: ${describePlan(plan)}`) : t('观察模式不执行', 'observe mode, not executed'), key, quiet: false };
    }
    return { skip: null, key };
  }

  private remember(stepId: string, key: string): void {
    let keys = this.executedKeys.get(stepId);
    if (!keys) this.executedKeys.set(stepId, (keys = new Set()));
    keys.add(key);
    if (keys.size > MAX_ONCE_KEYS) keys.delete(keys.values().next().value!);
  }

  /** 依次检测失效规则（外层在前），返回第一个成立的；条件配置有误时提示一次并视为不成立 */
  private async findExpired(ctx: RunContext, monitor: Monitor): Promise<RecoveryNeeded | null> {
    for (const { rule, depth } of monitor.rules) {
      const name = rule.name || describeCondition(ctx.config, rule.condition);
      try {
        const r = await checkCondition(ctx, rule.condition);
        if (r.ok) return new RecoveryNeeded(rule, name, depth);
      } catch (e) {
        if (e instanceof ConfigError && !this.ruleErrors.has(rule.id)) {
          this.ruleErrors.add(rule.id);
          this.log('warn', t(`失效规则「${name}」配置有误，已忽略：${e.message}`, `Recovery rule "${name}" is misconfigured and was ignored: ${e.message}`));
        }
      }
    }
    return null;
  }

  /**
   * 等人工处理（如滑块验证码）：暂停并通知，按检测间隔复查条件。条件不再成立、或点了「继续」/「单步」时返回 true；
   * 等待超过规则的上限返回 false（恢复为运行状态，由调用方按超时动作处理）；停止抛 StopError。
   * 页面正在跳转等导致检测出错时视为仍未处理。
   */
  private async awaitHuman(ctx: RunContext, e: RecoveryNeeded, every: number): Promise<boolean> {
    const { humanWaitMs: limit, reasonData, resumeScriptId } = e.rule;
    const [key = '', ...path] = reasonData.trim().split('.');
    const reason = key ? getPath(ctx.data?.get(key)?.value, path.join('.')) : undefined;
    const message = reason === undefined || reason === null || reason === '' ? e.message : t(`${e.message}：${preview(reason)}`, `${e.message}: ${preview(reason)}`);
    const how = resumeScriptId
      ? t('看过后点「继续」就解除，接着执行', 'click "Resume" to clear it and carry on')
      : t('在页面上处理完后自动继续，也可点「继续」', 'resumes automatically once handled on the page, or click "Resume"');
    this.log(
      'warn',
      t(
        `${message}，已暂停等待人工处理${limit ? `（最长 ${duration(limit)}）` : ''}：${how}`,
        `${message}; paused for manual handling${limit ? ` (up to ${duration(limit)})` : ''}: ${how}`,
      ),
    );
    this.pause(true);
    this.setState({ error: t(`${message}（等待人工处理）`, `${message} (waiting for manual handling)`) });
    const root = this.levels[0]?.flow;
    this.deps.notify?.(t(`流程「${root?.name || root?.id || ''}」等待人工处理`, `Flow "${root?.name || root?.id || ''}" is waiting for manual handling`), e.ruleName);
    this.deps.onFault?.(message);
    const gate = this.pauseGate;
    const started = Date.now();
    try {
      for (;;) {
        await Promise.race([gate?.promise, new Promise((r) => setTimeout(r, every))]);
        if (ctx.signal.aborted) throw new StopError();
        if (this.pauseGate !== gate) {
          if (resumeScriptId) await this.runResumeScript(ctx, resumeScriptId);
          this.log('info', t('人工处理后继续执行', 'Resumed after manual handling'));
          return true;
        }
        const still = await checkCondition(ctx, e.rule.condition).then(
          (r) => r.ok,
          () => true,
        );
        if (ctx.signal.aborted) throw new StopError();
        if (this.pauseGate !== gate) continue; // 检测期间点了「继续」
        if (!still) {
          this.release();
          this.log('info', t(`「${e.ruleName}」已解除，继续执行`, `"${e.ruleName}" cleared; resuming`));
          return true;
        }
        if (limit && Date.now() - started >= limit) {
          this.release();
          this.log('warn', t(`「${e.ruleName}」等待人工处理已超过 ${duration(limit)}`, `"${e.ruleName}": waited for manual handling longer than ${duration(limit)}`));
          return false;
        }
      }
    } finally {
      this.setState({ error: undefined });
    }
  }

  /** 点了「继续」：运行规则指定的计算脚本清掉状态。出错只记日志，条件还成立会再次暂停 */
  private async runResumeScript(ctx: RunContext, id: string): Promise<void> {
    const script = ctx.config.scripts.find((s) => s.id === id && s.timing === 'compute');
    try {
      if (!script) throw new Error(t(`计算脚本不存在（${id}）`, `Compute script not found (${id})`));
      if (!ctx.compute) throw new Error(t('计算脚本不可用', 'Compute scripts are unavailable'));
      await ctx.compute(computeJob(ctx, script), 30_000, ctx.signal);
    } catch (err) {
      if (ctx.signal.aborted) throw new StopError();
      this.log('error', t(`「继续」时运行的脚本出错：${(err as Error).message}`, `The script run on "Resume" failed: ${(err as Error).message}`));
    }
  }

  /** 失效恢复：超过上限则中止；否则等待递增的间隔，返回重新执行的步骤下标 */
  private async recover(ctx: RunContext, flow: Flow, e: RecoveryNeeded, attempt: number): Promise<{ index: number; switched: boolean }> {
    const u = flow.unattended;
    const title = flow.name || flow.id;
    let target = e.rule.restartFromStepId ? flow.steps.findIndex((s) => s.id === e.rule.restartFromStepId) : 0;
    if (target < 0) {
      this.log('warn', t(`失效规则「${e.ruleName}」的恢复起点步骤已删除，改为从第一步开始`, `The restart step of recovery rule "${e.ruleName}" was deleted; starting from the first step`));
      target = 0;
    }
    if (e.rule.action === 'nextAccount') {
      if (u.autoSwitchAccount) return { index: await this.nextAccount(ctx, flow, e, target), switched: true };
      if (!this.ruleErrors.has(`${e.rule.id}:switch`)) {
        this.ruleErrors.add(`${e.rule.id}:switch`);
        this.log(
          'warn',
          t(
            `失效规则「${e.ruleName}」设为换号，但未开启“允许自动换号”，按重新执行处理`,
            `Recovery rule "${e.ruleName}" is set to switch accounts, but "Allow automatic account switching" is off; rerunning instead`,
          ),
        );
      }
    }
    if (attempt > u.maxAttempts) throw new AbortRun(t(`失效规则「${e.ruleName}」持续成立，已连续恢复 ${u.maxAttempts} 次仍未恢复正常`, `Recovery rule "${e.ruleName}" still matches after ${u.maxAttempts} consecutive recoveries`));
    const delay = Math.min(u.retryDelayMs * 3 ** (attempt - 1), MAX_RETRY_DELAY_MS);
    const plan = t(`${duration(delay)}后从步骤 ${target + 1} 重新执行（第 ${attempt}/${u.maxAttempts} 次恢复）`, `rerunning from step ${target + 1} in ${duration(delay)} (recovery ${attempt}/${u.maxAttempts})`);
    this.log('warn', t(`${e.message}，${plan}`, `${e.message}; ${plan}`));
    this.deps.notify?.(t(`流程「${title}」检测到失效`, `Flow "${title}" hit a recovery rule`), t(`${e.ruleName}：${plan}`, `${e.ruleName}: ${plan}`));
    await this.failureShot(ctx, `失效_${e.ruleName}`);
    await sleep(ctx, delay);
    this.resetFrom(flow, target);
    return { index: target, switched: false };
  }

  /** 换号：当前账号标记为用尽，按顺序换到下一个启用且未用尽的账号；都用尽则中止 */
  private async nextAccount(ctx: RunContext, flow: Flow, e: RecoveryNeeded, target: number): Promise<number> {
    const accounts = ctx.config.accounts.filter((a) => a.enabled);
    if (!this.deps.switchAccount || !accounts.length) throw new AbortRun(t(`失效规则「${e.ruleName}」要求换号，但方案中没有参与自动换号的账号`, `Recovery rule "${e.ruleName}" asks to switch accounts, but no account in the scheme takes part in automatic switching`));
    const label = (id: string | null) => accountLabel(ctx.config.accounts.find((a) => a.id === id), ctx.config.variables) || t('未命名账号', 'Unnamed account');
    const cur = this.deps.getAccountId?.() ?? null;
    if (cur) this.exhausted.add(cur);
    const at = accounts.findIndex((a) => a.id === cur);
    const next = [...accounts.slice(at + 1), ...accounts.slice(0, at + 1)].find((a) => !this.exhausted.has(a.id));
    if (!next) throw new AbortRun(t(`失效规则「${e.ruleName}」成立，${accounts.length} 个账号均已用尽`, `Recovery rule "${e.ruleName}" matched; all ${accounts.length} accounts are used up`));
    const plan = t(
      `账号「${label(cur)}」已用尽，换到账号「${label(next.id)}」，从步骤 ${target + 1} 重新执行`,
      `account "${label(cur)}" used up; switching to account "${label(next.id)}" and rerunning from step ${target + 1}`,
    );
    this.log('warn', t(`${e.message}，${plan}`, `${e.message}; ${plan}`));
    this.deps.notify?.(t(`流程「${flow.name || flow.id}」自动换号`, `Flow "${flow.name || flow.id}" switched accounts`), t(`${e.ruleName}：${plan}`, `${e.ruleName}: ${plan}`));
    await this.failureShot(ctx, `换号_${e.ruleName}`);
    await this.deps.switchAccount(next.id);
    // 之后的步骤按新账号的变量取值
    ctx.config = this.deps.getConfig();
    this.refreshLevels(ctx.config);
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
    const flow = this.levels.at(-1)?.flow;
    const u = flow?.unattended;
    if (!u || u.idleAlertMs <= 0 || this.idleAlerted || this.roundActiveMs < u.idleAlertMs) return;
    this.idleAlerted = true;
    const key = u.idleAlertDataKey.trim();
    const entry = key ? ctx.data?.get(key) : undefined;
    const shown = entry ? preview(entry.value) : t('（无数据）', '(no data)');
    const extra = key ? t(`；${key}：${shown}`, `; ${key}: ${shown}`) : '';
    const message = t(
      `本轮已持续 ${duration(this.roundActiveMs)} 仍未结束，当前：${this.currentLabel}${extra}`,
      `This round has run for ${duration(this.roundActiveMs)} without finishing; current: ${this.currentLabel}${extra}`,
    );
    this.log('warn', message);
    this.deps.notify?.(t(`流程「${flow!.name || flow!.id}」长时间未完成`, `Flow "${flow!.name || flow!.id}" is taking too long`), message);
  }

  private report(level: Level, step: Step, label: string, startedAt: number, attempts: number, outcome: StepOutcome, extra: Partial<StepResult> = {}): void {
    this.deps.onStep?.({
      flowId: level.flow.id,
      flow: level.flow.name || level.flow.id,
      depth: level.depth,
      round: level.iteration,
      index: level.flow.steps.indexOf(step),
      stepId: step.id,
      type: step.type,
      label,
      outcome,
      startedAt,
      durationMs: Date.now() - startedAt,
      attempts,
      ...extra,
    });
  }

  /** 失败现场截图，只保留最近 MAX_FAILURE_SHOTS 张；返回截图路径 */
  private async failureShot(ctx: RunContext, what: string): Promise<string | undefined> {
    if (this.deps.getSession()?.crashed) return undefined;
    try {
      const dir = this.deps.screenshotDir;
      await mkdir(dir, { recursive: true });
      const stamp = new Date().toISOString().replace(/[:.]/g, '-');
      const file = join(dir, `${FAILURE_SHOT_PREFIX}${stamp}_${what.replace(/[\\/:*?"<>|\s]+/g, '_').slice(0, 60)}.png`);
      await ctx.page.screenshot({ path: file, timeout: 5000 });
      this.log('info', t('已保存失败截图', 'Saved a screenshot of the failure'), { brief: null, file });
      void this.pruneShots(dir);
      return file;
    } catch (e) {
      this.log('warn', t(`失败截图未保存：${(e as Error).message.split('\n')[0]}`, `Failure screenshot not saved: ${(e as Error).message.split('\n')[0]}`));
      return undefined;
    }
  }

  private async pruneShots(dir: string): Promise<void> {
    try {
      const shots = (await readdir(dir)).filter((f) => f.startsWith(FAILURE_SHOT_PREFIX));
      if (shots.length > MAX_FAILURE_SHOTS) {
        const dated = await Promise.all(shots.map(async (f) => ({ f, t: (await stat(join(dir, f))).mtimeMs })));
        dated.sort((a, b) => b.t - a.t);
        await Promise.all(dated.slice(MAX_FAILURE_SHOTS).map(({ f }) => unlink(join(dir, f)).catch(() => undefined)));
      }
    } catch {
      // 清理旧截图失败不影响运行
    }
  }

  private setStepStatus(stepId: string, status: RunnerState['stepStatuses'][string]): void {
    this.setState({ stepStatuses: { ...this.state.stepStatuses, [stepId]: status } });
  }

  private setState(patch: Partial<RunnerState>): void {
    this.state = { ...this.state, ...patch };
    this.deps.onState(this.getState());
  }

  private log(level: LogLevel, message: string, { brief = message, file }: Pick<LogEntry, 'brief' | 'file'> = {}): void {
    // 正在执行的是哪个流程、它自己的第几轮：[处理订单 · 第 12 轮]（只跑一轮的不写轮次）
    const now = this.levels.at(-1);
    const name = now && (now.flow.name || now.flow.id);
    const prefix = !now?.iteration ? '' : totalOf(now.flow) === 1 ? `[${name}] ` : t(`[${name} · 第 ${now.iteration} 轮] `, `[${name} · round ${now.iteration}] `);
    this.deps.onLog({ time: Date.now(), level, message: prefix + message, brief, ...(file ? { file } : {}) });
  }
}
