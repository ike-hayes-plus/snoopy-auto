import type { Page } from 'playwright-core';
import type { LogLevel } from '../../shared/ipc';
import type { AppConfig } from '../../shared/types';
import type { ScriptHost } from '../browser/scripts';
import type { RuntimeData } from '../runtime-data';

/** 一次运行期间步骤执行所需的一切 */
export interface RunContext {
  page: Page;
  /** 见 BrowserSession.pointerScale；运行中可能随窗口缩放变化 */
  pointerScale(): number;
  /** 配置快照：每轮开始时更新为最新配置，一轮之内不变 */
  config: AppConfig;
  /** 用户脚本注入；未接入时为 null */
  scripts: ScriptHost | null;
  /** 运行数据（随浏览器存在）；未接入时为 null */
  data: RuntimeData | null;
  /** 截图保存目录 */
  screenshotDir: string;
  log(level: LogLevel, message: string): void;
  /** 停止信号 */
  signal: AbortSignal;
  /** 处于暂停时挂起，返回挂起时长（毫秒）；停止时抛出 StopError */
  waitIfPaused(): Promise<number>;
}

export class StopError extends Error {
  constructor() {
    super('已停止');
  }
}

/** 可暂停、可停止的延时（暂停期间不计时）；返回期间累计暂停时长 */
export async function sleep(ctx: RunContext, ms: number): Promise<number> {
  let remaining = ms;
  let paused = 0;
  while (remaining > 0) {
    paused += await ctx.waitIfPaused();
    const slice = Math.min(remaining, 200);
    await new Promise<void>((resolve, reject) => {
      if (ctx.signal.aborted) return reject(new StopError());
      const t = setTimeout(() => {
        ctx.signal.removeEventListener('abort', onAbort);
        resolve();
      }, slice);
      const onAbort = () => {
        clearTimeout(t);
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

/**
 * 轮询直到 fn 返回 ok 或超时。暂停期间不计入超时。
 * 超时抛出 StepTimeoutError，附带最后一次失败原因。
 */
export async function poll<T>(
  ctx: RunContext,
  timeoutMs: number,
  intervalMs: number,
  fn: () => Promise<Probe<T>>,
): Promise<T> {
  let deadline = Date.now() + timeoutMs;
  for (;;) {
    deadline += await ctx.waitIfPaused();
    if (ctx.signal.aborted) throw new StopError();
    const r = await fn();
    if (r.ok) return r.value;
    if (Date.now() >= deadline) throw new StepTimeoutError(`等待超时（${timeoutMs}ms）：${r.reason}`);
    deadline += await sleep(ctx, intervalMs);
  }
}
