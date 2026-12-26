import { expect, it } from 'vitest';
import { byCautious, sortRows, type ResearchRow } from './research';

const row = (name: string, o: Partial<ResearchRow>): ResearchRow => ({ name, acted: 100, wins: 50, losses: 50, amount: 1000, value: 0, per100: null, margin: null, expected: null, firstHalf: null, secondHalf: null, ...o });
const rows = [
  row('只有胜率低', { wins: 40, losses: 60 }),
  row('碰巧赢', { acted: 5, wins: 5, losses: 0, per100: 90, margin: 120 }),
  row('没误差', { acted: 1, wins: 1, losses: 0, per100: 100 }),
  row('稳', { acted: 5000, per100: -1, margin: 2 }),
  row('没输赢', { acted: 0, wins: 0, losses: 0 }),
  row('只有胜率高', { wins: 60, losses: 40 }),
].sort(byCautious);
const names = (l: ResearchRow[]) => l.map((r) => r.name);

it('默认按扣掉误差后的输赢排：碰巧赢得多的排不到前面，算不出的依次在后', () => {
  expect(names(rows)).toEqual(['稳', '碰巧赢', '没误差', '只有胜率高', '只有胜率低', '没输赢']);
});

it('按某一列排：两个方向上没有值的都在最后，一样的保持默认先后', () => {
  expect(names(sortRows(rows, { by: 'winRate', up: false }))).toEqual(['碰巧赢', '没误差', '只有胜率高', '稳', '只有胜率低', '没输赢']);
  expect(names(sortRows(rows, { by: 'per100', up: true }))).toEqual(['稳', '碰巧赢', '没误差', '只有胜率高', '只有胜率低', '没输赢']);
  expect(names(sortRows(rows, { by: 'acted', up: false }))[0]).toBe('稳');
});
