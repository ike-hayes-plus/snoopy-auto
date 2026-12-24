/**
 * 执行日志出口：合并后批量推送界面，并按天写入日志文件。
 *
 * - 批量推送：高频日志（如脚本逐条记录 WebSocket 消息）不再一条一次 IPC + 整列表重渲染。
 * - debug 级别只写文件，不推送。
 * - 日志文件：logs/YYYY-MM-DD.log（本地日期），无人值守运行后可查；界面只保留最近 1000 条。
 * - 磁盘保护：单日文件超过上限后当天不再写入（写一行说明）；只保留最近若干天。
 * - 同步写文件：每批一次、量小；进程崩溃或退出时已写入的日志不会丢。
 */
import { appendFileSync, mkdirSync, readdirSync, statSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import type { LogEntry } from '../shared/ipc';
import { t } from '../shared/i18n';

export const LOG_FLUSH_MS = 100;
export const LOG_RETAIN_DAYS = 14;
export const LOG_MAX_FILE_BYTES = 100 * 1024 * 1024;
const FILE_RE = /^(\d{4}-\d{2}-\d{2})\.log$/;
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
  now?: () => number;
}

export class LogSink {
  private buffer: LogEntry[] = [];
  private timer: ReturnType<typeof setTimeout> | null = null;
  /** 当前写入的日期与已写字节数；超限后为 'full' */
  private day = '';
  private bytes = 0;
  private full = false;
  private failed = false;
  private readonly flushMs: number;
  private readonly retainDays: number;
  private readonly maxFileBytes: number;
  private readonly now: () => number;

  constructor(
    readonly dir: string,
    private readonly push: (entries: LogEntry[]) => void,
    opts: LogSinkOptions = {},
  ) {
    this.flushMs = opts.flushMs ?? LOG_FLUSH_MS;
    this.retainDays = opts.retainDays ?? LOG_RETAIN_DAYS;
    this.maxFileBytes = opts.maxFileBytes ?? LOG_MAX_FILE_BYTES;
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
    if (shown.length) this.push(shown);
  }

  private writeFile(batch: LogEntry[]): void {
    if (this.failed) return;
    try {
      const today = dayOf(this.now());
      if (today !== this.day) this.rollTo(today);
      if (this.full) return;
      let text = batch.map(formatLine).join('');
      const size = Buffer.byteLength(text);
      if (this.bytes + size > this.maxFileBytes) {
        this.full = true;
        text = formatLine({
          time: this.now(),
          level: 'warn',
          message: t(`今日日志已超过 ${Math.round(this.maxFileBytes / 1024 / 1024)}MB，当天后续日志不再写入文件（界面仍显示）`, `Today's log exceeds ${Math.round(this.maxFileBytes / 1024 / 1024)} MB; further logs today won't be written to file (still shown in the app)`),
        });
      }
      appendFileSync(this.file(today), text);
      this.bytes += Buffer.byteLength(text);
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

  /** 换到新的一天：创建目录、读取当天已写大小、清理过期文件 */
  private rollTo(day: string): void {
    mkdirSync(this.dir, { recursive: true });
    this.day = day;
    this.full = false;
    try {
      this.bytes = statSync(this.file(day)).size;
    } catch {
      this.bytes = 0;
    }
    this.full = this.bytes >= this.maxFileBytes;
    const cutoff = dayOf(this.now() - this.retainDays * 86_400_000);
    for (const f of readdirSync(this.dir)) {
      const d = FILE_RE.exec(f)?.[1];
      if (d && d <= cutoff) {
        try {
          unlinkSync(join(this.dir, f));
        } catch {
          // 被占用等情况下次再删
        }
      }
    }
  }
}
