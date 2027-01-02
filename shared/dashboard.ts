/**
 * 看板（通用，不认任何业务字段）：包声明用哪个数据集、哪些字段，这里对全部记录算出
 * 参与与没参与的条数、赢输、累计曲线、实际与预期之差、分组对比和最近明细。在主进程计算。
 */
import { z } from 'zod';
import { CompareSchema } from './compare';
import { getPath } from './data-match';
import { valueKey } from './dataset-stats';
import { t } from './i18n';
import { trendOf, type Trend } from './trend';

export const DashboardSchema = z.object({
  title: z.string().default(''),
  /** 标题下的说明 */
  note: z.string().default(''),
  dataset: z.string(),
  /** 点计分板的「清零」时运行的计算脚本（包里跟着从头数的东西在这里处理）；空为没有 */
  onReset: z.string().default(''),
  /** 一条记录的叫法，如“单”“次” */
  unit: z.string().default(''),
  /** 参与（投入大于 0）的叫法，如“下单” */
  acted: z.string().default(''),
  /** 毫秒时间字段：按时间范围筛选、按天分组、排先后；空为按记录顺序 */
  time: z.string().default(''),
  /** 输赢（正为赢、负为输、0 为平；为空的是还没结算）、投入、预期输赢、方差。后两个可以不填 */
  value: z.string(),
  amount: z.string(),
  /** 分出输赢的投入合计的叫法，如“流水”；空为用默认的叫法 */
  decided: z.string().default(''),
  expected: z.string().default(''),
  variance: z.string().default(''),
  /** 输赢以外的所得（如返利）：单独列出，也列出合计 */
  bonus: z.object({ field: z.string(), label: z.string() }).optional(),
  /** 没参与的理由 */
  reason: z.string().default(''),
  /** 必须分开看的字段（如模拟与实盘）；第一个值为默认。字段为空的记录算“没有决定” */
  split: z.object({ field: z.string(), values: z.array(z.string()).min(1) }),
  /** 记着账号的字段（内容为 auto.account）：默认只统计当前账号的；空为不分账号 */
  account: z.string().default(''),
  filters: z.array(z.object({ field: z.string(), label: z.string() })).default([]),
  /** 同一个东西前后叫法可能不同的字段（如名称随界面语言变）：by 这些字段都相同的算同一个，统一用最近一次的叫法 */
  latestNames: z.array(z.object({ field: z.string(), by: z.array(z.string()).min(1) })).default([]),
  /**
   * 分组对比；list 为数组字段时，统计其中的每一项（输赢与投入取每一项里的同名字段）。field 可以是点分路径，names 把值换成显示的叫法。
   * where：只统计这些字段都等于所给值的记录。
   * ratio：不按 field，按两边相差的倍数分段。of、per 是对象字段，sides 是两边的子字段；每边算 of ÷ per，大的除以小的，按 bins 分段；算不出的归为空
   */
  groups: z
    .array(
      z.object({
        label: z.string(),
        field: z.string().default(''),
        list: z.string().default(''),
        names: z.record(z.string(), z.string()).default({}),
        where: z.array(z.object({ field: z.string(), value: z.string() })).default([]),
        ratio: z.object({ of: z.string(), per: z.string(), sides: z.tuple([z.string(), z.string()]), bins: z.array(z.number()).min(1) }).optional(),
      }),
    )
    .default([]),
  /**
   * 计分板和历史弹窗里，每种（split 的值）的合计、每天的合计下面再分几行：用 group 这个分组（填它的 label），按 names 的先后排；只有 names 里第一类的记录时不分。
   * 计分板只展开一种：current 指的运行数据写着的那个 split 值（如正在跑的模式），没有就是第一个；历史弹窗每种都展开
   */
  parts: z.object({ group: z.string(), current: z.object({ data: z.string(), field: z.string() }).optional() }).optional(),
  /** 手机通知里的成绩：split 为真实执行的那个值，balance 为余额在哪份运行数据的哪个字段，settings 为能在手机上改的变量，按组列（数字要大于 0；score：改之前先给看成绩，如各种上限），presets 为数字变量直接点的几个数 */
  report: z.object({ split: z.string(), settings: z.array(z.object({ label: z.string(), names: z.array(z.string()), score: z.boolean().default(false) })).default([]), presets: z.record(z.string(), z.array(z.number().positive()).max(20)).default({}), balance: z.object({ data: z.string(), field: z.string() }).optional() }).optional(),
  /** 明细的列；field 可以是点分路径。items 不为空时取这些子字段连起来：字段是数组时取每一项的，是对象时如「88 / 42」（format 为 number 时取整、加千分位）。missing 为取不到值时显示的文字 */
  columns: z.array(z.object({ label: z.string(), field: z.string(), items: z.array(z.string()).default([]), format: z.enum(['text', 'time', 'number', 'signed']).default('text'), missing: z.string().default('') })).default([]),
  /** 对照表：每个来源上每个方案押中多少，见 shared/compare.ts */
  compare: CompareSchema.optional(),
});
export type Dashboard = z.infer<typeof DashboardSchema>;

/** 声明了 report 的看板，和它所在的包 */
export function reportOf(packs: readonly { pack: { id: string; panel?: { dashboard?: Dashboard } | undefined } }[]) {
  for (const { pack } of packs) {
    const spec = pack.panel?.dashboard;
    if (spec?.report) return { packId: pack.id, spec, report: spec.report };
  }
  return null;
}

export const DashboardQuerySchema = z.object({
  split: z.string().max(200),
  /** 只看这个时间（毫秒）及以后的；null 为全部 */
  since: z.number().nullable().default(null),
  /** 只看这个时间以前的（不含）；null 为到现在 */
  until: z.number().nullable().default(null),
  /** 只看这个账号的（没记账号的记录照算）；空为全部账号 */
  account: z.string().max(2000).default(''),
  filters: z.record(z.string().max(200), z.string().max(2000)).default({}),
  /** 明细列哪些：参与了的、没参与的（含没做决定的）、全部 */
  show: z.enum(['acted', 'skipped', 'all']).default('acted'),
});
export type DashboardQuery = z.input<typeof DashboardQuerySchema>;

export interface DashboardGroupRow {
  key: string;
  acted: number;
  wins: number;
  losses: number;
  ties: number;
  amount: number;
  /** 其中分出输赢的 */
  decided: number;
  value: number;
  expected: number | null;
  /** 没声明、或统计的是数组里的每一项时为 null */
  bonus: number | null;
  /** 胜率近来是涨是跌 */
  trend: Trend;
  /** 按 spec.parts 再分的几行；只有按天的有 */
  parts?: DashboardGroupRow[];
}

export interface DashboardStats {
  /** 时间与筛选范围内的全部记录，不分 split */
  total: number;
  /** 其中 split 字段为空的 */
  undecided: number;
  /** 以下都只算所选的 split */
  acted: number;
  skipped: number;
  unsettled: number;
  wins: number;
  losses: number;
  ties: number;
  /** 已结算的合计 */
  amount: number;
  /** 其中分出输赢的（平的不算） */
  decided: number;
  value: number;
  expected: number | null;
  bonus: number | null;
  trend: Trend;
  /** 实际比预期差几个标准差 */
  z: number | null;
  maxDrawdown: number;
  longestWin: number;
  longestLoss: number;
  /** 已结算的累计；抽样到不超过 MAX_CURVE 个点 */
  curve: { n: number; y: number; ref?: number; at?: number }[];
  /** 停了半小时以上的地方：第 n 条之前停了 ms；按全部记录找，不受抽样影响 */
  pauses: { n: number; ms: number }[];
  reasons: { key: string; count: number }[];
  /** 按天（新的在前） */
  days: DashboardGroupRow[];
  groups: DashboardGroupRow[][];
  /** 合计按 spec.parts 再分的几行 */
  parts?: DashboardGroupRow[];
  /** 最近的记录（新的在前，哪些见查询的 show），只含声明的列 */
  recent: unknown[][];
  /** 各筛选字段在时间范围内的取值 */
  options: Record<string, string[]>;
  /** 时间范围内有记录的账号 */
  accounts: string[];
}

const MAX_CURVE = 400;
const PAUSE = 30 * 60_000;
const MAX_ROWS = 50;
const MAX_RECENT = 200;

type Row = Record<string, unknown>;
const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const dayOf = (ms: number) => {
  const d = new Date(ms);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

function columnValue(r: Row, { field, items, format }: Dashboard['columns'][number]): unknown {
  const v = getPath(r, field) ?? null;
  if (!items.length || v === null) return v;
  if (Array.isArray(v)) return (v as Row[]).map((x) => items.map((k) => valueKey(x[k])).join(' ')).join('、');
  const part = (x: unknown) => (isNum(x) && format === 'number' ? Math.round(x).toLocaleString('en-US') : valueKey(x) || '—');
  return items.some((k) => (getPath(v, k) ?? null) !== null) ? items.map((k) => part(getPath(v, k))).join(' / ') : null;
}

type Ratio = NonNullable<Dashboard['groups'][number]['ratio']>;

/** 各段的名称，从小到大 */
const binNames = (bins: number[]) => [t(`不到 ${bins[0]}`, `Below ${bins[0]}`), ...bins.map((b, i) => (i === bins.length - 1 ? t(`${b} 以上`, `${b} and up`) : `${b}～${bins[i + 1]}`))];

function ratioBin(r: Row, { of, per, sides, bins }: Ratio): string {
  const [a, b] = sides.map((k) => {
    const [x, n] = [getPath(r, `${of}.${k}`), getPath(r, `${per}.${k}`)];
    return isNum(x) && isNum(n) && x > 0 && n > 0 ? x / n : null;
  });
  if (!a || !b) return '';
  const ratio = Math.max(a, b) / Math.min(a, b);
  return binNames(bins)[bins.filter((x) => ratio >= x).length]!;
}

/** 按 latestNames 统一叫法；编号不全或没有名称的保持原样 */
function withLatestNames(rows: Row[], { latestNames, time }: Dashboard): Row[] {
  return latestNames.reduce((list, { field, by }) => {
    const idOf = (r: Row) => (by.every((k) => valueKey(r[k])) ? JSON.stringify(by.map((k) => valueKey(r[k]))) : '');
    const latest = new Map<string, { at: number; name: unknown }>();
    list.forEach((r, i) => {
      const at = time ? Number(r[time]) || 0 : i;
      const id = idOf(r);
      if (id && valueKey(r[field]) && at >= (latest.get(id)?.at ?? -Infinity)) latest.set(id, { at, name: r[field] });
    });
    return list.map((r) => {
      const name = latest.get(idOf(r))?.name;
      return name === undefined || name === r[field] ? r : { ...r, [field]: name };
    });
  }, rows);
}

export function dashboardStats(records: Row[], spec: Dashboard, q: DashboardQuery): DashboardStats {
  const rows = withLatestNames(records, spec);
  const num = (r: Row, field: string) => (isNum(r[field]) ? (r[field] as number) : 0);
  const sum = (list: Row[], field: string) => list.reduce((a, r) => a + num(r, field), 0);
  const settledOf = (list: Row[]) => list.filter((r) => num(r, spec.amount) > 0 && isNum(r[spec.value]));

  const since = q.since ?? null;
  const until = q.until ?? null;
  const inRange = spec.time ? rows.filter((r) => (since === null || num(r, spec.time) >= since) && (until === null || num(r, spec.time) < until)) : rows;
  const accountOf = (r: Row) => (spec.account ? valueKey(r[spec.account]) : '');
  const ranged = q.account ? inRange.filter((r) => ['', q.account].includes(accountOf(r))) : inRange;
  const options = Object.fromEntries(spec.filters.map((f) => [f.field, [...new Set(ranged.map((r) => valueKey(r[f.field])))].filter(Boolean).sort()]));
  const scope = ranged.filter((r) => spec.filters.every((f) => !q.filters?.[f.field] || valueKey(r[f.field]) === q.filters[f.field]));
  const mine = scope.filter((r) => valueKey(r[spec.split.field]) === q.split);
  if (spec.time) mine.sort((a, b) => num(a, spec.time) - num(b, spec.time));
  const acted = mine.filter((r) => num(r, spec.amount) > 0);
  const settled = settledOf(acted);

  const tally = (key: string, list: Row[], whole: boolean): DashboardGroupRow => {
    const done = settledOf(list);
    return {
      key,
      acted: list.length,
      wins: done.filter((r) => num(r, spec.value) > 0).length,
      losses: done.filter((r) => num(r, spec.value) < 0).length,
      ties: done.filter((r) => num(r, spec.value) === 0).length,
      amount: sum(done, spec.amount),
      decided: sum(done.filter((r) => num(r, spec.value) !== 0), spec.amount),
      value: sum(done, spec.value),
      expected: whole && spec.expected ? sum(done, spec.expected) : null,
      bonus: whole && spec.bonus ? sum(done, spec.bonus.field) : null,
      trend: trendOf(done.map((r) => num(r, spec.value))),
    };
  };
  const groupBy = (list: Row[], keyOf: (r: Row) => string, whole: boolean) => {
    const by = new Map<string, Row[]>();
    for (const r of list) {
      const key = keyOf(r);
      const same = by.get(key);
      if (same) same.push(r);
      else by.set(key, [r]);
    }
    return [...by].map(([key, l]) => tally(key, l, whole));
  };
  const groupOf = (g: Dashboard['groups'][number], list: Row[]) => {
    const kept = list.filter((r) => g.where.every((w) => valueKey(getPath(r, w.field)) === w.value));
    const items = g.list ? kept.flatMap((r) => (Array.isArray(r[g.list]) ? (r[g.list] as Row[]) : [])) : kept;
    if (g.ratio) {
      const { ratio } = g;
      const order = [...binNames(ratio.bins), ''];
      return groupBy(items, (r) => ratioBin(r, ratio), !g.list).sort((a, b) => order.indexOf(a.key) - order.indexOf(b.key));
    }
    const name = (r: Row) => { const key = valueKey(getPath(r, g.field)); return g.names[key] ?? key; };
    return groupBy(items, name, !g.list).sort((a, b) => b.acted - a.acted || a.key.localeCompare(b.key)).slice(0, MAX_ROWS);
  };
  const onDay = (r: Row) => dayOf(num(r, spec.time));
  const partGroup = spec.groups.find((g) => g.label === spec.parts?.group);
  const partsOf = (list: Row[]) => {
    if (!partGroup) return {};
    const order = Object.values(partGroup.names);
    const rows = groupOf(partGroup, list).filter((r) => order.includes(r.key)).sort((a, b) => order.indexOf(a.key) - order.indexOf(b.key));
    return rows.some((r) => r.key !== order[0]) ? { parts: rows } : {}; // 只有第一类时和合计一样，不分
  };

  let y = 0, ref = 0, peak = 0, maxDrawdown = 0, run = 0, longestWin = 0, longestLoss = 0;
  const all: DashboardStats['curve'] = [{ n: 0, y: 0, ...(spec.expected ? { ref: 0 } : {}) }];
  const pauses: DashboardStats['pauses'] = [];
  let last = 0;
  for (const r of settled) {
    const v = num(r, spec.value);
    y += v;
    ref += num(r, spec.expected);
    peak = Math.max(peak, y);
    maxDrawdown = Math.max(maxDrawdown, peak - y);
    // 平的不打断连赢连输
    if (v > 0) longestWin = Math.max(longestWin, (run = run > 0 ? run + 1 : 1));
    else if (v < 0) longestLoss = Math.max(longestLoss, -(run = run < 0 ? run - 1 : -1));
    const at = spec.time ? num(r, spec.time) : 0;
    if (last && at - last >= PAUSE) pauses.push({ n: all.length, ms: at - last });
    last = at;
    all.push({ n: all.length, y, ...(spec.expected ? { ref } : {}), ...(at ? { at } : {}) });
  }
  const step = Math.ceil(all.length / MAX_CURVE);
  const reasons = new Map<string, number>();
  for (const r of mine) if (!(num(r, spec.amount) > 0)) reasons.set(valueKey(r[spec.reason]), (reasons.get(valueKey(r[spec.reason])) ?? 0) + 1);

  const isActed = (r: Row) => num(r, spec.amount) > 0;
  const shown = !q.show || q.show === 'acted' ? acted : scope.filter((r) => ['', q.split].includes(valueKey(r[spec.split.field])) && (q.show === 'all' || !isActed(r)));
  if (spec.time && shown !== acted) shown.sort((a, b) => num(a, spec.time) - num(b, spec.time));

  const total = tally('', acted, true);
  const variance = sum(settled, spec.variance);
  return {
    total: scope.length,
    undecided: scope.filter((r) => valueKey(r[spec.split.field]) === '').length,
    acted: acted.length,
    skipped: mine.length - acted.length,
    unsettled: acted.length - settled.length,
    wins: total.wins,
    losses: total.losses,
    ties: total.ties,
    amount: total.amount,
    decided: total.decided,
    value: total.value,
    expected: total.expected,
    bonus: total.bonus,
    trend: total.trend,
    z: total.expected !== null && variance > 0 ? (total.value - total.expected) / Math.sqrt(variance) : null,
    maxDrawdown,
    longestWin,
    longestLoss,
    curve: all.filter((_, i) => i % step === 0 || i === all.length - 1),
    pauses,
    reasons: spec.reason ? [...reasons].map(([key, count]) => ({ key, count })).sort((a, b) => b.count - a.count).slice(0, MAX_ROWS) : [],
    days: spec.time ? groupBy(acted, onDay, true).reverse().slice(0, MAX_ROWS).map((d) => ({ ...d, ...partsOf(acted.filter((r) => onDay(r) === d.key)) })) : [],
    groups: spec.groups.map((g) => groupOf(g, acted)),
    ...partsOf(acted),
    recent: shown
      .slice(-MAX_RECENT)
      .reverse()
      .map((r) => spec.columns.map((c) => columnValue(r, c) ?? (c.missing || null))),
    options,
    accounts: [...new Set(inRange.map(accountOf))].filter(Boolean).sort(),
  };
}
