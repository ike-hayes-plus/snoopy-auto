import { expect, it } from 'vitest';
import { periodTrend, trendOf } from './trend';

/** 赢为 1、输为 0、平为 = */
const of = (s: string) => trendOf([...s].map((c) => (c === '=' ? 0 : c === '1' ? 50 : -50)));

it('最近 10 次比再前 10 次多赢 2 次算涨、4 次算大涨；跌也一样；平的不算', () => {
  const flat = '1010101010'; // 赢 5
  expect(of(flat + '1010101010')).toEqual({ level: 0, wins: { recent: 5, before: 5 }, run: -1 });
  expect(of(flat + '1010101101').level).toBe(0); // 只多 1 次
  expect(of(flat + '1011101101')).toMatchObject({ level: 1, wins: { recent: 7, before: 5 } });
  expect(of(flat + '1=011=101101')).toMatchObject({ level: 1, wins: { recent: 7, before: 5 } });
  expect(of(flat + '1101111011')).toMatchObject({ level: 1, wins: { recent: 8, before: 5 } });
  expect(of(flat + '1111011110')).toMatchObject({ level: 1, wins: { recent: 8, before: 5 }, run: -1 });
  expect(of(flat + '1111111101')).toMatchObject({ level: 2, wins: { recent: 9, before: 5 } });
  expect(of(flat + '0100010010')).toMatchObject({ level: -1, wins: { recent: 3, before: 5 } });
  expect(of(flat + '0000100001')).toMatchObject({ level: -1, wins: { recent: 2, before: 5 } });
  expect(of(flat + '0000100000')).toMatchObject({ level: -2, run: -5 });
});

it('连赢连输 5 次直接算大涨大跌，不满 20 次也算；其余不满 20 次的不判断', () => {
  expect(of('011111')).toEqual({ level: 2, wins: null, run: 5 });
  expect(of('100=000')).toEqual({ level: -2, wins: null, run: -5 });
  expect(of('01111')).toEqual({ level: 0, wins: null, run: 4 });
  expect(of('')).toEqual({ level: 0, wins: null, run: 0 });
});

it('时段：拆成互不重叠的几段来比，连着两次同向是连涨连跌；次数太少的不比', () => {
  const s = (wins: number, losses: number) => ({ wins, losses });
  expect(periodTrend([s(30, 20), s(55, 45), s(80, 70)])).toEqual({ level: 1, rates: [60, 50, 50] });
  expect(periodTrend([s(30, 20), s(55, 45), s(75, 75)])).toEqual({ level: 2, rates: [60, 50, 40] });
  expect(periodTrend([s(20, 30), s(45, 55), s(75, 75)])).toEqual({ level: -2, rates: [40, 50, 60] });
  expect(periodTrend([s(26, 24), s(51, 49)])).toEqual({ level: 0, rates: [52, 50] });
  expect(periodTrend([s(10, 5), s(50, 50)])).toBeNull();
  expect(periodTrend([s(30, 20), s(35, 25)])).toBeNull();
  expect(periodTrend([undefined, s(50, 50)])).toBeNull();
});
