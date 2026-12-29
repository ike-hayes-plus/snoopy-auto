import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { stillNeeded, type ResearchRecord } from '../../shared/research';
import { syncRecords } from './records';
import { ResearchStore, SLOT_MS, type Cell } from './store';

const FIELDS = ['result', 'point'];
const seq = (s: string): Cell[][] => [...s].map((c, i) => [c, i]);
const ALL = { since: null, vendor: '', source: '', kind: '', part: 'all' as const };
const items = (s: ResearchStore) => [...s.lines()].slice(1).map((r) => `${r[2]}#${r[3]}.${r[4]}=${r[6]}`);

it('滚走期间的条目补得上；同一份重复来不会重复存；接不上就是新的一条', () => {
  const s = new ResearchStore(':memory:', FIELDS);
  expect(s.take('V', [{ code: 'a', seq: seq('BPB'), live: false }], 1)).toBe(3);
  expect(s.take('V', [{ code: 'a', seq: seq('BPB'), live: false }], 2)).toBe(0);
  expect(s.take('V', [{ code: 'a', seq: seq('BPBPPT'), live: false }], 3)).toBe(3);
  expect(s.take('V', [{ code: 'a', seq: seq('P'), live: false }, { code: 'b', seq: seq('T'), live: true }], 4)).toBe(2);
  expect(items(s)).toEqual(['a#1.1=B', 'a#1.2=P', 'a#1.3=B', 'a#1.4=P', 'a#1.5=P', 'a#1.6=T', 'a#2.1=P', 'b#3.1=T']);
  expect([...s.lines()][6]![8]).toBe(1); // 换的时候没在看：结尾可能缺
  expect(s.totals('V')).toEqual({ sources: 2, series: 3, items: 8 });
});

it('实时看到换了新的一条：上一条标为完整；隔太久回来不当作同一条', () => {
  const s = new ResearchStore(':memory:', FIELDS);
  s.take('V', [{ code: 'a', seq: seq('BP'), live: true }], 1);
  s.take('V', [{ code: 'a', seq: [], live: true }], 2);
  s.take('V', [{ code: 'a', seq: seq('B'), live: true }], 3);
  expect([...s.lines()].slice(1).map((r) => [r[3], r[8]])).toEqual([[1, 0], [1, 0], [2, 0]]);
  s.take('V', [{ code: 'a', seq: seq('BB'), live: false }], 3 + 4 * 3600_000);
  expect(s.totals('V').series).toBe(3);
});

it('重新打开后接着同一条；新加的字段自动补列', () => {
  const file = join(mkdtempSync(join(tmpdir(), 'research-')), 'x.db');
  const a = new ResearchStore(file, FIELDS);
  a.take('V', [{ code: 'a', seq: seq('BP'), live: true }], 1);
  a.close();
  const b = new ResearchStore(file, [...FIELDS, 'extra']);
  expect(b.take('V', [{ code: 'a', seq: [['B', 0, 1], ['P', 1, 1], ['T', 2, 9]], live: true }], 2)).toBe(1);
  expect([...b.lines()].map((r) => r[8])).toEqual(['extra', null, null, 9]);
  b.close();
});

it('评分：只算新增和变长的；误差按序列算；换版本先存下结论再重算', () => {
  const s = new ResearchStore(':memory:', FIELDS);
  s.useVersion('1', '一');
  s.take('V', ['a', 'b', 'c', 'd'].map((code) => ({ code, seq: seq('BP'), live: true })), 1);
  expect(s.toScore(10)).toEqual([]); // 还不知道名称
  s.setNames('V', { a: '甲', b: '乙', c: '丙', d: '丁' });
  const todo = s.toScore(10);
  expect(todo[0]).toEqual({ id: 1, name: '甲', vendor: 'V', kind: '', closed: false, items: [['B', 0], ['P', 1]], at: [1 - MIN, 1] });
  s.saveScores(todo.map((x, i) => ({ id: x.id, count: 2, scores: i === 3 ? [] : [['跟', 2, 1, 1, 100, [10, -20, 4][i]!, -1]] })));
  expect(s.toScore(10)).toEqual([]);
  const r = s.report(ALL);
  expect(r).toMatchObject({ sources: 4, series: 4, items: 8, pending: 0, vendors: ['V'] });
  const row = r.rows[0]!;
  expect(row).toMatchObject({ name: '跟', acted: 6, wins: 3, losses: 3, value: -6, per100: -2, expected: -1, firstHalf: 10, secondHalf: -8 });
  // 残差 12、-18、6：√(504·3/2)/300·196
  expect(row.margin).toBeCloseTo((196 * Math.sqrt(756)) / 300, 6);
  expect(s.report({ ...ALL, source: '甲' }).rows[0]).toMatchObject({ value: 10, margin: null });
  expect(s.report({ ...ALL, since: 2 }).series).toBe(0);

  s.take('V', [{ code: 'a', seq: seq('BPT'), live: true }], 2);
  expect(s.toScore(10).map((x) => x.id)).toEqual([1]);
  s.useVersion('1', '一');
  expect(s.saved()).toEqual([]);
  s.useVersion('2', '二');
  expect(s.saved()).toMatchObject([{ params: '一', report: { rows: [{ name: '跟', value: -6 }] } }]);
  expect(s.toScore(10)).toHaveLength(4);
});

const rec = (id: string, road: string, at: number, act: Partial<ResearchRecord['act'] & object> | null = null, detail: Cell = null): ResearchRecord => ({
  id, vendor: 'V', code: 'a', name: '甲', at, group: '', road: [...road].map((c) => (c === '?' ? null : c)), index: road.length || null, values: [road.at(-1) ?? null, detail],
  act: act && { mode: '实盘', plan: '跟', amount: 50, value: 50, expected: -1, ...act },
});
const MIN = 60_000;

it('自己的记录和收集到的是同一条：只留一份，补上细节；谁先谁后都一样', () => {
  const s = new ResearchStore(':memory:', FIELDS);
  const T = 1e12;
  s.take('V', [{ code: 'a', seq: [['B', null], ['P', null]], live: false }], T);
  expect(s.record([rec('1', 'BP', T - 1000, {}, 7)])).toBe(0); // 已经有了
  expect(s.record([rec('2', 'BPB', T + MIN, {}, 8)])).toBe(1); // 记录先到
  expect(s.take('V', [{ code: 'a', seq: [['B', null], ['P', null]], live: true }], T + MIN + 500)).toBe(0); // 稍早的消息晚到
  expect(s.take('V', [{ code: 'a', seq: [['B', null], ['P', null], ['B', null], ['T', null]], live: true }], T + 2 * MIN)).toBe(1);
  expect(s.totals('V')).toEqual({ sources: 1, series: 1, items: 4 });
  expect([...s.lines()].slice(1).map((r) => [...r.slice(6, 8), r[9], r[12]])).toEqual([['B', null, null, null], ['P', 7, '实盘', 50], ['B', 8, '实盘', 50], ['T', null, null, null]]);
  expect(s.record([rec('2', 'BPB', T + MIN, { value: -50 }, 8)])).toBe(0); // 结算后再同步一次
  expect([...s.lines()][3]![12]).toBe(-50);
  s.record([rec('2', '', T + MIN, { value: -40 })]); // 这次没带走势：仍是原来那一条
  expect([...s.lines()][3]![12]).toBe(-40);
});

it('换了新的一条后走势碰巧一样：不并进旧的；旧的没看到结尾时用记录补上', () => {
  const s = new ResearchStore(':memory:', FIELDS);
  const T = 1e12;
  s.take('V', [{ code: 'a', seq: seq('BPBP'), live: true }], T);
  expect(s.record([rec('1', 'BPBPT', T + MIN)])).toBe(1);
  expect(s.record([rec('2', 'B', T + 20 * MIN)])).toBe(1);
  expect(s.take('V', [{ code: 'a', seq: seq('BP'), live: true }], T + 21 * MIN)).toBe(1);
  expect(items(s)).toEqual(['a#1.1=B', 'a#1.2=P', 'a#1.3=B', 'a#1.4=P', 'a#1.5=T', 'a#2.1=B', 'a#2.2=P']);
  // 比收集更早的记录：另成一条，不影响正在进行的
  s.record([rec('0', 'PP', T - 100 * MIN)]);
  expect(s.take('V', [{ code: 'a', seq: seq('BPP'), live: true }], T + 22 * MIN)).toBe(1);
  expect(s.totals('V')).toMatchObject({ series: 3, items: 10 });
});

it('没从头看起的：按自己的编号归在一起，不和别的合并，也不评分', () => {
  const s = new ResearchStore(':memory:', FIELDS);
  const T = 1e12;
  const part = (id: string, group: string, road: string, at: number) => ({ ...rec(id, road, at), group });
  s.take('V', [{ code: 'a', seq: seq('PPBT'), live: true }], T);
  expect(s.record([part('1', 'x', '??B', T), part('3', 'x', '??B?P', T + 2 * MIN), part('2', 'x', '??BP', T + MIN), part('4', 'y', '????P', T + 3 * MIN)])).toBe(4);
  expect(s.take('V', [{ code: 'a', seq: seq('PPBTB'), live: true }], T + 4 * MIN)).toBe(1); // 正在进行的那一条不受影响
  expect(items(s)).toEqual(['a#1.1=P', 'a#1.2=P', 'a#1.3=B', 'a#1.4=T', 'a#1.5=B', 'a#2.3=B', 'a#2.4=P', 'a#2.5=P', 'a#3.5=P']);
  expect(s.toScore(9).map((x) => x.id)).toEqual([1]);
});

it('意向、实盘分开比；没结算的、没参与的不算；只同步改过的', async () => {
  const s = new ResearchStore(':memory:', FIELDS);
  const T = 1e12;
  const rows = [rec('1', 'B', T, {}), rec('2', 'BB', T + MIN, { value: -50 }), rec('3', 'BBP', T + 2 * MIN, { mode: '意向' }), rec('4', 'BBPP', T + 3 * MIN, { value: null }), rec('5', '', T + 4 * MIN, { value: 0 }), rec('6', 'BBPPP', T + 5 * MIN)];
  let read = 0;
  const sync = (list: ResearchRecord[], up: number) => syncRecords(s, 'k', list.map((r, i) => ({ id: r.id, at: 1, up: up + i, row: r as any })), async (x) => ((read += x.length), x));
  expect(await sync(rows, 10)).toBe(5);
  const acts = () => s.report(ALL).acts.map((a) => [a.mode, a.name, a.acted, a.wins, a.losses, a.value]);
  expect(acts()).toEqual([['实盘', '跟', 3, 1, 1, 0], ['意向', '跟', 1, 1, 0, 50]]);
  expect(await sync(rows, 10)).toBe(0);
  expect(read).toBe(7); // 第二次只重读最后一毫秒的
  expect(s.report({ ...ALL, since: T + 4 * MIN }).acts).toHaveLength(1);
  expect(s.report({ ...ALL, source: '乙' }).acts).toEqual([]);
});

it('类型：默认只比规则相同的，可以单独看或全部看；没有金额的只有胜率', () => {
  const kinds = [{ name: '特殊', match: '^x', base: false }, { name: '普通', match: 'table', base: true }, { name: '其他', match: '', base: false }];
  const s = new ResearchStore(':memory:', FIELDS, kinds);
  s.take('V', ['a', 'b', 'c', 'd'].map((code) => ({ code, seq: seq('BP'), live: true })), 1);
  s.setNames('V', { a: 'Table 1', b: 'X Table', c: '别的' }); // d 还不知道名称
  expect(s.toScore(9).map((x) => x.kind)).toEqual(['普通', '特殊', '其他']);
  s.saveScores([{ id: 1, count: 2, scores: [['跟', 2, 1, 1, 100, 10, -1]] }, { id: 2, count: 2, scores: [['跟', 2, 2, 0, 0, 0, 0]] }]);
  const r = (kind: string) => s.report({ ...ALL, kind });
  expect(r('')).toMatchObject({ sources: 1, sourceNames: ['Table 1'], kinds: ['特殊', '普通', '其他'], rows: [{ acted: 2, per100: 10 }] });
  expect(r('特殊')).toMatchObject({ sources: 1, sourceNames: ['X Table'], rows: [{ acted: 2, wins: 2, per100: null, margin: null, expected: null, firstHalf: null }] });
  expect(r('*')).toMatchObject({ sources: 4, rows: [{ acted: 4, wins: 3, per100: 10 }] });
  expect(r('没有')).toMatchObject({ sources: 0, rows: [], from: null });
});

it('训练 / 验证：前七成为训练，分界定下来不动，新收的都算验证；换参数前存下的结论只含训练段', () => {
  const s = new ResearchStore(':memory:', FIELDS);
  const T = 1e12;
  const add = (n: number, value: number) => {
    s.take('V', [{ code: `t${n}`, seq: seq('BP'), live: true }], T + n * MIN);
    s.setNames('V', { [`t${n}`]: `Table ${n}` });
    s.saveScores([{ id: n + 1, count: 2, scores: [['跟', 2, 1, 1, 100, value, -1]] }]);
  };
  expect(() => s.setSplit(true)).toThrow('数据太少');
  s.useVersion('v1', 'p1');
  for (let i = 0; i < 10; i++) add(i, i < 7 ? 10 : -20);
  const r = (part: 'all' | 'train' | 'test') => s.report({ ...ALL, part });
  expect(r('train')).toMatchObject({ split: null, series: 10 }); // 没划分过：都是全部
  s.setSplit(true);
  expect(r('train')).toMatchObject({ split: { at: T + 7 * MIN, train: 14, test: 6 }, series: 7, rows: [{ per100: 10 }], trained: [] });
  expect(r('test')).toMatchObject({ series: 3, rows: [{ per100: -20 }], trained: [{ per100: 10 }] });
  expect(r('all')).toMatchObject({ series: 10, rows: [{ per100: 1 }] });
  expect(s.report({ ...ALL, since: T + 5 * MIN, part: 'train' })).toMatchObject({ series: 2, split: { train: 4, test: 6 } });
  for (let i = 10; i < 20; i++) add(i, 5);
  expect(r('train')).toMatchObject({ split: { at: T + 7 * MIN, train: 14, test: 26 }, series: 7 });
  s.useVersion('v2', 'p2');
  expect(s.saved()[0]!.report).toMatchObject({ series: 7, rows: [{ per100: 10 }] });
  expect(r('test').split).not.toBeNull(); // 换参数不影响划分
  s.setSplit(false);
  expect(r('test')).toMatchObject({ split: null, series: 20 });
});

it('还差多少次：误差越大、理论越接近不输不赢，要的越多；够了为 0', () => {
  expect(stillNeeded({ acted: 1000, margin: 5.88, expected: -1.15 })).toBe(Math.ceil(1000 * ((3 * 3.84) / 1.15) ** 2 - 1000));
  expect(stillNeeded({ acted: 200_000, margin: 0.41, expected: -1.15 })).toBe(0);
  expect(stillNeeded({ acted: 10, margin: null, expected: -1 })).toBeNull();
  expect(stillNeeded({ acted: 10, margin: 3, expected: null })).toBeNull();
});

it('近几天按每一条的时间算：长序列只算范围里的那一段；补发的按平常的间隔往前推；更早的按整条序列', () => {
  const s = new ResearchStore(':memory:', FIELDS);
  const NOW = 1e12;
  const at = (min: number) => NOW - min * MIN;
  // 5 小时前开始看时已经有 3 条，之后每分钟一条
  s.take('V', [{ code: 'a', seq: seq('BPB'), live: false }], at(300));
  s.take('V', [{ code: 'a', seq: seq('BPBB'), live: true }], at(299));
  s.take('V', [{ code: 'a', seq: seq('BPBBP'), live: true }], at(298));
  s.take('V', [{ code: 'a', seq: seq('BPBBPB'), live: true }], at(180));
  s.take('V', [{ code: 'a', seq: seq('BPBBPBP'), live: true }], at(30));
  s.setNames('V', { a: '甲' });
  const [todo] = s.toScore(9);
  expect(todo!.at).toEqual([302, 301, 300, 299, 298, 180, 30].map(at));
  const slot = (min: number) => Math.floor(at(min) / SLOT_MS) * SLOT_MS;
  s.saveScores([{ id: 1, count: 7, scores: [['跟', 7, 3, 4, 700, -100, -7]], at: todo!.at, slots: [[slot(298), '跟', 5, 1, 4, 500, -300, -5], [slot(180), '跟', 1, 1, 0, 100, 100, -1], [slot(30), '跟', 1, 1, 0, 100, 100, -1]] }], NOW);
  const r = (hours: number | null) => s.report({ ...ALL, since: hours === null ? null : at(hours * 60) }, NOW);
  expect(r(1)).toMatchObject({ series: 1, items: 1, rows: [{ acted: 1, wins: 1, losses: 0 }] });
  expect(r(4)).toMatchObject({ items: 2, rows: [{ acted: 2, wins: 2, losses: 0 }] });
  expect(r(24)).toMatchObject({ items: 7, rows: [{ acted: 7, wins: 3, losses: 4 }] });
  expect(r(null)).toMatchObject({ items: 7, rows: [{ acted: 7 }] });
  // 几个时段一起算的，和一段段单独算的一样
  const starts = [at(60), at(240), at(24 * 60), at(24 * 60 * 7), null];
  expect(s.periods(ALL, starts, NOW)).toEqual(starts.map((since) => s.report({ ...ALL, since }, NOW).rows.map(({ name, wins, losses }) => ({ name, wins, losses }))));
  expect(s.view({ ...ALL, periods: starts }, NOW).periods).toEqual(s.periods(ALL, starts, NOW));
  expect(s.report({ ...ALL, since: at(24 * 60 * 7) }, NOW).rows).toEqual(r(null).rows);
  s.useVersion('2', '');
  expect(r(1).rows).toEqual([]);
});

it('各厂商各算各的，按类型数来源；没有数据的来源不算', () => {
  const s = new ResearchStore(':memory:', FIELDS, [{ name: '快', match: '^快', base: true }, { name: '其他', match: '', base: false }]);
  s.take('V', [{ code: 'a', seq: seq('BP'), live: true }, { code: 'b', seq: seq('B'), live: true }, { code: 'c', seq: [], live: true }], 1);
  s.take('W', [{ code: 'a', seq: seq('BPT'), live: true }], 1);
  s.setNames('V', { a: '快一', b: '慢一', c: '快二' });
  expect(s.totals('V')).toEqual({ sources: 2, series: 2, items: 3 });
  expect(s.stock()).toEqual([
    { vendor: 'V', sources: 2, series: 2, items: 3, kinds: [{ name: '快', sources: 1 }, { name: '其他', sources: 1 }] },
    { vendor: 'W', sources: 1, series: 1, items: 3, kinds: [{ name: '', sources: 1 }] },
  ]);
});

it('补细节：只填已有条目里空着的，不新增条目；还没收集到、刚换新的一条都先不收', () => {
  const s = new ResearchStore(':memory:', ['result', 'point', 'cards']);
  const M = 60_000;
  const d = (road: string, cards: string, at: number, index = road.length) => ({ code: 'a', road: [...road], index, values: [road[index - 1]!, 5, cards], at });
  const take = (x: string, at: number) => s.take('V', [{ code: 'a', seq: [...x].map((c) => [c, 1]), live: true }], at);
  const cards = () => [...s.lines()].slice(1).map((r) => r[8]);
  // 细节先到
  const early = d('BP', '二', M);
  expect(s.detail('V', [early])).toEqual([early]);
  expect(s.totals('V').items).toBe(0);
  take('B', M);
  expect(s.detail('V', [early])).toEqual([early]);
  take('BP', M + 1);
  expect(s.detail('V', [early])).toEqual([]);
  // 条目先到；重复来的、已有的都不改
  take('BPT', 2 * M);
  expect(s.detail('V', [d('BPT', '三', 2 * M), d('BPT', '别的', 2 * M)])).toEqual([]);
  expect(cards()).toEqual([null, '二', '三']);
  expect([...s.lines()][3]![7]).toBe(1);
  // 细节那边先换了新的一条，开头碰巧一样：不能补到旧的上
  const next = d('B', '新一', 9 * M);
  expect(s.detail('V', [next])).toEqual([next]);
  take('B', 9 * M + 5);
  expect(s.detail('V', [next])).toEqual([]);
  // 旧的结束后才到的，照样补到旧的上
  take('BP', 10 * M);
  expect(cards()).toEqual([null, '二', '三', '新一', null]);
  expect(s.totals('V')).toEqual({ sources: 1, series: 2, items: 5 });
});

it('序列结束后重新评分一次；结束后又补上细节的也重新评分', () => {
  const s = new ResearchStore(':memory:', ['result', 'cards']);
  s.take('V', [{ code: 'a', seq: [['B'], ['P']], live: true }], 1);
  s.setNames('V', { a: '甲' });
  const score = () => s.toScore(10).map((x) => (s.saveScores([{ id: x.id, count: x.items.length, scores: [] }]), [x.id, x.closed]));
  const detail = () => s.detail('V', [{ code: 'a', road: ['B', 'P'], index: 2, values: [null, 'x'], at: 2 }]);
  expect(score()).toEqual([[1, false]]);
  expect(score()).toEqual([]);
  s.take('V', [{ code: 'a', seq: [], live: true }], 3);
  expect(score()).toEqual([[1, true]]);
  expect(detail()).toEqual([]);
  expect(score()).toEqual([[1, true]]);
  detail(); // 已经有了，不用重算
  expect(score()).toEqual([]);
});
