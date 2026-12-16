/**
 * 运行数据：页面脚本（如 WebSocket 拦截）写入、流程读取的临时数据。
 *
 * - 只在内存中，随浏览器打开而创建、关闭而清空；页面崩溃恢复不影响。
 * - 每条可设失效时间，过期即视为不存在，定时清理。
 * - 每次写入递增 seq：“等待数据更新”只认步骤开始之后的写入，并通过 onSet 逐次检查，不会漏掉。
 * - 值按 JSON 存储（深拷贝），限制单条大小与条数，防止页面写爆内存。
 */
import { DATA_KEY_PATTERN } from '../shared/data-match';
import type { DataEntryView } from '../shared/ipc';
import { t } from '../shared/i18n';

export const MAX_VALUE_BYTES = 64 * 1024;
export const MAX_ENTRIES = 500;
export const MAX_TTL_MS = 7 * 24 * 3600 * 1000;
const SWEEP_MS = 1000;

export interface DataEntry {
  value: unknown;
  updatedAt: number;
  /** null：不失效（直到关闭浏览器） */
  expiresAt: number | null;
  seq: number;
}

export class DataError extends Error {}

export class RuntimeData {
  private entries = new Map<string, DataEntry>();
  private seqCounter = 0;
  private listeners = new Set<(key: string, entry: DataEntry) => void>();
  private readonly timer: ReturnType<typeof setInterval>;

  constructor(
    /** 数据有变化（写入、删除、过期） */
    private readonly onChange: () => void = () => undefined,
    private readonly now: () => number = Date.now,
  ) {
    this.timer = setInterval(() => this.sweep(), SWEEP_MS);
    this.timer.unref?.();
  }

  /** 最近一次写入的序号 */
  get seq(): number {
    return this.seqCounter;
  }

  set(key: string, value: unknown, ttlMs?: number): DataEntry {
    if (!DATA_KEY_PATTERN.test(key)) throw new DataError(t(`数据名「${key.slice(0, 64)}」不合法：1–64 个字符，不能含空白、点和花括号`, `Invalid data key "${key.slice(0, 64)}": 1–64 characters, no whitespace, dots or braces`));
    if (value === undefined) throw new DataError(t(`数据「${key}」的值不能是 undefined，删除请用 del`, `Value of "${key}" can't be undefined; use del to delete it`));
    let json: string;
    try {
      json = JSON.stringify(value);
    } catch (e) {
      throw new DataError(t(`数据「${key}」无法转成 JSON：${(e as Error).message}`, `"${key}" can't be converted to JSON: ${(e as Error).message}`));
    }
    if (json.length > MAX_VALUE_BYTES) throw new DataError(t(`数据「${key}」过大（${json.length} 字节，上限 ${MAX_VALUE_BYTES}）`, `"${key}" is too large (${json.length} bytes, limit ${MAX_VALUE_BYTES})`));
    if (ttlMs !== undefined && !(ttlMs > 0 && ttlMs <= MAX_TTL_MS)) throw new DataError(t(`数据「${key}」的失效时间应在 1ms 到 7 天之间`, `TTL of "${key}" must be between 1 ms and 7 days`));
    this.sweep(false);
    if (!this.entries.has(key) && this.entries.size >= MAX_ENTRIES) throw new DataError(t(`运行数据已达 ${MAX_ENTRIES} 条上限，无法新增「${key}」`, `Runtime data reached the limit of ${MAX_ENTRIES} entries; can't add "${key}"`));
    const now = this.now();
    const entry: DataEntry = { value: JSON.parse(json), updatedAt: now, expiresAt: ttlMs ? now + ttlMs : null, seq: ++this.seqCounter };
    this.entries.set(key, entry);
    for (const l of this.listeners) l(key, entry);
    this.onChange();
    return entry;
  }

  /** 取有效数据；已过期返回 undefined */
  get(key: string): DataEntry | undefined {
    const e = this.entries.get(key);
    if (!e) return undefined;
    if (e.expiresAt !== null && e.expiresAt <= this.now()) {
      this.entries.delete(key);
      this.onChange();
      return undefined;
    }
    return e;
  }

  delete(key: string): boolean {
    const had = this.entries.delete(key);
    if (had) this.onChange();
    return had;
  }

  clear(): void {
    if (!this.entries.size) return;
    this.entries.clear();
    this.onChange();
  }

  /** 每次写入时回调（含写入前已过期的同名数据被覆盖） */
  onSet(listener: (key: string, entry: DataEntry) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** 所有有效数据的值，供脚本条件中的 data 使用 */
  values(): Record<string, unknown> {
    this.sweep(false);
    return Object.fromEntries([...this.entries].map(([k, e]) => [k, e.value]));
  }

  /** 界面展示用：值截断为预览 */
  view(maxPreview = 2000): DataEntryView[] {
    this.sweep(false);
    return [...this.entries]
      .map(([key, e]) => {
        const json = JSON.stringify(e.value);
        return { key, preview: json.length > maxPreview ? `${json.slice(0, maxPreview)}…` : json, updatedAt: e.updatedAt, expiresAt: e.expiresAt };
      })
      .sort((a, b) => b.updatedAt - a.updatedAt);
  }

  dispose(): void {
    clearInterval(this.timer);
    this.entries.clear();
    this.listeners.clear();
  }

  /** 删除过期数据；notify 为 false 时不触发 onChange（由调用方统一通知） */
  private sweep(notify = true): void {
    const now = this.now();
    let removed = false;
    for (const [k, e] of this.entries) {
      if (e.expiresAt !== null && e.expiresAt <= now) {
        this.entries.delete(k);
        removed = true;
      }
    }
    if (removed && notify) this.onChange();
  }
}
