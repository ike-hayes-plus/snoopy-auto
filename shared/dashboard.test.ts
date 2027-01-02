import { describe, expect, it } from 'vitest';
import { DashboardQuerySchema, DashboardSchema, dashboardStats } from './dashboard';

const spec = DashboardSchema.parse({
  dataset: 'd', time: 'at', value: 'net', amount: 'cost', expected: 'ev', variance: 'var', reason: 'why',
  split: { field: 'mode', values: ['模拟', '实盘'] },
  bonus: { field: 'back', label: '返利' },
  filters: [{ field: 'plan', label: '方案' }],
  groups: [{ label: '方案', field: 'plan' }, { label: '品种', field: 'name', list: 'items' }],
  columns: [{ label: '时间', field: 'at', format: 'time' }, { label: '内容', field: 'items', items: ['name', 'cost'] }],
});
const day = (d: number, h = 12) => new Date(2026, 0, d, h).getTime();
const row = (at: number, net: number | null, o: object = {}) => ({ at, mode: '模拟', plan: 'a', cost: 10, net, ev: -1, var: 100, back: net ? 0.5 : 0, items: [{ name: 'x', cost: 10, net }], ...o });
const rows = [
  row(day(1), 10),
  row(day(1, 13), 0),
  row(day(1, 14), 20, { plan: 'b', items: [{ name: 'x', cost: 5, net: 30 }, { name: 'y', cost: 5, net: -10 }] }),
  row(day(2), -10),
  row(day(2, 13), -10),
  row(day(2, 14), null), // 没结算
  { at: day(2, 15), mode: '模拟', cost: 0, why: '没信号', plan: 'a' },
  { at: day(2, 16), plan: '' }, // 没有决定
  row(day(2, 17), 500, { mode: '实盘' }),
];
const run = (q: object = {}) => dashboardStats(rows, spec, DashboardQuerySchema.parse({ split: '模拟', ...q }));

describe('看板', () => {
  it('按账号隔离：只算所选账号的，没记账号的照算；空为全部；没声明账号字段的不分', () => {
    const all = [row(day(1), 10, { who: '甲' }), row(day(1), -10, { who: '乙', plan: 'b' }), row(day(1), 5)];
    const of = (account: string, s = { ...spec, account: 'who' }) => dashboardStats(all, s, DashboardQuerySchema.parse({ split: '模拟', account }));
    expect(of('甲')).toMatchObject({ total: 2, acted: 2, wins: 2, losses: 0, value: 15, accounts: ['乙', '甲'].sort(), options: { plan: ['a'] } });
    expect(of('')).toMatchObject({ total: 3, value: 5 });
    expect(of('新账号')).toMatchObject({ acted: 1, value: 5 });
    expect(of('甲', spec)).toMatchObject({ total: 3, accounts: [] });
  });

  it('条数、赢输、合计、连赢连输、与预期之差；不同的 split 不混在一起', () => {
    const s = run();
    expect(s).toMatchObject({ total: 9, undecided: 1, acted: 6, skipped: 1, unsettled: 1, wins: 2, losses: 2, ties: 1, amount: 50, decided: 40, bonus: 2, value: 10, expected: -5, maxDrawdown: 20, longestWin: 2, longestLoss: 2 });
    expect(s.z).toBeCloseTo(15 / Math.sqrt(500));
    expect(s.curve).toEqual([{ n: 0, y: 0, ref: 0 }, ...[[1, 10, -1], [2, 10, -2], [3, 30, -3], [4, 20, -4], [5, 10, -5]].map(([n, y, ref], i) => ({ n, y, ref, at: rows[i]!.at }))]);
    expect(s.reasons).toEqual([{ key: '没信号', count: 1 }]);
    expect(run({ split: '实盘' })).toMatchObject({ total: 9, acted: 1, value: 500 });
  });

  it('分组：按天（新的在前）、按字段、按数组里的每一项', () => {
    const s = run();
    expect(s.days.map((d) => [d.key, d.acted, d.decided, d.value, d.expected, d.bonus])).toEqual([['2026-01-02', 3, 20, -20, -2, 1], ['2026-01-01', 3, 20, 30, -3, 1]]);
    expect(s.groups[1]![0]!.bonus).toBeNull();
    expect(s.groups[0]!.map((g) => [g.key, g.acted, g.value])).toEqual([['a', 5, -10], ['b', 1, 20]]);
    expect(s.groups[1]!.map((g) => [g.key, g.acted, g.wins, g.losses, g.value, g.expected])).toEqual([['x', 6, 2, 2, 20, null], ['y', 1, 0, 1, -10, null]]);
  });

  it('合计和每天再分几行：按 names 的先后，只有第一类时不分', () => {
    const s = dashboardStats(rows, { ...spec, groups: [{ ...spec.groups[0]!, names: { a: '主', b: '副' } }], parts: { group: '方案' } }, DashboardQuerySchema.parse({ split: '模拟' }));
    const of = (l?: { key: string; value: number }[]) => l?.map((g) => [g.key, g.value]);
    expect(of(s.parts)).toEqual([['主', -10], ['副', 20]]);
    expect(s.days.map((d) => of(d.parts))).toEqual([undefined, [['主', 10], ['副', 20]]]);
    expect(run().parts).toBeUndefined();
  });

  it('涨跌按时间先后算，和记录存的先后无关；每个分组各算各的', () => {
    const list = Array.from({ length: 20 }, (_, i) => row(day(1) + i, i % 10 < (i < 10 ? 3 : 7) ? 10 : -10, { plan: i < 10 ? 'a' : 'b' }));
    const s = dashboardStats([...list].reverse(), spec, DashboardQuerySchema.parse({ split: '模拟' }));
    expect(s.trend).toEqual({ level: 2, wins: { recent: 7, before: 3 }, run: -3 });
    expect(Object.fromEntries(s.groups[0]!.map((g) => [g.key, g.trend]))).toEqual({ a: { level: -2, wins: null, run: -7 }, b: { level: 0, wins: null, run: -3 } });
  });

  it('时间与字段筛选；明细新的在前；没有记录时都是 0', () => {
    expect(run({ since: day(2, 0) })).toMatchObject({ total: 6, acted: 3, value: -20, options: { plan: ['a'] } });
    expect(run({ until: day(2, 0) })).toMatchObject({ total: 3, acted: 3, value: 30 });
    expect(run({ since: day(1, 13), until: day(1, 14) })).toMatchObject({ total: 1, ties: 1 }); // 含起点，不含终点
    const b = run({ filters: { plan: 'b' } });
    expect(b).toMatchObject({ total: 1, value: 20, options: { plan: ['a', 'b'] }, recent: [[day(1, 14), 'x 5、y 5']] });
    const all = [...rows.map((r) => ({ ...r })), { time: day(9), why: null }];
    const shown = (show: 'acted' | 'skipped' | 'all') => dashboardStats(all, { ...spec, columns: [{ label: '额', field: spec.amount, items: [], format: 'text', missing: '没下' }] }, { split: '模拟', show }).recent.flat();
    expect(shown('acted')).not.toContain('没下');
    expect(new Set(shown('skipped').map((v) => v || '没下'))).toEqual(new Set(['没下']));
    expect(shown('all')).toHaveLength(shown('acted').length + shown('skipped').length);
    expect(dashboardStats([], spec, { split: '模拟', since: null, filters: {} })).toMatchObject({ total: 0, acted: 0, value: 0, z: null, curve: [{ n: 0, y: 0, ref: 0 }], days: [], recent: [] });
  });

  it('同一编号前后叫法不同：分组、筛选、明细都合成最近一次的叫法；编号相同但不是同一家的不合', () => {
    const s = DashboardSchema.parse({ ...spec, latestNames: [{ field: 'name', by: ['shop', 'no'] }], filters: [{ field: 'name', label: '名称' }], groups: [{ label: '名称', field: 'name' }], columns: [{ label: '名称', field: 'name' }] });
    const list = [row(3, 5, { shop: 'S', no: '1', name: 'Red' }), row(1, 5, { shop: 'S', no: '1', name: '红' }), row(2, 5, { shop: 'T', no: '1', name: '蓝' }), row(4, 5, { shop: 'S', name: '没编号' }), row(5, 5, { shop: 'S', no: '1' })];
    const r = dashboardStats(list, s, { split: '模拟', filters: { name: 'Red' } });
    expect(r.options.name).toEqual(['Red', '没编号', '蓝']);
    expect(r.groups[0]!.map((g) => [g.key, g.acted])).toEqual([['Red', 3]]);
    expect(r.recent).toEqual([['Red'], ['Red'], ['Red']]);
    expect(list[1]).toMatchObject({ name: '红' }); // 不改原来的记录
  });

  it('分组：点分路径与叫法；按两边相差的倍数分段，从小到大，算不出的在最后；where 只留符合的', () => {
    const s = DashboardSchema.parse({
      ...spec,
      groups: [
        { label: '类型', field: 'items.0.kind', names: { p: '策略', k: '保活' } },
        { label: '倍数', where: [{ field: 'plan', value: 'a' }, { field: 'items.0.kind', value: 'p' }], ratio: { of: 'seen.sum', per: 'seen.n', sides: ['a', 'b'], bins: [1.5, 2] } },
      ],
    });
    const at = (net: number, kind: string, a: number, b: number, o: object = {}) => row(1, net, { items: [{ kind }], seen: { n: { a: 10, b: 5 }, sum: { a, b } }, ...o });
    const list = [at(10, 'p', 200, 50), at(-10, 'p', 100, 75), at(10, 'p', 100, 60), at(10, 'p', 100, 0), at(-10, 'k', 200, 50), at(10, 'p', 200, 50, { plan: 'b' }), at(-10, 'p', 50, 100, { seen: undefined })];
    const [kinds, bins] = dashboardStats(list, s, { split: '模拟', since: null, filters: {} }).groups;
    expect(kinds!.map((g) => [g.key, g.acted, g.value])).toEqual([['策略', 6, 20], ['保活', 1, -10]]);
    expect(bins!.map((g) => [g.key, g.acted, g.value])).toEqual([['不到 1.5', 1, 10], ['1.5～2', 1, -10], ['2 以上', 1, 10], ['', 2, 0]]);
  });

  it('明细的列：点分路径；对象的几个子字段连成一格，没有数据时为空', () => {
    const s = DashboardSchema.parse({ ...spec, columns: [{ label: '甲', field: 'seen.n.a' }, { label: '人数', field: 'seen.n', items: ['a', 'b'] }, { label: '金额', field: 'seen.sum', items: ['a', 'b'], format: 'number' }] });
    const of = (seen: unknown) => dashboardStats([row(1, 1, { seen })], s, { split: '模拟', since: null, filters: {} }).recent[0];
    expect(of({ n: { a: 88, b: 0 }, sum: { a: 274680.4, b: null } })).toEqual([88, '88 / 0', '274,680 / —']);
    expect(of({ n: { a: null, b: null } })).toEqual([null, null, null]);
    expect(of(undefined)).toEqual([null, null, null]);
  });

  it('停了半小时以上的地方按全部记录找，抽样不影响；没有时间字段的不带时间', () => {
    const MIN = 60_000;
    const list = Array.from({ length: 3000 }, (_, i) => row(day(1) + i * MIN + (i >= 1001 ? 30 * MIN : 0) + (i >= 2002 ? 28 * MIN : 0), 1));
    const of = (s: typeof spec) => dashboardStats(list, s, { split: '模拟', since: null, filters: {} });
    expect(of(spec).pauses).toEqual([{ n: 1002, ms: 31 * MIN }]);
    const plain = of({ ...spec, time: '' });
    expect([plain.pauses, plain.curve.some((p) => 'at' in p)]).toEqual([[], false]);
  });

  it('曲线抽样后仍含最后一点', () => {
    const s = dashboardStats(Array.from({ length: 3001 }, (_, i) => row(i, 1)), spec, { split: '模拟', since: null, filters: {} });
    expect(s.curve.length).toBeLessThanOrEqual(401);
    expect(s.curve.at(-1)).toMatchObject({ n: 3001, y: 3001 });
  });
});
