/**
 * 内置包的对照测试：在与计算进程相同的运行时中执行包里的脚本代码本身。
 */
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { DatasetStore } from '../electron/datasets';
import { loadBuiltins } from '../electron/packs';
import { RuntimeData } from '../electron/runtime-data';
import { composeConfig } from '../shared/packs';
import { AppConfigSchema } from '../shared/types';
import { vmCompute } from '../tests/helpers/compute-vm';

const BUILTIN = loadBuiltins();
const SCRIPTS = BUILTIN.packs.flatMap((p) => p.scripts);
const LIBS = Object.fromEntries(SCRIPTS.filter((t) => t.timing === 'library').map((t) => [t.name, t.code]));
const code = (name: string) => SCRIPTS.find((t) => t.name === name)!.code;

async function env(vars: Record<string, string> = {}) {
  const data = new RuntimeData();
  const datasets = new DatasetStore(await mkdtemp(join(tmpdir(), 'snoopy-tpl-')));
  const logs: string[] = [];
  const run = vmCompute({ getData: () => data, getDatasets: () => datasets, log: (_l, m) => logs.push(m) }, '甲');
  const exec = (src: string, observing = false) => run({ script: '测试', code: src, libs: LIBS, data: data.values(), vars, observing });
  return { data, datasets, logs, exec };
}

type Odds = { B: number; P: number; T: number; PP: number; bankerSix: number };

/** 在运行时里调用库函数 */
async function call<T = unknown>(expr: string): Promise<T> {
  return (await env()).exec(`return ${expr};`) as Promise<T>;
}

describe('胜率', () => {
  it('8 副牌整靴与公开数值一致：庄 0.458597、闲 0.446247、和 0.095156；对子 0.074699；庄 6 点赢 0.053864', async () => {
    const p = await call<Odds>("lib('胜率').exact()");
    expect(p.B).toBeCloseTo(0.458597, 6);
    expect(p.P).toBeCloseTo(0.446247, 6);
    expect(p.T).toBeCloseTo(0.095156, 6);
    expect(p.B + p.P + p.T).toBeCloseTo(1, 9);
    expect(p.PP).toBeCloseTo(0.074699, 6);
    expect(p.bankerSix).toBeCloseTo(0.053864, 6);
  });

  it('牌靴组成决定结果：全是 10 点牌必和；扣牌后概率随之变化；不足 6 张、牌已发完、牌面不认识时报错', async () => {
    const tens = await call<Record<string, number>>("lib('胜率').exact([0,0,0,0,0,0,0,0,0,4,4,4,4])");
    expect(tens).toMatchObject({ B: 0, P: 0, T: 1 });
    const less9 = await call<Record<string, number>>("lib('胜率').exact(lib('胜率').remove(lib('胜率').shoe(8), Array(30).fill('9')))");
    expect(less9.B).toBeLessThan(0.4586);
    await expect(call("lib('胜率').exact([1,1,1,1,0,0,0,0,0,0,0,0,0])")).rejects.toThrow(/不足 6 张/);
    await expect(call("lib('胜率').remove([0,0,0,0,0,0,0,0,0,0,0,0,1], ['A'])")).rejects.toThrow(/已经没有 A/);
    await expect(call("lib('胜率').remove(lib('胜率').shoe(1), ['X'])")).rejects.toThrow(/无法识别的牌：X/);
    expect(await call("lib('胜率').remove(lib('胜率').shoe(1), ['A', 1, 'k', 'T', '10'])")).toEqual([2, 4, 4, 4, 4, 4, 4, 4, 4, 2, 4, 4, 3]);
  });

  it('蒙特卡洛结果可复现，且与精确值相差在抽样误差内', async () => {
    const a = await call<Odds>("lib('胜率').simulate(lib('胜率').shoe(8), 20000, 7)");
    expect(await call("lib('胜率').simulate(lib('胜率').shoe(8), 20000, 7)")).toEqual(a);
    expect(Math.abs(a.B - 0.458597)).toBeLessThan(0.01);
    expect(Math.abs(a.T - 0.095156)).toBeLessThan(0.01);
  });
});

describe('派彩规则与凯利', () => {
  it('结算：庄抽佣、开和退回、免佣庄 6 点赔一半、对子', async () => {
    const settle = (bet: string, outcome: string, rules = "lib('派彩规则').RULES") => call(`lib('派彩规则').settle(${bet}, ${outcome}, ${rules})`);
    expect(await settle("{ area: 'B', amount: 100 }", "'B'")).toBe(95);
    expect(await settle("{ area: 'B', amount: 100 }", "'T'")).toBe(0);
    expect(await settle("{ area: 'P', amount: 100 }", "'B'")).toBe(-100);
    expect(await settle("{ area: 'T', amount: 10 }", "'T'")).toBe(80);
    expect(await settle("{ area: 'PP', amount: 10 }", "{ result: 'B', playerPair: true }")).toBe(110);
    const free = "{ ...lib('派彩规则').RULES, noCommission: true }";
    expect(await settle("{ area: 'B', amount: 100 }", "{ result: 'B', bankerPoint: 6 }", free)).toBe(50);
    expect(await settle("{ area: 'B', amount: 100 }", "{ result: 'B', bankerPoint: 7 }", free)).toBe(100);
  });

  it('期望：庄 -1.06%、闲 -1.24%、和 -14.36%、免佣庄 -1.46%（8 副牌）', async () => {
    const ev = (area: string, rules = '') => call<{ ev: number }>(`lib('派彩规则').bet('${area}', lib('胜率').exact()${rules})`).then((r) => r.ev);
    expect(await ev('B')).toBeCloseTo(-0.010579, 5);
    expect(await ev('P')).toBeCloseTo(-0.012351, 5);
    expect(await ev('T')).toBeCloseTo(-0.143596, 5);
    expect(await ev('B', ", { ...lib('派彩规则').RULES, noCommission: true }")).toBeCloseTo(-0.014581, 5);
  });

  it('凯利：含退回的公式；期望为负时为 0；按倍数与上限给出金额', async () => {
    expect(await call("lib('凯利').fraction({ p: 0.6, q: 0.4, b: 1 })")).toBeCloseTo(0.2, 12);
    expect(await call("lib('凯利').fraction({ p: 0.45, q: 0.35, b: 1 })")).toBeCloseTo(0.125, 12); // 有 20% 退回
    expect(await call("lib('凯利').fraction(lib('派彩规则').bet('B', lib('胜率').exact()))")).toBe(0);
    expect(await call("lib('凯利').stake({ p: 0.6, q: 0.4, b: 1, bankroll: 1000 })")).toBeCloseTo(100, 9); // 半凯利
    expect(await call("lib('凯利').stake({ p: 0.6, q: 0.4, b: 1, bankroll: 1000, scale: 1, max: 150 })")).toBe(150);
  });
});

describe('筹码', () => {
  it('取筹码能凑出的相近金额：一样近取小的；不超过上限；只往下取', async () => {
    const round = (args: string) => call(`lib('筹码').round(${args})`);
    expect(await round('237, [10, 50, 100]')).toEqual({ amount: 240, diff: 3 });
    expect(await round('234, [10, 50, 100]')).toEqual({ amount: 230, diff: -4 });
    expect(await round('235, [10, 50, 100]')).toEqual({ amount: 230, diff: -5 });
    expect(await round('3, [10]')).toEqual({ amount: 0, diff: -3 });
    expect(await round('6, [10]')).toEqual({ amount: 10, diff: 4 });
    expect(await round('95, [50, 100], { max: 80 }')).toEqual({ amount: 50, diff: -45 });
    expect(await round("237, [10, 50], { mode: 'down' }")).toEqual({ amount: 230, diff: -7 });
    expect(await round('30, [20, 50]')).toEqual({ amount: 20, diff: -10 }); // 30 凑不出，20 与 40 一样近
    expect(await round('10000007, [10, 100]')).toEqual({ amount: 10000010, diff: 3 }); // 金额很大时不逐一枚举
  });

  it('用最少的筹码拆分（不是简单的从大到小）；凑不出报错；生成点击计划（每项不超过 50 次）', async () => {
    expect(await call("lib('筹码').split(40, [25, 20, 5])")).toEqual([{ chip: 20, count: 2 }]);
    expect(await call("lib('筹码').split(380, [10, 50, 100])")).toEqual([
      { chip: 100, count: 3 },
      { chip: 50, count: 1 },
      { chip: 10, count: 3 },
    ]);
    await expect(call("lib('筹码').split(30, [20, 50])")).rejects.toThrow(/凑不出 30/);
    expect(await call("lib('筹码').plan([{ area: '庄', amount: 160 }, { area: '和', amount: 10 }], [10, 50, 100])")).toEqual([
      { click: '筹码100' },
      { click: '庄', times: 1 },
      { click: '筹码50' },
      { click: '庄', times: 1 },
      { click: '筹码10' },
      { click: '庄', times: 1 },
      { click: '筹码10' },
      { click: '和', times: 1 },
    ]);
    expect(await call("lib('筹码').plan([{ area: '闲', amount: 1200 }], [10], { chipName: (c) => 'chip-' + c })")).toEqual([
      { click: 'chip-10' },
      { click: '闲', times: 50 },
      { click: '闲', times: 50 },
      { click: '闲', times: 20 },
    ]);
  });
});

describe('路单', () => {
  it('大路：同方往下、和局记在前一格、开头的和局单独计数', async () => {
    const big = await call<{ columns: { side: string; ties: number }[][]; leadingTies: number }>("lib('路单').bigRoad(['T','B','B','T','T','P','B'])");
    expect(big.leadingTies).toBe(1);
    expect(big.columns.map((c) => c.map((x) => `${x.side}${x.ties || ''}`))).toEqual([['B', 'B2'], ['P'], ['B']]);
    await expect(call("lib('路单').bigRoad(['X'])")).rejects.toThrow(/无法识别的结果：X/);
  });

  it('下三路：单跳全红；BBPPPB 的大眼仔为 红 蓝 蓝；起点分别在第 2、3、4 列', async () => {
    const r = await call<Record<string, string[]>>("lib('路单').roads(['B','P','B','P','B','P'])");
    expect(r.bigEye).toEqual(['red', 'red', 'red', 'red']);
    expect(r.small).toEqual(['red', 'red', 'red']);
    expect(r.cockroach).toEqual(['red', 'red']);
    expect((await call<Record<string, string[]>>("lib('路单').roads(['B','B','P','P','P','B'])")).bigEye).toEqual(['red', 'blue', 'blue']);
    // 直落：往前一列比当前行短两格以上为红
    expect((await call<Record<string, string[]>>("lib('路单').roads(['B','P','P','P','P'])")).bigEye).toEqual(['blue', 'red', 'red']);
  });

  it('问路：下一局开庄或开闲时各路新增的颜色；排列成列', async () => {
    expect(await call("lib('路单').ask(['B','B','P','P','P'])")).toEqual({
      B: { bigEye: 'blue', small: null, cockroach: null },
      P: { bigEye: 'red', small: null, cockroach: null }, // 直落：往前一列只有 2 格，第 4 格为红
    });
    expect(await call("lib('路单').ask(['B','P','B','P'])")).toEqual({
      B: { bigEye: 'red', small: 'red', cockroach: 'red' },
      P: { bigEye: 'blue', small: 'blue', cockroach: 'blue' },
    });
    expect(await call("lib('路单').toColumns(['red','red','blue','red'])")).toEqual([['red', 'red'], ['blue'], ['red']]);
  });
});

describe('形态', () => {
  it('连开、跟龙、斩龙、单跳、形态匹配、跟庄跟闲、计数（均忽略和局）', async () => {
    expect(await call("lib('形态').streak(['P','B','T','B','B'])")).toEqual({ side: 'B', length: 3 });
    expect(await call("lib('形态').streak(['T'])")).toBeNull();
    expect(await call("[lib('形态').dragon(['B','B','B'], 4), lib('形态').dragon(['B','B','T','B','B'], 4)]")).toEqual([null, 'B']);
    expect(await call("lib('形态').cutDragon(Array(6).fill('P'))")).toBe('B');
    expect(await call("[lib('形态').pingpong(['B','P','T','B','P']), lib('形态').pingpong(['B','P','P','B'])]")).toEqual(['B', null]);
    expect(await call("lib('形态').pattern(['P','B','B','P'], [{ when: 'BBB', bet: 'P' }, { when: 'BBP', bet: 'B' }])")).toEqual({ bet: 'B', when: 'BBP' });
    expect(await call("[lib('形态').crowd({ B: 1300, P: 1000 }, { minRatio: 1.3 }), lib('形态').crowd({ B: 1200, P: 1000 }, { minRatio: 1.3 }), lib('形态').crowd({ B: 500, P: 1000 }, { follow: false })]")).toEqual(['B', null, 'B']);
    expect(await call("lib('形态').count(['B','P','T','B','B'], 4)")).toEqual({ B: 2, P: 1, T: 1 });
  });
});

describe('下注决策与投注结算（台桌 → 选边 → 凯利 → 筹码 → 记录 → 结算）', () => {
  const table = (extra: object = {}) => ({
    roundId: 'r1',
    status: 'betting',
    endsAt: Date.now() + 20_000,
    history: ['P', 'B', 'B', 'B', 'B'],
    bets: { banker: 100, player: 100 },
    balance: 5000,
    cards: [],
    ...extra,
  });

  it('整靴期望为负：凯利为 0，不下注', async () => {
    const e = await env();
    e.data.set('table', table());
    expect(await e.exec(code('下注决策'))).toEqual({ act: false, reason: expect.stringMatching(/^投庄，胜率 45\.86%，期望 -1\.06%，建议金额 0\.0，不到最小筹码$/) });
  });

  it('固定注码：生成点击计划并记录；同一局不重复；开奖后结算', async () => {
    const e = await env({ 固定注码: '237' });
    e.data.set('table', table());
    const d = await e.exec(code('下注决策'), true);
    expect(d).toMatchObject({ act: true, area: 'B', amount: 240, plan: [{ click: '筹码100' }, { click: '庄', times: 2 }, { click: '筹码10' }, { click: '庄', times: 4 }] });
    expect(e.datasets.get('投注', '甲:r1')?.row).toMatchObject({ area: 'B', amount: 240, want: 237, observing: true, account: '甲' });
    expect(await e.exec(code('下注决策'))).toEqual({ act: false, reason: '本局已有投注记录' });

    expect(await e.exec(code('投注结算'))).toEqual({ act: false, reason: '还没有开奖结果' });
    e.data.set('table', table({ status: 'result', result: 'banker', bankerPoint: 7 }));
    expect(await e.exec(code('投注结算'))).toEqual({ round: 'r1', result: 'win', net: 228 });
    expect(e.datasets.get('投注', '甲:r1')?.row).toMatchObject({ result: 'win', net: 228, outcome: 'B' });
    expect(await e.exec(code('投注结算'))).toEqual({ act: false, reason: '本局已结算' });
    expect(e.logs).toContain('[计算「测试」] 第 r1 局开庄，（观察）+228');
  });

  it('不在下注阶段、倒计时不足、没有信号、余额不足时不下注', async () => {
    const e = await env({ 固定注码: '100' });
    e.data.set('table', table({ status: 'dealing' }));
    expect(await e.exec(code('下注决策'))).toMatchObject({ act: false, reason: '不在下注阶段' });
    e.data.set('table', table({ endsAt: Date.now() + 1000 }));
    expect(await e.exec(code('下注决策'))).toMatchObject({ act: false, reason: expect.stringMatching(/来不及下注/) });
    e.data.set('table', table({ history: ['B', 'B', 'P'] }));
    expect(await e.exec(code('下注决策'))).toMatchObject({ act: false, reason: '没有信号' });
    e.data.set('table', table({ balance: 5 }));
    expect(await e.exec(code('下注决策'))).toMatchObject({ act: false, reason: expect.stringMatching(/不到最小筹码/) });
  });
});

describe('统计与回测', () => {
  it('汇总：胜率不含退回、投注额、回报率、最大回撤、最长连赢连输；未结算的跳过', async () => {
    const records = [
      { amount: 100, net: 95 },
      { amount: 100, net: -100 },
      { amount: 100, net: -100 },
      { amount: 100, net: 0 },
      { amount: 100 },
      { amount: 200, net: 190 },
      { amount: 100, net: 95 },
    ];
    expect(await call(`lib('统计').summary(${JSON.stringify(records)})`)).toEqual({
      count: 6,
      wins: 3,
      losses: 2,
      pushes: 1,
      winRate: 60,
      turnover: 700,
      net: 180,
      roi: 25.71,
      peak: 180,
      maxDrawdown: 200,
      longestWin: 2,
      longestLoss: 2,
    });
    expect(await call("lib('统计').summary([])")).toMatchObject({ count: 0, winRate: null, roi: null });
  });

  it('按牌靴发牌：可复现，发到切牌位置；每局牌数与补牌规则一致；大量局数的频率接近精确值', async () => {
    const shoe = await call<{ result: string; cards: string[]; bankerPoint: number }[]>("lib('胜率').dealShoe(8, 3)");
    expect(await call("lib('胜率').dealShoe(8, 3)")).toEqual(shoe);
    const used = shoe.reduce((n, r) => n + r.cards.length, 0);
    // 剩余不少于 14 张时才开新的一局，最后一局最多发 6 张
    expect(416 - used).toBeGreaterThanOrEqual(14 - 6);
    expect(416 - used).toBeLessThan(14);
    expect(shoe.every((r) => r.cards.length >= 4 && r.cards.length <= 6)).toBe(true);
    const freq = await call<Record<string, number>>(
      "(() => { const c = { B: 0, P: 0, T: 0 }; let n = 0; for (let s = 1; s <= 60; s++) for (const r of lib('胜率').dealShoe(8, s)) { c[r.result]++; n++; } return { B: c.B / n, T: c.T / n }; })()",
    );
    expect(Math.abs(freq.B! - 0.4586)).toBeLessThan(0.02);
    expect(Math.abs(freq.T! - 0.0952)).toBeLessThan(0.015);
  });

  it('回测：模拟发牌逐局重放策略并结算，写入数据集「回测」；结果可复现', async () => {
    const e = await env({ 回测靴数: '3', 回测种子: '5', 固定注码: '100' });
    const a = (await e.exec(code('回测'))) as Record<'count' | 'net' | 'end' | 'run', number>;
    expect(a).toMatchObject({ source: '模拟', start: 10000 });
    expect(a.count).toBeGreaterThan(10);
    expect(a.end).toBe(10000 + a.net);
    const rows = e.datasets.rows('回测', 5000).map((r) => r.row);
    expect(rows).toHaveLength(a.count);
    expect(rows.every((r) => r.amount === 100 && r.run === a.run)).toBe(true);
    expect(rows.at(-1)!.bankroll).toBe(a.end);
    const b = (await e.exec(code('回测'))) as Record<'run', number>;
    expect({ ...b, run: '' }).toEqual({ ...a, run: '' });
  }, 60_000);

  it('回测：用数据集中的开奖记录；没有记录时不执行', async () => {
    const e = await env({ 回测数据: '开奖', 固定注码: '50' });
    expect(await e.exec(code('回测'))).toEqual({ act: false, reason: '数据集「开奖」没有记录' });
    ['B', 'B', 'B', 'B', 'P', 'T', 'P'].forEach((result, i) => e.datasets.add('开奖', { id: `r${i}`, shoe: 1, result, bankerPoint: 7 }));
    // 长龙 4 局后跟庄：第 5 局开闲 -50；之后不再有信号
    expect(await e.exec(code('回测'))).toMatchObject({ rounds: 7, count: 1, net: -50, end: 9950 });
  });
});

describe('内置包', () => {
  it('都符合包的格式；一起引用时没有合成问题；每个库都能加载', async () => {
    expect(BUILTIN.issues).toEqual([]);
    expect(BUILTIN.packs.map((p) => p.id)).toEqual(['baccarat', 'baccarat-bet', 'baccarat-vendor']);
    const scheme = AppConfigSchema.parse({ packs: BUILTIN.packs.map((p) => ({ id: p.id })), variables: [{ id: 'v', name: '副数', value: '8' }] });
    const comp = composeConfig(scheme, BUILTIN.packs.map((pack) => ({ pack, builtin: true, revision: 0 })));
    expect(comp.issues).toEqual([]);
    expect(comp.config.flows.find((f) => f.id === 'baccarat-vendor:watch')?.steps[1]).toMatchObject({ type: 'compute', scriptId: 'baccarat:record' });
    for (const name of Object.keys(LIBS)) expect(await call(`typeof lib(${JSON.stringify(name)})`)).toBe('object');
  });
});

type Dealt = { result: string; cards: string[]; bankerPoint: number; playerPair: boolean; bankerPair: boolean };

describe('牌靴与开奖记录', () => {
  it('每局校验：按规则发出的牌都对得上；结果、点数、对子、张数不符时给出原因', async () => {
    const dealt = await call<Dealt[]>("lib('胜率').dealShoe(8, 3)");
    const problems = await call<(string | null)[]>(`${JSON.stringify(dealt)}.map((r) => lib('牌靴').check(r.cards, r))`);
    expect(problems.every((p) => p === null)).toBe(true);
    const r = dealt[0]!;
    const wrong = { ...r, result: r.result === 'B' ? 'P' : 'B' };
    expect(await call(`lib('牌靴').check(${JSON.stringify(r.cards)}, ${JSON.stringify(wrong)})`)).toMatch(/开奖为/);
    expect(await call(`lib('牌靴').check(${JSON.stringify(r.cards)}, ${JSON.stringify({ ...r, playerPair: !r.playerPair })})`)).toBe('闲对与牌面不符');
    expect(await call(`lib('牌靴').check(['A','2','3'], { result: 'B' })`)).toMatch(/应为 4–6 张/);
    expect(await call(`lib('牌靴').check(['9','A','K','A','5'], { result: 'P' })`)).toBe('按规则应发 4 张，实际 5 张');
  });

  it('开奖记录：按 桌号:局号 只记一次；本靴统计（看到的牌、跳过与不完整的局、校验）；接着看到下一靴第 1 局时上一靴记为看完；算出下一局的期望', async () => {
    const e = await env({ 副数: '8' });
    const dealt = await call<Dealt[]>("lib('胜率').dealShoe(8, 3)");
    let cards: string[] = [];
    const feed = (k: number, extra: object = {}, r = dealt[k]!) => {
      cards = cards.concat(r.cards);
      e.data.set('table', {
        tableId: 'T1',
        tableName: '1 号桌',
        roundId: `r${k}`,
        index: k + 1,
        shoe: 's1',
        seat: 'a',
        status: 'result',
        result: r.result,
        bankerPoint: r.bankerPoint,
        playerPair: r.playerPair,
        bankerPair: r.bankerPair,
        roundCards: r.cards,
        cards,
        ...extra,
      });
    };
    feed(0);
    const first = (await e.exec(code('开奖记录'))) as Record<string, unknown>;
    expect(first).toMatchObject({ 桌: '1 号桌', 靴: 's1', 局: 1, 剩余: 416 - dealt[0]!.cards.length, 完整: true, 校验: true });
    expect(Object.keys(first.期望 as object)).toEqual(['庄', '闲', '和', '庄对', '闲对']);
    expect(e.data.get('百家乐')?.value).toEqual(first);
    // 同一局再跑一次（例如另一个平台也看到了）：不重复记录
    await e.exec(code('开奖记录'));
    expect(e.datasets.rows('开奖', 100).map((r) => r.id)).toEqual(['T1:r0']);

    feed(1);
    await e.exec(code('开奖记录'));
    cards = cards.concat(dealt[2]!.cards); // 第 3 局没看到
    feed(3);
    await e.exec(code('开奖记录'));
    const stat = e.datasets.get('牌靴', 'T1:s1')!.row;
    expect(stat).toMatchObject({ rounds: 3, missed: 1, firstIndex: 1, maxIndex: 4, complete: false, ended: false, bad: 0 });
    expect(stat.seen).toBe([0, 1, 3].reduce((n, k) => n + dealt[k]!.cards.length, 0));

    // 牌面与开奖对不上：记下原因，本靴不再按牌面计算期望
    feed(4, { result: dealt[4]!.result === 'B' ? 'P' : 'B' });
    const bad = (await e.exec(code('开奖记录'))) as Record<string, unknown>;
    expect(bad).toMatchObject({ 校验: false, 期望: '本靴牌面校验没通过，不能按牌面计算' });
    expect(e.datasets.get('牌靴', 'T1:s1')!.row).toMatchObject({ bad: 1, badSample: expect.stringMatching(/^第 5 局：/) });
    expect(e.logs.some((l) => l.includes('第 5 局牌面与开奖对不上'))).toBe(true);

    // 同一个 seat 里看到下一靴的第 1 局：上一靴记为看完（不完整，所以仍不可用于切牌深度）
    cards = [];
    feed(0, { shoe: 's2', roundId: 'n0', index: 1 }, dealt[0]);
    await e.exec(code('开奖记录'));
    expect(e.datasets.get('牌靴', 'T1:s1')!.row).toMatchObject({ ended: true, usable: false });
    expect(e.datasets.get('牌靴', 'T1:s2')!.row).toMatchObject({ rounds: 1, complete: true, ended: false });
  });

  it('期望扫描：可复现；切牌越深，每靴下注次数与期望越少', async () => {
    const run = async (vars: Record<string, string>) => (await env({ 扫描靴数: '300', 扫描种子: '2', ...vars })).exec(code('期望扫描')) as Promise<Record<string, number>>;
    const a = await run({});
    expect(await run({})).toEqual(a);
    expect(a.每靴下注次数).toBeGreaterThan(1);
    expect(a.每靴期望).toBeGreaterThan(0);
    const deep = await run({ 切牌剩余: '60' });
    expect(deep.每靴下注次数).toBeLessThan(a.每靴下注次数!);
    expect(deep.每靴期望).toBeLessThan(a.每靴期望!);
  }, 60_000);
});
