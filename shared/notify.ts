/**
 * 手机通知（Telegram）：设置的格式和消息的写法。只在真实执行时发，见 core/telegram/。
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

/** 能给机器人发消息的对话 */
const TelegramChatSchema = z.object({ id: z.string(), name: z.string() });
export type TelegramChat = z.infer<typeof TelegramChatSchema>;

export const NotifySettingsSchema = z.object({
  /** 总开关：关掉时下面的选择都留着 */
  on: z.boolean().default(true),
  /** 机器人的 token；写盘时加密 */
  token: z.string().trim().max(200).default(''),
  /** 发给哪个对话：本人或群 */
  chatId: z.string().trim().max(100).default(''),
  /** 「自动获取」查到过的对话，新的在前：Telegram 那边取过一次就没了，存下来才能随时换 */
  chats: z.array(TelegramChatSchema).max(20).default([]),
  /** 发到群里时，只让哪些人操作（Telegram ID，逗号或空格隔开）；空为群里谁都能 */
  operators: z.string().trim().max(500).default(''),
  halts: z.object({ profit: z.boolean().default(true), loss: z.boolean().default(true), kicked: z.boolean().default(true), fault: z.boolean().default(true) }).prefault({}),
  /** 定时发成绩 */
  report: z.boolean().default(true),
  /** 能在 Telegram 里启动、停止流程、查成绩 */
  remote: z.boolean().default(true),
  everyMinutes: z.number().int().min(1).max(1440).default(60),
});
export type NotifySettings = z.infer<typeof NotifySettingsSchema>;

/** 群的 ID 是负数 */
export const isGroup = (chatId: string) => chatId.startsWith('-');

/** 这个人能不能操作；不是群时不看 operators */
export function mayOperate(s: NotifySettings, person: string): boolean {
  const only = s.operators.split(/[\s,，、;；]+/).filter(Boolean);
  return !isGroup(s.chatId) || !only.length || only.includes(person);
}

const num = (v: number) => v.toLocaleString('en-US', { maximumFractionDigits: 2 });
type Tally = Pick<DashboardGroupRow, 'value' | 'wins' | 'losses' | 'ties' | 'decided'>;

/** 消息里加粗的字、放进引用框的行：发出去时才变成样式，见 Telegram.send */
export const bold = (text: string) => `**${text}**`;
export const QUOTE = '> ';

/** 一行的成绩：手机上一行放不下几个字，分三行 */
function tally(name: string, s: Tally, decided: string): string[] {
  const settled = s.wins + s.losses;
  const rate = settled ? `${((100 * s.wins) / settled).toFixed(1)}%` : '—';
  const net = bold(`${s.value > 0 ? '+' : ''}${num(s.value)}`);
  return [
    `${name ? `${name} ` : ''}${net} · ${t(`胜率 ${rate}`, `win rate ${rate}`)}`,
    t(`${s.wins} 胜 ${s.losses} 负 ${s.ties} 平`, `${s.wins} W, ${s.losses} L, ${s.ties} even`),
    `${decided} ${num(s.decided)}`,
  ];
}

/** 能单独查的时间段；board 为计分板那段（启动或上次清零起） */
export const SCORE_RANGES = ['today', 'yesterday', '7d', 'board'] as const;
export type ScoreRange = (typeof SCORE_RANGES)[number];
export const scoreRangeLabel = (r: ScoreRange) => ({ today: t('今天', 'Today'), yesterday: t('昨天', 'Yesterday'), '7d': t('近 7 天', 'Last 7 days'), board: t('计分板', 'Scoreboard') })[r];

/** 成绩的几行：先是余额（不给就不列），再每段时间一组，组里是综合和看板再分的几行（parts） */
export function scoreLines(spec: Dashboard, sections: { label: string; stats: DashboardStats }[], balance?: { value: unknown }): string[] {
  const decided = spec.decided || t('投入', 'amount');
  const money = typeof balance?.value === 'number' ? num(balance.value) : typeof balance?.value === 'string' ? balance.value : '';
  return [
    ...(balance ? [`${t('余额：', 'Balance: ')}${bold(money || t('读不到', 'unavailable'))}`] : []),
    ...sections.flatMap(({ label, stats: { parts = [], ...all } }) => {
      const rows = [tally(parts.length ? t('综合', 'All') : '', all, decided), ...parts.map((p) => tally(p.key, p, decided))];
      return ['', bold(label), ...rows.flatMap((lines, i) => (i ? ['', ...lines] : lines)).map((l) => QUOTE + l)];
    }),
  ];
}
