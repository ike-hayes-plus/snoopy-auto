/**
 * 随运行数据自动运行的计算脚本（脚本的 onData）：所列路径的值有变化就运行一次，有没有流程在运行都一样。
 * 用来做不能漏的记录：手动操作页面、流程暂停或中止时照常进行。
 *
 * - 数据按写入当时的快照交给脚本，逐个排队执行（同一次写入触发多个脚本时按脚本列表的顺序），后面的写入不会让前面的丢掉。
 * - 没有步骤会执行它的决策，所以 observing 恒为 true。
 * - 出错只记日志，不影响流程。
 */
import { getPath } from '../../shared/data-match';
import { t } from '../../shared/i18n';
import type { LogLevel } from '../../shared/ipc';
import type { AppConfig, UserScript } from '../../shared/types';
import type { StepComputeJob } from '../runner/context';
import { computeJob } from '../runner/steps';
import type { RuntimeData } from '../runtime-data';

/** 排队上限：脚本跟不上写入时丢弃新的并提示，避免无限堆积 */
const MAX_QUEUE = 200;
export const AUTO_TIMEOUT_MS = 30_000;

export interface AutoComputeDeps {
  getConfig(): AppConfig;
  run(job: StepComputeJob, timeoutMs: number): Promise<unknown>;
  log(level: LogLevel, message: string): void;
}

const pathsOf = (s: UserScript) => (s.timing === 'compute' ? s.onData.split(/[,，\s]+/).filter(Boolean) : []);

export class AutoCompute {
  /** 脚本 id → 上次所列路径的值 */
  private last = new Map<string, string>();
  private queued = 0;
  private tail: Promise<void> = Promise.resolve();
  private closed = false;
  private dropped = false;

  constructor(
    private readonly data: RuntimeData,
    private readonly deps: AutoComputeDeps,
  ) {
    data.onSet((key) => this.check(key));
  }

  /** 已触发的都执行完 */
  idle(): Promise<void> {
    return this.tail;
  }

  /** 退出前收尾：不再接新的，已排队的最多再做 ms 毫秒；还没做完的放弃，不算出错 */
  async stop(ms: number): Promise<void> {
    this.closed = true;
    await Promise.race([this.tail, new Promise((r) => setTimeout(r, ms))]);
    this.dropped = true;
  }

  private check(key: string): void {
    if (this.closed) return;
    const config = this.deps.getConfig();
    for (const s of config.scripts) {
      const paths = pathsOf(s);
      if (!paths.some((p) => p.split('.')[0] === key)) continue;
      const now = JSON.stringify(paths.map((p) => getPath(this.data.get(p.split('.')[0]!)?.value, p.split('.').slice(1).join('.')) ?? null));
      if (this.last.get(s.id) === now) continue;
      this.last.set(s.id, now);
      const fail = (e: unknown) => {
        if (!this.dropped) this.deps.log('warn', t(`自动运行计算脚本「${s.name}」失败：${(e as Error).message}`, `Automatic run of compute script "${s.name}" failed: ${(e as Error).message}`));
      };
      if (this.queued >= MAX_QUEUE) {
        fail(new Error(t('排队过多，跳过这一次', 'too many runs queued; skipped this one')));
        continue;
      }
      let job: StepComputeJob;
      try {
        job = computeJob({ config, data: this.data, observing: () => true }, s);
      } catch (e) {
        fail(e);
        continue;
      }
      this.queued++;
      this.tail = this.tail
        .then(() => (this.dropped ? undefined : this.deps.run(job, AUTO_TIMEOUT_MS)))
        .then(() => undefined, fail)
        .finally(() => void this.queued--);
    }
  }
}
