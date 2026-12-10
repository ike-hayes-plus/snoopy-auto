// 计算「下注决策」：检查阶段、倒计时与风控 → 库「下注」决策（所选策略 + 规则 + 注码）→ 写投注记录 → 返回点击计划
// 流程：子流程「每局下注」里，等到可下注时运行，存为 decision，下一步“执行点击计划”（受观察模式控制）。
// 观察模式就是纸面下注：照常决策、写记录、开奖后结算，只是不点击；记录里的 mode 为“纸面”。
// 每笔记录都带上当时的策略、参数和注码设置；决策在本局只做一次，下注截止之后改的变量从下一局开始生效。
const bet = lib('下注');
const s = bet.settings(vars);
const t = lib('台桌').read(data);
if (!t) return skip('没有台桌数据');
if (t.phase !== 'betting') return skip('不在下注阶段');
if (t.countdown !== null && t.countdown < s.minCountdown) return skip(`剩余 ${t.countdown.toFixed(1)} 秒，来不及下注`);
if (data.风控?.暂停) return skip(`风控暂停：${data.风控.原因}`);

const records = dataset('投注');
const id = `${account || '默认'}:${t.table}:${t.round}`;
if (await records.get(id)) return skip('本局已有投注记录');

// 连续几局没下注（保活注用）：换了 seat（重新进桌）从 0 数起，同一局只数一次
const prog = data.下注进度;
const since = prog && prog.seat === t.seat ? prog.since + (prog.round === t.round ? 0 : 1) : 0;

const d = bet.decide(t, s, { observing, sinceLastBet: since });
const mode = observing ? '纸面' : '实盘';
await set('下注进度', { seat: t.seat, round: t.round, since: d.act ? 0 : since });
await set('下注', {
  局: t.index ?? t.round,
  模式: mode,
  策略: s.strategy,
  决策: d.act ? d.bets.map((b) => `${b.name} ${b.amount}`).join('、') : '不下注',
  理由: d.reason,
});
if (!d.act) return d;

const sum = bet.totals(d.bets, s.rules);
await records.add({
  id,
  account,
  table: t.table,
  round: t.round,
  shoe: t.shoe,
  index: t.index,
  mode,
  strategy: s.strategy,
  params: s.params,
  sizing: s.sizing === 'fixed' ? `固定 ${s.fixed}` : `凯利 × ${s.kellyScale}`,
  bankroll: s.bankroll,
  rebateRate: s.rules.rebate,
  bets: d.bets.map((b) => ({ area: b.area, kind: b.kind, amount: b.amount, p: b.p, b: b.b, ev: b.ev, game: b.game, variance: b.variance })),
  amount: sum.amount,
  ev: sum.ev,
  variance: sum.variance,
  rebateEv: sum.rebate,
  balanceBefore: t.balance,
});
return decide({ plan: bet.plan(d.bets, s), bets: d.bets.map((b) => ({ area: b.area, amount: b.amount })), reason: d.reason });
