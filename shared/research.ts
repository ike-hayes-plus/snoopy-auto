/**
 * 分析模式（通用，不认任何业务字段）：在单独的隐藏页面上持续收集，和流程同时进行、互不影响；收集多个来源的序列（如每台设备、每一批的结果），
 * 存进研究库，再让包里的评分脚本对每条序列算出各方案的成绩，这里汇总比较。包声明从哪些消息取、怎么读、怎么算。
 */
import { z } from 'zod';

/** 引用脚本的字段，合成包时据此加前缀（见 types 的 FieldMeta） */
const script = () => z.string().meta({ ref: 'script' }).default('');
const component = () => z.string().meta({ ref: 'component' }).default('');
const Name = z.string().regex(/^[a-z][a-z0-9_]{0,39}$/i);

const isRegex = (s: string) => {
  try {
    return !!new RegExp(s);
  } catch {
    return false;
  }
};

export const ResearchSchema = z.object({
  /** 研究库的名称（数据目录 research/名称.db）；几个包可以共用一个 */
  store: z.string().regex(/^[a-z0-9][a-z0-9-]{0,39}$/),
  /** 这个包收集的数据记在哪个厂商名下 */
  vendor: z.string().min(1),
  title: z.string().default(''),
  note: z.string().default(''),
  /** 叫法：来源（如“设备”）、序列（如“批”）、条（如“件”） */
  units: z.object({ source: z.string().default(''), series: z.string().default(''), item: z.string().default('') }).prefault({}),
  /** 只取含有这段文字的 WebSocket 消息（只读旁听，不改、不发） */
  messages: z.string().min(1),
  /**
   * 运行数据名，可选：主页面自己就收得到各来源的数据时，由包的页面脚本写到这里，不用开隐藏页面。分析模式开着时每写一次就入库一次：
   * { vendor, names: { 编号: 名称 }, list: [{ code, seq, live }] }，seq、live 同 parse 的返回。一次写不下就分几次写
   */
  feed: z.string().default(''),
  /** 每一条存哪些字段，第一个用来判断序列有没有接上 */
  fields: z.array(Name).min(1).max(20),
  /**
   * 计算脚本：data.messages 为一批消息 [{ at, text }]，data.state 为上一批返回的 state，返回 { list: [{ code, seq, live }], state }：
   * code 为来源的编号，seq 为当前序列从头到现在的全部条目（每条按 fields 的顺序给值），live 为是否是实时推送（不是补发的）
   */
  parse: script(),
  /**
   * 立即执行的脚本，在主页面（跑流程的那个）里执行：已经登录进去时返回 { url }，为收集页面的地址，在隐藏页面里直接打开（对应主页面上包的入口框架那一层）；
   * 还没进去返回 { url: '' }；进去过但已失效（会话过期、被别处顶掉）返回 { url: '', dead: true, reason }。
   * 用户正在里面操作、不能替他重新进时另带 busy: true
   */
  link: script(),
  /** 立即执行的脚本，在隐藏页面里执行：能收集时返回 { ok: true }，否则 { ok: false, reason } */
  ready: script(),
  /** 立即执行的脚本，在隐藏页面里执行：把页面走一遍，让它依次订阅各个来源；返回 { names: { 编号: 名称 } } */
  sweep: script(),
  /**
   * 可选：给已经收集到的条目补细节，消息里没有的（如另一个面板上才看得到的）。read 为立即执行的脚本，边看边攒，几秒后返回 { on, list, problem }：
   * on 为面板开着，list 为看到的 [{ code, road, index, values }]（同 records，road 要从头到这一条、没有未知的），problem 为开着却读不出来的原因。
   * 主页面开着面板就读主页面的；没开才另开一个隐藏页面，真实点击组件 open 打开（面板开着时它所在的页面可能就不再推送消息，不和收集的共用）。只补已有条目里空着的字段，不新增条目。
   * when 为开关：这个变量是这个值时才补，成绩里会多一个开关，随时生效
   */
  details: z.object({ read: script(), open: component(), when: z.object({ name: z.string(), value: z.string() }).optional() }).optional(),
  /** 会话这么久就会过期：没有流程在跑时提前重新进，少断一会儿；0 为等过期了再进 */
  renewMs: z.number().int().min(0).default(0),
  /** 走完一遍后隔多久再走 */
  intervalMs: z.number().int().min(1000).default(90_000),
  /** 这么久没有新消息就当作断线，重新进页面 */
  silentMs: z.number().int().min(5000).default(90_000),
  /**
   * 计算脚本：data.series 为一批序列 [{ id, name, vendor, kind, closed, items }]（kind 为来源的类型，closed 为已经结束、不会再变长），返回 [{ id, scores: [[方案, 参与, 赢, 输, 投入, 输赢, 预期输赢]] }]；
   * 不适用的序列 scores 为空；只知道输赢次数、算不出金额的，投入、输赢、预期都写 0。
   * 要能按近几小时、几天看，还要返回 slots: [[段的开始, 方案, 参与, …同上]]：每条序列另带 at（各条的时间），
   * 时间不早于 data.slotsFrom 的条目按 Math.floor(时间 / data.slotMs) * data.slotMs 分段合计
   */
  score: script(),
  /** 评分脚本能用的变量名，以 * 结尾的按开头匹配；它们的值变了就全部重算 */
  scoreVars: z.array(z.string()).default([]),
  /**
   * 来源的类型，按名称判断：从上往下第一个对得上的算数（match 为正则，不分大小写；留空的什么都对得上，放最后）。
   * 看板默认比全部类型，也可以只比 base 的：它们的规则相同
   */
  kinds: z.array(z.object({ name: z.string().min(1), match: z.string().default('').refine(isRegex, '不是正确的正则'), base: z.boolean().default(false) })).default([]),
  /** base 那些合起来叫什么，如“标准型号” */
  kindsLabel: z.string().default(''),
  /**
   * 自己的记录也进库：dataset 为数据集名；read 为计算脚本，data.rows 为一批记录的内容，返回 [{ id, vendor, code, name, at, group, road, index, values, act }]：
   * road 为这条序列从头到这一条的走势（第一个字段的值，不知道的为 null），index 为其中第几条；拿不准位置时 index 为 null，只算自己的记录。
   * values 按 fields 的顺序给这一条的细节；act 为 { mode, plan, amount, value（还没结算为 null）, expected }，没参与为 null
   */
  records: z.object({ dataset: z.string().min(1), read: script() }).optional(),
});
export type Research = z.infer<typeof ResearchSchema>;

/** 这个名称属于哪个类型；没有对得上的、还不知道名称的为空 */
export const kindOf = (kinds: Research['kinds'], name: string): string => (name && kinds.find((k) => new RegExp(k.match, 'i').test(name))?.name) || '';

/** 查询类型时的“全部” */
export const ALL_KINDS = '*';

export interface ResearchState {
  on: boolean;
  /** entering：正在进入收集的页面；collecting：正在收集；waiting：还不能收集，等流程进到页面，或等一会儿再试 */
  phase: 'off' | 'entering' | 'collecting' | 'waiting';
  message: string;
  /** 正在收集哪个厂商的；下面是研究库里这个厂商的总数 */
  vendor: string;
  sources: number;
  series: number;
  items: number;
}
export const RESEARCH_OFF: ResearchState = { on: false, phase: 'off', message: '', vendor: '', sources: 0, series: 0, items: 0 };

export const ResearchQuerySchema = z.object({
  /** 只看这个时间（毫秒）及以后的；null 为全部。近几天的按每一条的时间算，更早的按序列开始的时间算 */
  since: z.number().nullable().default(null),
  vendor: z.string().max(200).default(''),
  source: z.string().max(200).default(''),
  /** 类型名；空为规则相同（base）的那些，ALL_KINDS 为全部 */
  kind: z.string().max(200).default(''),
  /** 划分过训练 / 验证的：只看哪一段；没划分过时都是全部 */
  part: z.enum(['all', 'train', 'test']).default('all'),
  /** 另外按这些起点各算一份成绩，并排比较 */
  periods: z.array(z.number().nullable()).max(12).default([]),
});
export type ResearchQuery = z.infer<typeof ResearchQuerySchema>;

const Cell = z.union([z.string(), z.number(), z.null()]);
export const ResearchRecordSchema = z.object({
  id: z.string().min(1),
  vendor: z.string().min(1),
  code: z.string().min(1),
  name: z.string().default(''),
  at: z.number(),
  /** 记录方自己认的序列编号：走势不完整（有 null）的只按它归在一起，不和别处看到的合并 */
  group: z.string().default(''),
  road: z.array(Cell).default([]),
  index: z.number().int().min(1).nullable(),
  values: z.array(Cell).default([]),
  act: z.object({ mode: z.string(), plan: z.string(), amount: z.number(), value: z.number().nullable(), expected: z.number() }).nullable(),
}).refine((r) => r.index === null || r.road.length === r.index, 'road 的长度要等于 index');
export type ResearchRecord = z.infer<typeof ResearchRecordSchema>;

export interface ResearchRow {
  name: string;
  acted: number;
  wins: number;
  losses: number;
  amount: number;
  value: number;
  /** 以下都是每投入 100 的输赢，没有金额的为 null；margin 为 95% 误差，按序列算 */
  per100: number | null;
  margin: number | null;
  expected: number | null;
  firstHalf: number | null;
  secondHalf: number | null;
}

/** 一个方案在一个时段里的输赢次数 */
export type ResearchPeriodRow = Pick<ResearchRow, 'name' | 'wins' | 'losses'>;

/** 胜率（平的不算）；没分出过输赢的为 null */
const winShare = (r: Pick<ResearchRow, 'wins' | 'losses'>) => (r.wins + r.losses ? r.wins / (r.wins + r.losses) : null);

/** 从大到小，没有值的在最后 */
const descending = (a: number | null, b: number | null) => (a === null || b === null ? Number(a === null) - Number(b === null) : b - a);

/** 默认的先后：每 100 的输赢减去误差，从高到低，数据少、碰巧赢得多的排不到前面；算不出误差的在后，只有胜率的最后 */
export const byCautious = (a: ResearchRow, b: ResearchRow): number => {
  const floor = (r: ResearchRow) => (r.per100 === null || r.margin === null ? null : r.per100 - r.margin);
  return descending(floor(a), floor(b)) || descending(a.per100, b.per100) || descending(winShare(a), winShare(b));
};

/** 能按哪些列排 */
export const RESEARCH_SORTS = {
  acted: (r) => r.acted,
  winRate: winShare,
  per100: (r) => r.per100,
  margin: (r) => r.margin,
  expected: (r) => r.expected,
  firstHalf: (r) => r.firstHalf,
  secondHalf: (r) => r.secondHalf,
  needed: (r) => stillNeeded(r),
} satisfies Record<string, (r: ResearchRow) => number | null>;
export interface ResearchSort {
  by: keyof typeof RESEARCH_SORTS;
  /** 从小到大 */
  up: boolean;
}

/** 按某一列排，没有值的总在最后；一样的保持默认的先后 */
export function sortRows(rows: readonly ResearchRow[], { by, up }: ResearchSort): ResearchRow[] {
  const of = RESEARCH_SORTS[by];
  return [...rows].sort((a, b) => (up && of(a) !== null && of(b) !== null ? -1 : 1) * descending(of(a), of(b)));
}

/**
 * 还差参与多少次才能下结论：几十个方案一起比时，把“理论上的输赢”和“不输不赢”分清楚要的次数（z 取 3，八成把握）减去已有的。
 * 误差按现在的估，数据少时只是大概；没有误差或理论值的为 null，够了为 0
 */
export function stillNeeded(r: Pick<ResearchRow, 'acted' | 'margin' | 'expected'>): number | null {
  if (r.margin === null || !r.expected) return null;
  const need = r.acted * ((r.margin / 1.96) * (3 + 0.84) / r.expected) ** 2;
  return Math.max(0, Math.ceil(need - r.acted));
}

/** 自己参与的：同样的算法，按方式（如意向、实盘）和方案分 */
export interface ResearchAct extends ResearchRow {
  mode: string;
}

export interface ResearchReport {
  sources: number;
  series: number;
  items: number;
  /** 还没算完的序列数 */
  pending: number;
  from: number | null;
  to: number | null;
  rows: ResearchRow[];
  acts: ResearchAct[];
  vendors: string[];
  sourceNames: string[];
  /** 库里有的类型，按声明的顺序 */
  kinds: string[];
  /** 训练 / 验证的分界（这时及以后开始的序列为验证）和两段各有多少条；没划分过为 null */
  split: { at: number; train: number; test: number } | null;
  /** 看验证段时，同样的方案在训练段的成绩；其他时候为空 */
  trained: ResearchRow[];
}
/** 换了评分代码或参数前，上一版的结论 */
export interface SavedReport {
  id: number;
  at: number;
  params: string;
  report: ResearchReport;
}
/** 研究库里一个厂商的全部数据，和查询条件无关 */
export interface ResearchStock {
  vendor: string;
  sources: number;
  series: number;
  items: number;
  /** 各类型有多少个来源，多的在前 */
  kinds: { name: string; sources: number }[];
}
export interface ResearchView {
  report: ResearchReport;
  stock: ResearchStock[];
  /** 按查询里的 periods 依次 */
  periods: ResearchPeriodRow[][];
  params: string;
  saved: SavedReport[];
}
