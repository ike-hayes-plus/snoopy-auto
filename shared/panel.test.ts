import { expect, it } from 'vitest';
import { areaOf, fillText, groupReadouts, readField, splitGains } from './panel';
import { PanelSchema } from './types';

const sections = (list: unknown[]) => PanelSchema.parse({ sections: list }).sections;

it('没写放哪一部分的按内容定，写了的照写的', () => {
  const list = sections([
    { readouts: [{ data: '余额' }] },
    { controls: ['策略'], readouts: [{ data: '余额' }] },
    { paramsOf: '策略' },
    { stats: { dataset: '牌局' } },
    { controls: ['赔率'], collapsed: true },
    { readouts: [{ data: '成绩' }], collapsed: true, area: 'result' },
  ]);
  expect(list.map(areaOf)).toEqual(['status', 'params', 'params', 'result', 'advanced', 'result']);
});

it('一句话：缺值的那段去掉', () => {
  const get = (preview: string) => (f: string) => readField(preview, f);
  expect(fillText('{桌} · 第 {局} 局 · {状态}', get('{"桌":"甲","局":22,"状态":"下注中"}'))).toBe('甲 · 第 22 局 · 下注中');
  expect(fillText('{桌} · 第 {局} 局 · {状态}', get('{"桌":"甲","局":null,"状态":"已离开"}'))).toBe('甲 · 已离开');
});

it('取字段：点分路径、没有的、过长被截断的', () => {
  expect(readField('{"a":{"b":0}}', 'a.b')).toBe(0);
  expect(readField('{"a":1}', 'x.y')).toBeUndefined();
  expect(readField('{"a":"很长…', 'a')).toBe('（数据过长）');
  expect(readField('{"a":"很长…', '')).toBe('{"a":"很长…');
});

it('连着的短值归成一行，连着的只有值的归成一行；带名称或条件的单独一行', () => {
  const [s] = sections([{ readouts: [{ data: 'a', tile: true }, { data: 'b', tile: true }, { data: 'c' }, { data: 'd', tile: true }, { data: 'e', bare: true, big: true }, { data: 'f', bare: true }, { data: 'g', bare: true, when: '暂停' }] }]);
  expect(groupReadouts(s!.readouts).map((g) => g.map((r) => r.data))).toEqual([['a', 'b'], ['c'], ['d'], ['e', 'f'], ['g']]);
});

it('输赢上色：只认带正负号的数，百分数、范围、负号连字不算', () => {
  const gains = (s: string) => splitGains(s).filter((p) => p.gain).map((p) => [p.text, p.gain]);
  expect(gains('第 3 局 开庄，观察 +47.5（返水 0.4）')).toEqual([['+47.5', 1]]);
  expect(gains('开闲，实盘 -1,250，平台未确认')).toEqual([['-1,250', -1]]);
  expect(gains('闲 50（期望 -1.24%，剩余 0.5-2.5 秒）')).toEqual([]);
  expect(splitGains('没有数').map((p) => p.text).join('')).toBe('没有数');
});
