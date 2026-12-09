/**
 * 数据集统计（通用，不认任何业务字段）：按字段筛选、分组计数，对数值字段求合计 / 平均 / 最值，
 * 并按记录顺序累加成曲线（最终值、最高点、最大回撤）。在主进程对全部记录计算。
 */
import { z } from 'zod';

export const StatsQuerySchema = z.object({
  /** 只统计该字段等于该值的记录（值的写法同 valueKey） */
  filter: z.object({ field: z.string().max(200), value: z.string().max(2000) }).nullable().default(null),
  groupBy: z.string().max(200).default(''),
  /** 数值字段：合计、平均、累计曲线 */
  value: z.string().max(200).default(''),
});
export type StatsQuery = z.infer<typeof StatsQuerySchema>;

export interface FieldInfo {
  name: string;
  /** 所有非空值都是数字 */
  numeric: boolean;
  /** 不同取值（最多 MAX_DISTINCT 个；超过时为空，more = true） */
  values: string[];
  more: boolean;
}

export interface Aggregate {
  count: number;
  sum: number;
  avg: number | null;
  min: number | null;
  max: number | null;
}

export interface StatsGroup extends Aggregate {
  key: string;
  /** 记录条数（含数值字段为空的记录） */
  rows: number;
}

export interface DatasetStats {
  total: number;
  matched: number;
  fields: FieldInfo[];
  /** 数值字段的汇总（未选数值字段为 null） */
  value: Aggregate | null;
  /** 分组（按条数从多到少，最多 MAX_GROUPS 组） */
  groups: StatsGroup[];
  moreGroups: boolean;
  /** 数值字段按记录顺序的累计；points 已抽样到不超过 MAX_POINTS 个，统计值按全部记录计算 */
  curve: { points: { n: number; y: number }[]; final: number; peak: number; maxDrawdown: number } | null;
}

export const MAX_DISTINCT = 50;
export const MAX_GROUPS = 100;
export const MAX_POINTS = 400;

/** 值的统一写法：空为 ''，字符串原样，其他为 JSON */
export const valueKey = (v: unknown): string => (v === undefined || v === null ? '' : typeof v === 'string' ? v : JSON.stringify(v));

const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

function aggregate(values: number[]): Aggregate {
  if (!values.length) return { count: 0, sum: 0, avg: null, min: null, max: null };
  let sum = 0, min = Infinity, max = -Infinity;
  for (const v of values) {
    sum += v;
    if (v < min) min = v;
    if (v > max) max = v;
  }
  return { count: values.length, sum, avg: sum / values.length, min, max };
}

export function datasetStats(rows: Record<string, unknown>[], q: StatsQuery): DatasetStats {
  // 字段：取值与是否为数值
  const seen = new Map<string, { numeric: boolean; values: Set<string> }>();
  for (const row of rows) {
    for (const [k, v] of Object.entries(row)) {
      if (k === 'id') continue;
      let f = seen.get(k);
      if (!f) seen.set(k, (f = { numeric: true, values: new Set() }));
      if (v !== undefined && v !== null && !isNum(v)) f.numeric = false;
      if (f.values.size <= MAX_DISTINCT) f.values.add(valueKey(v));
    }
  }
  const fields = [...seen].map(([name, f]) => ({ name, numeric: f.numeric, more: f.values.size > MAX_DISTINCT, values: f.values.size > MAX_DISTINCT ? [] : [...f.values].sort() }));

  const matched = q.filter ? rows.filter((r) => valueKey(r[q.filter!.field]) === q.filter!.value) : rows;
  const nums = (list: Record<string, unknown>[]) => (q.value ? list.map((r) => r[q.value]).filter(isNum) : []);

  const byKey = new Map<string, Record<string, unknown>[]>();
  if (q.groupBy) {
    for (const r of matched) {
      const key = valueKey(r[q.groupBy]);
      const list = byKey.get(key);
      if (list) list.push(r);
      else byKey.set(key, [r]);
    }
  }
  const groups = [...byKey]
    .map(([key, list]) => ({ key, rows: list.length, ...aggregate(nums(list)) }))
    .sort((a, b) => b.rows - a.rows || a.key.localeCompare(b.key));

  let curve: DatasetStats['curve'] = null;
  if (q.value) {
    const series = nums(matched);
    let y = 0, peak = 0, maxDrawdown = 0;
    const all: number[] = [];
    for (const v of series) {
      y += v;
      if (y > peak) peak = y;
      if (peak - y > maxDrawdown) maxDrawdown = peak - y;
      all.push(y);
    }
    const step = Math.max(1, Math.ceil(all.length / MAX_POINTS));
    const points = [{ n: 0, y: 0 }];
    for (let i = step - 1; i < all.length; i += step) points.push({ n: i + 1, y: all[i]! });
    if (all.length && points[points.length - 1]!.n !== all.length) points.push({ n: all.length, y: all[all.length - 1]! });
    curve = { points, final: y, peak, maxDrawdown };
  }

  return {
    total: rows.length,
    matched: matched.length,
    fields,
    value: q.value ? aggregate(nums(matched)) : null,
    groups: groups.slice(0, MAX_GROUPS),
    moreGroups: groups.length > MAX_GROUPS,
    curve,
  };
}
