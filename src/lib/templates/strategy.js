// 场景示例：下注决策（实盘）。检查阶段与倒计时 → 库「策略」决策 → 记录 → 点击计划
// 流程：运行计算脚本（存为 decision）→ 执行点击计划（受观察模式控制）；步骤“每个键只执行一次”可填 {{data.table.roundId}}
// 变量（可不建）：凯利倍数、单注上限、固定注码、最短倒计时（秒，默认 3）
// 注意：整靴时庄、闲期望都为负，凯利注码为 0，即不下注；只有牌靴组成有利时才会给出注码

// ↓ 投注区与筹码的组件名，按台子修改（筹码面额在库「策略」的 OPTIONS.chips）
const AREA = { B: '庄', P: '闲' };
const chipName = (c) => `筹码${c}`;

const minCountdown = Number(vars.最短倒计时 || 3);
const t = lib('台桌适配').read(data);
if (!t) return skip('没有台桌数据');
if (t.phase !== 'betting') return skip('不在下注阶段');
if (t.countdown !== null && t.countdown < minCountdown) return skip(`剩余 ${t.countdown.toFixed(1)} 秒，来不及下注`);

const bets = dataset('投注');
const id = `${account || '默认'}:${t.round}`;
if (await bets.get(id)) return skip('本局已有投注记录');

const strategy = lib('策略');
const o = strategy.options(vars);
const d = strategy.decide(t, o);
if (!d.act) return d;

// 记录在点击之前写入（观察模式也记，observing 区分），由结算脚本补上输赢
await bets.add({ id, round: t.round, account, area: d.area, amount: d.amount, want: d.want, p: d.p, ev: d.ev, observing });
const plan = lib('筹码').plan([{ area: AREA[d.area], amount: d.amount }], o.chips, { chipName });
return decide({ plan, area: d.area, amount: d.amount, reason: d.reason });
