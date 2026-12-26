/**
 * 执行日志出口：合并后批量推送界面，并按天写入日志文件。
 *
 * - 批量推送：高频日志（如脚本逐条记录 WebSocket 消息）不再一条一次 IPC + 整列表重渲染。
 * - debug 级别只写文件，不推送。
 * - 日志文件：logs/YYYY-MM-DD.log（本地日期），无人值守运行后可查；界面只保留最近 1000 条。
 * - 磁盘保护：单日文件写到上限就换名为 YYYY-MM-DD.1.log 再接着写（旧的 .1 被替换），所以最新的日志总在；
 *   只保留最近若干天，全部加起来超过总上限时从最旧的删起。
 * - 同步写文件：每批一次、量小；进程崩溃或退出时已写入的日志不会丢。
 */
import { appendFileSync, mkdirSync, readdirSync, renameSync, statSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import type { LogEntry } from '../shared/ipc';
import { t } from '../shared/i18n';

export const LOG_FLUSH_MS = 100;
export const LOG_RETAIN_DAYS = 14;
export const LOG_MAX_FILE_BYTES = 20 * 1024 * 1024;
export const LOG_MAX_TOTAL_BYTES = 200 * 1024 * 1024;
/** 一批最多推给界面这么多：界面也只留这些 */
const MAX_PUSH = 1000;
const FILE_RE = /^(\d{4}-\d{2}-\d{2})(\.1)?\.log$/;
const LEVEL = { debug: 'DEBUG', info: 'INFO ', warn: 'WARN ', error: 'ERROR' } as const;

const pad = (n: number, w = 2) => String(n).padStart(w, '0');
const dayOf = (t: number) => {
  const d = new Date(t);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
};
const clock = (t: number) => {
  const d = new Date(t);
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}.${pad(d.getMilliseconds(), 3)}`;
};

export function formatLine(e: LogEntry): string {
  const msg = e.message.replace(/\r?\n/g, '\n    ');
  return `${dayOf(e.time)} ${clock(e.time)} ${LEVEL[e.level]} ${msg}${e.file ? `  [${e.file}]` : ''}\n`;
}

export interface LogSinkOptions {
  flushMs?: number;
  retainDays?: number;
  maxFileBytes?: number;
  maxTotalBytes?: number;
  now?: () => number;
}

export class LogSink {
  private buffer: LogEntry[] = [];
  private timer: ReturnType<typeof setTimeout> | null = null;
  /** 当前写入的日期与已写字节数 */
  private day = '';
  private bytes = 0;
  private failed = false;
  private readonly flushMs: number;
  private readonly retainDays: number;
  private readonly maxFileBytes: number;
  private readonly maxTotalBytes: number;
  private readonly now: () => number;

  constructor(
    readonly dir: string,
    private readonly push: (entries: LogEntry[]) => void,
    opts: LogSinkOptions = {},
  ) {
    this.flushMs = opts.flushMs ?? LOG_FLUSH_MS;
    this.retainDays = opts.retainDays ?? LOG_RETAIN_DAYS;
    this.maxFileBytes = opts.maxFileBytes ?? LOG_MAX_FILE_BYTES;
    this.maxTotalBytes = opts.maxTotalBytes ?? LOG_MAX_TOTAL_BYTES;
    this.now = opts.now ?? Date.now;
  }

  write(entry: LogEntry): void {
    this.buffer.push(entry);
    this.timer ??= setTimeout(() => this.flush(), this.flushMs);
  }

  /** 立即推送并写盘（退出前调用） */
  flush(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    if (!this.buffer.length) return;
    const batch = this.buffer;
    this.buffer = [];
    this.writeFile(batch);
    const shown = batch.filter((e) => e.level !== 'debug');
    if (shown.length) this.push(shown.slice(-MAX_PUSH));
  }

  private writeFile(batch: LogEntry[]): void {
    if (this.failed) return;
    try {
      const today = dayOf(this.now());
      if (today !== this.day) this.rollTo(today);
      const text = batch.map(formatLine).join('');
      const size = Buffer.byteLength(text);
      if (this.bytes && this.bytes + size > this.maxFileBytes) {
        renameSync(this.file(today), join(this.dir, `${today}.1.log`));
        this.bytes = 0;
        this.prune();
      }
      appendFileSync(this.file(today), text);
      this.bytes += size;
    } catch (e) {
      // 写不了文件不影响运行；只提示一次
      this.failed = true;
      this.buffer.push({ time: this.now(), level: 'warn', message: t(`日志文件写入失败，之后只在界面显示：${(e as Error).message}`, `Failed to write log file; logs will only be shown in the app from now on: ${(e as Error).message}`) });
      this.timer ??= setTimeout(() => this.flush(), this.flushMs);
    }
  }

  private file(day: string): string {
    return join(this.dir, `${day}.log`);
  }

  /** 换到新的一天：创建目录、读取当天已写大小、清理旧文件 */
  private rollTo(day: string): void {
    mkdirSync(this.dir, { recursive: true });
    this.day = day;
    try {
      this.bytes = statSync(this.file(day)).size;
    } catch {
      this.bytes = 0;
    }
    this.prune();
  }

  /** 删掉过期的；加起来超过总上限时从最旧的删起，正在写的那个不删 */
  private prune(): void {
    const cutoff = dayOf(this.now() - this.retainDays * 86_400_000);
    // 同一天的 .1 比正在写的旧，按「日期 + 是否 .1」从新到旧排
    const files = readdirSync(this.dir)
      .flatMap((name) => {
        const m = FILE_RE.exec(name);
        return m ? [{ name, day: m[1]!, order: `${m[1]}${m[2] ? 0 : 1}` }] : [];
      })
      .sort((a, b) => (a.order < b.order ? 1 : -1));
    let total = this.maxFileBytes; // 给正在写的留足
    for (const f of files) {
      if (f.name === `${this.day}.log`) continue;
      const path = join(this.dir, f.name);
      try {
        total += statSync(path).size;
        if (f.day <= cutoff || total > this.maxTotalBytes) unlinkSync(path);
      } catch {
        // 被占用等情况下次再删
      }
    }
  }
}
