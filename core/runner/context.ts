import type { Page } from 'playwright-core';
import type { LogLevel } from '../../shared/ipc';
import type { AppConfig, OcrMode } from '../../shared/types';
import type { ComputeJob } from '../compute/runtime';
import type { ScriptHost } from '../browser/scripts';
import type { RuntimeData } from '../runtime-data';
import { t } from '../../shared/i18n';

/** 一次运行期间步骤执行所需的一切 */
export interface RunContext {
  page: Page;
  /** 见 BrowserSession.pointerScale；运行中可能随窗口缩放变化 */
  pointerScale(): number;
  /** 配置快照：每轮开始时更新为最新配置，一轮之内不变 */
  config: AppConfig;
  /** 现在是否观察模式：读最新配置，不用 config 快照（一轮可能很久，中途切换要立即生效） */
  observing(): boolean;
  /** 用户脚本注入；未接入时为 null */
  scripts: ScriptHost | null;
  /** 运行数据（随浏览器存在）；未接入时为 null */
  data: RuntimeData | null;
  /** 截图保存目录 */
  screenshotDir: string;
  /** brief 见 LogEntry */
  log(level: LogLevel, message: string, brief?: string | null): void;
  /** 停止信号 */
  signal: AbortSignal;
  /** 处于暂停时挂起，返回挂起时长（毫秒）；停止时抛出 StopError */
  waitIfPaused(): Promise<number>;
  /** 长时间步骤（不限时等待、滚动）每推进一次调用，看门狗据此判断页面是否卡死 */
  progress?(): void;
  /** 在隔离环境中执行计算脚本（账号由宿主补上）；未接入时为 undefined */
  compute?(job: StepComputeJob, timeoutMs: number, signal: AbortSignal): Promise<unknown>;
  /** 识别图片（PNG）里的文字；未接入时为 undefined */
  ocr?(png: Buffer, mode: OcrMode): Promise<string>;
}

export type StepComputeJob = Omit<ComputeJob, 'id' | 'account'>;

export class StopError extends Error {
  constructor() {
    super(t('已停止', 'Stopped'));
  }
}

/** 受观察模式控制的步骤执行到一半时开启了观察模式：还没点的不再点，步骤按跳过处理 */
export class ObserveStop extends Error {}

/** 可暂停、可停止的延时（暂停期间不计时）；返回期间累计暂停时长 */
export async function sleep(ctx: RunContext, ms: number): Promise<number> {
  let remaining = ms;
  let paused = 0;
  while (remaining > 0) {
    paused += await ctx.waitIfPaused();
    const slice = Math.min(remaining, 200);
    await new Promise<void>((resolve, reject) => {
      if (ctx.signal.aborted) return reject(new StopError());
      const timer = setTimeout(() => {
        ctx.signal.removeEventListener('abort', onAbort);
        resolve();
      }, slice);
      const onAbort = () => {
        clearTimeout(timer);
        reject(new StopError());
      };
      ctx.signal.addEventListener('abort', onAbort, { once: true });
    });
    remaining -= slice;
  }
  return paused + (await ctx.waitIfPaused());
}

export type Probe<T = void> = { ok: true; value: T } | { ok: false; reason: string };

export const ok = <T>(value: T): Probe<T> => ({ ok: true, value });
export const fail = (reason: string): Probe<never> => ({ ok: false, reason });

export class StepTimeoutError extends Error {}

/** 时长的写法：1.5 秒、26 秒、2.3 分钟 */
export const duration = (ms: number) => {
  const tenth = (x: number) => Math.round(x * 10) / 10;
  if (ms >= 60_000) return t(`${tenth(ms / 60_000)} 分钟`, `${tenth(ms / 60_000)} min`);
  const s = ms < 10_000 ? tenth(ms / 1000) : Math.round(ms / 1000);
  return t(`${s} 秒`, `${s}s`);
};

/**
 * 轮询直到 fn 返回 ok 或超时（timeoutMs = 0 不限时）。暂停期间不计入超时。
 * 超时抛出 StepTimeoutError，附带最后一次失败原因。
 */
export async function poll<T>(
  ctx: RunContext,
  timeoutMs: number,
  intervalMs: number,
  fn: () => Promise<Probe<T>>,
): Promise<T> {
  let deadline = timeoutMs > 0 ? Date.now() + timeoutMs : Infinity;
  for (;;) {
    deadline += await ctx.waitIfPaused();
    if (ctx.signal.aborted) throw new StopError();
    const r = await fn();
    ctx.progress?.();
    if (r.ok) return r.value;
    if (Date.now() >= deadline) throw new StepTimeoutError(t(`等待超时（${duration(timeoutMs)}），${r.reason}`, `Timed out after ${duration(timeoutMs)}: ${r.reason}`));
    deadline += await sleep(ctx, intervalMs);
  }
}
