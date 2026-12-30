import { describe, expect, it } from 'vitest';
import { CompareSchema, compareView, hereOf, plansOf, sourcesOf, type CompareItem } from './compare';

const many = (source: string, plan: string, wins: number, losses: number, from = 0): CompareItem[] =>
  Array.from({ length: wins + losses }, (_, i) => ({ source, name: `${source}桌`, at: from + i, won: { [plan]: i < wins } }));

describe('对照表', () => {
  it('每个来源、每个方案各数各的；最近的按时间数，和给的先后无关；名称用最近的叫法', () => {
    const items = [...many('a', '甲', 150, 100), { source: 'a', name: '新名', at: 999, won: { 甲: true, 乙: false } }, { source: 'b', name: 'b桌', at: 1, won: {} }];
    const v = compareView(items.reverse());
    expect(v.plans).toEqual(['甲', '乙']);
    expect(v.sources).toEqual([{ key: 'a', name: '新名', cells: { 甲: { wins: 151, losses: 100, recent: { wins: 100, losses: 100 } }, 乙: { wins: 0, losses: 1, recent: { wins: 0, losses: 1 } } } }]);
    expect(compareView([])).toEqual({ plans: [], sources: [] });
  });

  it('现在在哪个来源上：几个字段连成编号，缺一个或已经离开就没有', () => {
    const spec = CompareSchema.parse({ label: '表', source: '桌', plan: '策略', read: 'r', fields: ['a'], current: { title: '这桌', data: 'd', key: ['v', 't.id'], name: 'n', gone: { field: 's', value: 'left' } } });
    expect(hereOf(spec, { v: 'V', t: { id: 7 }, n: '七号', s: 'on' })).toEqual({ key: 'V:7', name: '七号' });
    expect(hereOf(spec, { v: 'V', t: { id: 7 }, n: '七号', s: 'left' })).toBeNull();
    expect(hereOf(spec, { v: 'V' })).toBeNull();
    expect(hereOf(spec, undefined)).toBeNull();
  });

  it('两个方向都能排：胜率高的在前，次数太少的不管多高都在后面', () => {
    const v = compareView([...many('a', '甲', 5, 5), ...many('a', '乙', 6, 4), ...many('a', '丙', 1, 0), ...many('b', '甲', 7, 3), ...many('c', '乙', 9, 1)]);
    expect(plansOf(v.sources.find((s) => s.key === 'a')!, 10).map((r) => r.name)).toEqual(['乙', '甲', '丙']);
    expect(sourcesOf(v, '甲', 10).map((r) => r.key)).toEqual(['b', 'a']);
  });
});
