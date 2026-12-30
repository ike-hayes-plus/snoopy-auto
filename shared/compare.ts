/**
 * 对照表（通用，不认任何业务字段）：包声明用哪个数据集、哪个脚本读，这里数出每个来源（如一张桌）上每个方案（如一种策略）
 * 押中几次、没中几次，合计和最近的。两个方向都能看：一个来源上哪个方案高，一个方案在哪个来源上高。
 */
import { z } from 'zod';
import { getPath } from './data-match';

export const CompareSchema = z.object({
  /** 整张表的叫法，如“桌台对照” */
  label: z.string(),
  /** 来源、方案的叫法，如“桌台”“策略” */
  source: z.string(),
  plan: z.string(),
  note: z.string().default(''),
  /** 计算脚本：data.rows 为记录（只有 id 和 fields 里的字段），返回 CompareItem 的数组，各带上记录的 id */
  read: z.string(),
  fields: z.array(z.string()).min(1),
  /** 不到这么多次的算太少：变灰、排到最后 */
  few: z.number().int().positive().default(200),
  /** 百分比：高于、低于时标颜色；空为不标 */
  above: z.number().optional(),
  below: z.number().optional(),
  /** 现在在哪个来源上，从运行数据取：key 的几个字段用冒号连起来就是来源编号。gone 的字段等于 value 时算已经离开 */
  current: z.object({ title: z.string(), data: z.string(), key: z.array(z.string()).min(1), name: z.string(), gone: z.object({ field: z.string(), value: z.string() }).optional() }).optional(),
  /** 现在用的方案：选库变量名 */
  using: z.string().default(''),
  /** 去某个来源的按钮：计算脚本，data.input 为 GoInput，返回 GoResult */
  go: z.object({ label: z.string(), run: z.string(), /** 只有编号这样开头的来源才有按钮；空为都有 */ only: z.string().default('') }).optional(),
});
export type Compare = z.infer<typeof CompareSchema>;

export const CompareItemSchema = z.object({ source: z.string(), name: z.string(), at: z.number(), won: z.record(z.string(), z.boolean()) });
export type CompareItem = z.infer<typeof CompareItemSchema>;

export const GoInputSchema = z.object({ source: z.string().max(500), name: z.string().max(500), confirmed: z.boolean() });
export type GoInput = z.infer<typeof GoInputSchema>;
/** confirm：要先问用户的话，确认后带 confirmed 再来一次 */
export const GoResultSchema = z.object({ message: z.string().optional(), confirm: z.string().optional() });
export type GoResult = z.infer<typeof GoResultSchema>;

export interface Here {
  key: string;
  name: string;
}
/** 现在在哪个来源上，value 为 current.data 那条运行数据；没有或已经离开为 null */
export function hereOf(spec: Compare, value: unknown): Here | null {
  const c = spec.current;
  if (!c || !value || typeof value !== 'object') return null;
  if (c.gone && String(getPath(value, c.gone.field)) === c.gone.value) return null;
  const key = c.key.map((k) => getPath(value, k));
  return key.some((k) => k === undefined || k === null || k === '') ? null : { key: key.join(':'), name: String(getPath(value, c.name) ?? '') };
}

/** 最近多少次单独数 */
export const RECENT = 200;

export interface Tally {
  wins: number;
  losses: number;
}
export interface CompareCell extends Tally {
  recent: Tally;
}
export interface CompareSource {
  key: string;
  name: string;
  cells: Record<string, CompareCell>;
}
export interface CompareView {
  plans: string[];
  sources: CompareSource[];
}

export const countOf = (c: Tally) => c.wins + c.losses;
export const rateOf = (c: Tally) => (countOf(c) ? (c.wins / countOf(c)) * 100 : 0);

const tally = (list: readonly boolean[]): Tally => {
  const wins = list.filter(Boolean).length;
  return { wins, losses: list.length - wins };
};

/** 来源按次数从多到少；名称用最近一次的叫法 */
export function compareView(items: readonly CompareItem[]): CompareView {
  const sources = new Map<string, { name: string; won: Map<string, boolean[]> }>();
  const plans = new Set<string>();
  for (const x of [...items].sort((a, b) => a.at - b.at)) {
    const s = sources.get(x.source) ?? { name: '', won: new Map<string, boolean[]>() };
    sources.set(x.source, s);
    s.name = x.name || s.name;
    for (const [plan, won] of Object.entries(x.won)) {
      plans.add(plan);
      const list = s.won.get(plan);
      if (list) list.push(won);
      else s.won.set(plan, [won]);
    }
  }
  const most = (s: CompareSource) => Math.max(0, ...Object.values(s.cells).map(countOf));
  return {
    plans: [...plans].sort((a, b) => a.localeCompare(b, 'zh-CN')),
    sources: [...sources]
      .map(([key, s]) => ({ key, name: s.name, cells: Object.fromEntries([...s.won].map(([plan, list]) => [plan, { ...tally(list), recent: tally(list.slice(-RECENT)) }])) }))
      .filter((s) => most(s) > 0)
      .sort((a, b) => most(b) - most(a)),
  };
}

export interface Ranked {
  key: string;
  name: string;
  cell: CompareCell;
}
/** 胜率从高到低，次数太少的排在后面 */
export const ranked = (list: readonly Ranked[], few: number): Ranked[] =>
  [...list].sort((a, b) => Number(countOf(a.cell) < few) - Number(countOf(b.cell) < few) || rateOf(b.cell) - rateOf(a.cell));

export const plansOf = (s: CompareSource, few: number): Ranked[] => ranked(Object.entries(s.cells).map(([plan, cell]) => ({ key: plan, name: plan, cell })), few);
export const sourcesOf = (v: CompareView, plan: string, few: number): Ranked[] => ranked(v.sources.flatMap((s) => (s.cells[plan] ? [{ key: s.key, name: s.name, cell: s.cells[plan] }] : [])), few);
