import { describe, expect, it } from 'vitest';
import { datasetStats, StatsQuerySchema, valueKey } from './dataset-stats';

const rows = [
  { id: '1', area: 'B', net: 95, observing: false },
  { id: '2', area: 'P', net: -100, observing: false },
  { id: '3', area: 'B', net: -50, observing: true },
  { id: '4', area: 'B', net: 0, observing: false, note: 'x' },
  { id: '5', area: 'P', observing: false },
  { id: '6', area: 'B', net: 200, observing: false },
];
const q = (o: object) => StatsQuerySchema.parse(o);

describe('数据集统计', () => {
  it('字段：是否为数值、不同取值；不含 id', () => {
    const s = datasetStats(rows, q({}));
    expect(s.fields.map((f) => [f.name, f.numeric, f.values])).toEqual([
      ['area', false, ['B', 'P']],
      ['net', true, ['-100', '-50', '0', '200', '95']],
      ['observing', false, ['false', 'true']],
      ['note', false, ['x']],
    ]);
    expect(s).toMatchObject({ total: 6, matched: 6, value: null, curve: null, groups: [] });
  });

  it('筛选、分组、数值汇总；空值计入条数但不计入数值', () => {
    const s = datasetStats(rows, q({ filter: { field: 'observing', value: 'false' }, groupBy: 'area', value: 'net' }));
    expect(s.matched).toBe(5);
    expect(s.value).toEqual({ count: 4, sum: 195, avg: 48.75, min: -100, max: 200 });
    expect(s.groups).toEqual([
      { key: 'B', rows: 3, count: 3, sum: 295, avg: 295 / 3, min: 0, max: 200 },
      { key: 'P', rows: 2, count: 1, sum: -100, avg: -100, min: -100, max: -100 },
    ]);
  });

  it('累计曲线：按记录顺序累加，最高点与最大回撤（从 0 起算）', () => {
    const s = datasetStats(rows, q({ value: 'net' }));
    expect(s.curve).toEqual({
      points: [{ n: 0, y: 0 }, { n: 1, y: 95 }, { n: 2, y: -5 }, { n: 3, y: -55 }, { n: 4, y: -55 }, { n: 5, y: 145 }],
      final: 145,
      peak: 145,
      maxDrawdown: 150,
    });
  });

  it('数据量大时曲线抽样，统计值仍按全部记录', () => {
    const many = Array.from({ length: 10_000 }, (_, i) => ({ v: i % 2 ? -1 : 2 }));
    const s = datasetStats(many, q({ value: 'v' }));
    expect(s.curve!.points.length).toBeLessThanOrEqual(402);
    expect(s.curve!.points.at(-1)).toEqual({ n: 10_000, y: 5000 });
    expect(s.curve!.final).toBe(5000);
    expect(s.fields[0]).toMatchObject({ name: 'v', values: ['-1', '2'] });
  });

  it('取值写法：空为空串，字符串原样，其他为 JSON', () => {
    expect([valueKey(undefined), valueKey(null), valueKey('a'), valueKey(1), valueKey(true), valueKey({ a: 1 })]).toEqual(['', '', 'a', '1', 'true', '{"a":1}']);
  });
});
