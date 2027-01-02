/**
 * 手机通知：什么时候发、发什么。停止投注时发一条；运行期间每隔一段时间发一次成绩。
 * 只在真实执行时发：流程没在运行（包括用户点了停止）、或开着观察模式时，都不发。
 */
import { bold, haltLabel, type Halt, type Next, type NotifySettings } from '../shared/notify';
import { t } from '../shared/i18n';

const TICK_MS = 15_000;
const RETRY_MS = [5_000, 30_000, 120_000];
/** 脚本报过的原因，流程随后因它暂停时不再当成故障报一次 */
const SAME_MS = 10 * 60_000;

export interface NotifierDeps {
  settings(): NotifySettings | null;
  /** 流程在真实执行 */
  live(): boolean;
  account(): string;
  /** 成绩的几行；minutes 为另算最近多少分钟的，空为不算。没有可报的返回 null */
  score(minutes?: number): string[] | null;
  /** next 为消息下面的按钮 */
  send(s: NotifySettings, text: string, next?: Next): Promise<void>;
  /** 停止投注的消息里另加的话：没有按钮时怎么继续 */
  hint?(why: string): string | null;
  log(level: 'info' | 'warn', message: string): void;
  retryable(e: unknown): boolean;
  wait?(ms: number): Promise<void>;
  now?(): number;
}

/** 14:05（UTC+4） */
function clock(ms: number): string {
  const d = new Date(ms);
  const east = -d.getTimezoneOffset();
  const [h, m] = [Math.floor(Math.abs(east) / 60), Math.abs(east) % 60];
  const zone = `UTC${east < 0 ? '-' : '+'}${h}${m ? `:${String(m).padStart(2, '0')}` : ''}`;
  return t(`${d.toTimeString().slice(0, 5)}（${zone}）`, `${d.toTimeString().slice(0, 5)} (${zone})`);
}

export class Notifier {
  private timer: ReturnType<typeof setInterval> | null = null;
  private wasLive = false;
  /** 上次发成绩、或开始计时的时间 */
  private reportedAt = 0;
  private last: { why: string; at: number } | null = null;

  constructor(private readonly deps: NotifierDeps) {}

  start(): void {
    this.timer ??= setInterval(() => this.tick(), TICK_MS);
    this.timer.unref?.();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  /** 停止投注了：kind 为哪一种，why 为原因，next 为怎么继续 */
  halted(kind: Halt, why: string, next?: Next): void {
    if (!this.deps.live()) return;
    const now = this.now();
    if (kind === 'fault' && this.last && now - this.last.at < SAME_MS && why.includes(this.last.why)) return;
    this.last = { why, at: now };
    if (!this.deps.settings()?.halts[kind]) return;
    void this.post(t(`停止投注：${haltLabel(kind)}`, `Betting stopped: ${haltLabel(kind)}`), [why, ...this.score(), '', this.deps.hint?.(why) ?? ''], next);
  }

  tick(): void {
    const live = this.deps.live();
    const s = this.deps.settings();
    const now = this.now();
    const every = (s?.everyMinutes ?? 0) * 60_000;
    // 停了很久再开始的，从开始时重新计时；只是停一下的接着算
    if (live && !this.wasLive && now - this.reportedAt >= every) this.reportedAt = now;
    this.wasLive = live;
    if (!live || !s || now - this.reportedAt < every) return;
    this.reportedAt = now;
    if (!s.report) return;
    const lines = this.score(s.everyMinutes);
    if (lines.length) void this.post(t('定时成绩', 'Scheduled results'), lines);
  }

  /** 马上发一条；没开总开关也发，发不出去抛错 */
  async test(s: NotifySettings): Promise<void> {
    await this.deps.send(s, this.message(t('测试消息', 'Test message'), [t('收到这条就说明设置好了', 'If you see this, notifications are set up'), ...this.score()]));
  }

  private now(): number {
    return this.deps.now?.() ?? Date.now();
  }

  /** 成绩的几行；算不出来也不能耽误通知 */
  score(minutes?: number): string[] {
    try {
      return this.deps.score(minutes) ?? [];
    } catch (e) {
      this.deps.log('warn', t(`通知里的成绩没算出来：${(e as Error).message}`, `Couldn't compute results for the notification: ${(e as Error).message}`));
      return [];
    }
  }

  /** 一条消息：标题、账号、时间，再是内容。空字符串为空行，连着几个只算一个 */
  message(title: string, lines: string[]): string {
    const account = this.deps.account() || t('没有设账号', 'none');
    return [bold(title), t(`账号：${account}`, `Account: ${account}`), t(`时间：${clock(this.now())}`, `Time: ${clock(this.now())}`), ...lines].join('\n').replace(/\n{3,}/g, '\n\n').trim().slice(0, 4000);
  }

  private async post(title: string, lines: string[], next?: Next): Promise<void> {
    const s = this.deps.settings();
    if (!s?.on || !s.token || !s.chatId) return;
    const text = this.message(title, lines);
    for (let i = 0; ; i++) {
      try {
        await this.deps.send(s, text, next);
        return this.deps.log('info', t(`已发 Telegram 通知：${title}`, `Telegram notification sent: ${title}`));
      } catch (e) {
        const wait = RETRY_MS[i];
        if (wait === undefined || !this.deps.retryable(e)) return this.deps.log('warn', t(`Telegram 通知「${title}」没发出去：${(e as Error).message}`, `Telegram notification "${title}" not sent: ${(e as Error).message}`));
        await (this.deps.wait?.(wait) ?? new Promise((r) => setTimeout(r, wait)));
      }
    }
  }
}
