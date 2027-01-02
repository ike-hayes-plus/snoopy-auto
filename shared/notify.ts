/**
 * 手机通知（Telegram）：设置的格式和消息的写法。只在真实执行时发，见 core/notifier.ts。
 */
import { z } from 'zod';
import type { Dashboard, DashboardGroupRow, DashboardStats } from './dashboard';
import { t } from './i18n';

/** 停止投注的几种原因，各自能单独关 */
export const HALTS = ['profit', 'loss', 'kicked', 'fault'] as const;
export type Halt = (typeof HALTS)[number];
export const haltLabel = (k: Halt) => ({ profit: t('止盈', 'Take profit'), loss: t('止损', 'Stop loss'), kicked: t('账号被挤', 'Signed in elsewhere'), fault: t('程序故障', 'Fault') })[k];

/** 停了以后怎么继续：关掉观察模式、解除暂停、计分板清零重开一场、启动流程 */
export const NEXTS = ['live', 'resume', 'board', 'start'] as const;
export type Next = (typeof NEXTS)[number];
export const nextLabel = (n: Next) => ({ live: t('继续实盘', 'Go back to real bets'), resume: t('解除暂停', 'Resume'), board: t('重开一场', 'Start a new session'), start: t('启动', 'Start') })[n];

export const NotifySettingsSchema = z.object({
  /** 总开关：关掉时下面的选择都留着 */
  on: z.boolean().default(true),
  /** 机器人的 token；写盘时加密 */
  token: z.string().trim().max(200).default(''),
  chatId: z.string().trim().max(100).default(''),
  halts: z.object({ profit: z.boolean().default(true), loss: z.boolean().default(true), kicked: z.boolean().default(true), fault: z.boolean().default(true) }).prefault({}),
  /** 定时发成绩 */
  report: z.boolean().default(true),
  /** 能在 Telegram 里启动、停止流程、查成绩 */
  remote: z.boolean().default(true),
  everyMinutes: z.number().int().min(1).max(1440).default(60),
});
export type NotifySettings = z.infer<typeof NotifySettingsSchema>;

/** 能给机器人发消息的对话 */
export interface TelegramChat {
  id: string;
  name: string;
}

const num = (v: number) => v.toLocaleString('en-US', { maximumFractionDigits: 2 });
type Tally = Pick<DashboardGroupRow, 'value' | 'wins' | 'losses' | 'ties' | 'decided'>;

function line(label: string, s: Tally, decided: string): string {
  const settled = s.wins + s.losses;
  const rate = settled ? `${((100 * s.wins) / settled).toFixed(1)}%` : '—';
  return t(
    `${label}：${s.value > 0 ? '+' : ''}${num(s.value)}，胜率 ${rate}（${s.wins} 胜 ${s.losses} 负 ${s.ties} 平），${decided} ${num(s.decided)}`,
    `${label}: ${s.value > 0 ? '+' : ''}${num(s.value)}, win rate ${rate} (${s.wins} won, ${s.losses} lost, ${s.ties} even), ${decided} ${num(s.decided)}`,
  );
}

/** 能单独查的时间段；board 为计分板那段（启动或上次清零起） */
export const SCORE_RANGES = ['today', 'yesterday', '7d', 'board'] as const;
export type ScoreRange = (typeof SCORE_RANGES)[number];
export const scoreRangeLabel = (r: ScoreRange) => ({ today: t('今天', 'Today'), yesterday: t('昨天', 'Yesterday'), '7d': t('近 7 天', 'Last 7 days'), board: t('计分板', 'Scoreboard') })[r];

/** 成绩的几行：各段的合计（parts 为真的再分开列）、余额 */
export function scoreLines(spec: Dashboard, sections: { label: string; stats: DashboardStats; parts?: boolean }[], balance: unknown): string[] {
  const decided = spec.decided || t('投入', 'amount');
  const money = typeof balance === 'number' ? num(balance) : typeof balance === 'string' ? balance : '';
  return [
    ...sections.flatMap((s) => [line(s.label, s.stats, decided), ...(s.parts ? (s.stats.parts ?? []) : []).map((p) => line(`· ${p.key}`, p, decided))]),
    t(`余额：${money || '读不到'}`, `Balance: ${money || 'unavailable'}`),
  ];
}
