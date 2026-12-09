// 场景示例：百家乐下注决策（选边 → 胜率与凯利注码 → 筹码取整 → 点击计划）。只是示例，按自己的规则改
// 流程：运行计算脚本（存为 decision）→ 执行点击计划（受观察模式控制）；步骤“每个键只执行一次”可填 {{data.table.roundId}}
// 变量（可不建）：凯利倍数（默认 0.5）、单注上限、最短倒计时（秒，默认 3）、固定注码（填了就不用凯利）
// 注意：整靴时庄、闲期望都为负，凯利注码为 0，即不下注；只有牌靴组成有利时才会给出注码

// ↓ 投注区、筹码的组件名与面额，按台子修改
const AREA = { B: '庄', P: '闲' };
const CHIPS = [10, 50, 100, 500, 1000];
const chipName = (c) => `筹码${c}`;
const DECKS = 8;

const num = (x, d) => (x === undefined || x === '' || !Number.isFinite(Number(x)) ? d : Number(x));
const pct = (x) => `${(x * 100).toFixed(2)}%`;

const t = lib('台桌适配').read(data);
if (!t) return skip('没有台桌数据');
if (t.phase !== 'betting') return skip('不在下注阶段');
if (t.countdown !== null && t.countdown < num(vars.最短倒计时, 3)) return skip(`剩余 ${t.countdown.toFixed(1)} 秒，来不及下注`);

const bets = dataset('投注');
const id = `${account || '默认'}:${t.round}`;
if (await bets.get(id)) return skip('本局已有投注记录');

// 1. 选边：长龙跟龙，单跳跟跳，否则跟投注额多的一方
const sig = lib('形态');
const side = sig.dragon(t.results, 4) ?? sig.pingpong(t.results, 4) ?? sig.crowd(t.totals, { minRatio: 1.3 });
if (!side) return skip('没有信号');

// 2. 胜率（扣掉本靴已发出的牌）、期望、凯利注码
const prob = lib('胜率');
const odds = lib('派彩规则').bet(side, prob.exact(prob.remove(prob.shoe(DECKS), t.cards)));
const max = Math.min(t.balance, num(vars.单注上限, Infinity));
const want = num(vars.固定注码, 0) || lib('凯利').stake({ ...odds, bankroll: t.balance, scale: num(vars.凯利倍数, 0.5), max });
const why = `投${AREA[side]}，胜率 ${pct(odds.p)}，期望 ${pct(odds.ev)}`;

// 3. 筹码凑不出任意金额：取相近、可下的金额（不超过余额与上限）
const chips = lib('筹码');
const { amount } = chips.round(want, CHIPS, { max });
if (!amount) return skip(`${why}，建议金额 ${want.toFixed(1)}，不到最小筹码`);

// 记录在点击之前写入（观察模式也记，observing 区分），由结算脚本补上输赢
await bets.add({ id, round: t.round, account, area: side, amount, want: Math.round(want * 100) / 100, p: odds.p, ev: odds.ev, observing });
const plan = chips.plan([{ area: AREA[side], amount }], CHIPS, { chipName });
return decide({ plan, area: side, amount, reason: `${why}，下注 ${amount}` });
