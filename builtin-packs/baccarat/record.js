// 计算「开奖记录」：开奖后记录本局（数据集「开奖」）、更新本靴统计（数据集「牌靴」），并算出下一局五个投注区的期望（运行数据「百家乐」）。
// 流程：等待 table 开奖（条件“data.table.status 等于 result”）→ 运行计算脚本「开奖记录」
// 数据集「开奖」「牌靴」归「百家乐」包所有：引用这个包的方案共用，同一局从两个平台各看到一次也只留一条（先查再写）
// 变量（包里声明）：副数、和赔率、对子赔率、返水
const tbl = lib('台桌');
const t = tbl.read(data);
if (!t || !t.outcome) return skip('还没有开奖结果');
if (t.round === null || t.round === undefined) return skip('台桌数据没有局号');

const decks = Number(vars.副数) || 8;
const shoes = lib('牌靴');
const key = tbl.roundKey(t);
const draws = dataset('开奖');
const known = await draws.get(key);
if (!known) {
  const problem = shoes.check(t.outcome.cards, t.outcome);
  if (problem) warn(`第 ${t.index ?? t.round} 局牌面与开奖对不上：${problem}`);
  await draws.add({ id: key, table: t.table, round: t.round, shoe: t.shoe, index: t.index, ...t.outcome, totals: t.totals, partial: t.partial, ...(problem ? { bad: problem } : {}) });

  // 本靴统计
  const stats = dataset('牌靴');
  const sk = tbl.shoeKey(t);
  const prev = await stats.get(sk);
  const next = shoes.add(prev ?? shoes.empty(t, decks), t, problem);
  if (prev) await stats.update(sk, next);
  else await stats.add(next);

  // 上一靴的最后一局也看到了：同一个 seat 里接着看到了下一靴的第 1 局
  const last = data.牌靴进度;
  if (last && last.shoe !== sk && last.seat === t.seat && t.seat !== null && t.index === 1) {
    const before = await stats.get(last.shoe);
    if (before && !before.ended) await stats.update(last.shoe, shoes.end(before));
  }
  set('牌靴进度', { shoe: sk, seat: t.seat });
}

// 下一局的期望：只扣掉本靴看到的牌，其余（烧牌、切牌线后、漏看的局）都算未知牌
const stat = await dataset('牌靴').get(tbl.shoeKey(t));
const remaining = decks * 52 - t.cards.length;
const pct = (x) => Math.round(x * 10000) / 100;
let ev = null;
let note = '';
if (!t.verified || stat?.bad) note = '本靴牌面校验没通过，不能按牌面计算';
else if (t.caps.cards === false) note = '厂商不提供牌面';
else {
  try {
    const prob = lib('胜率');
    const rules = lib('派彩规则');
    const e = rules.evs(prob.exact(prob.remove(prob.shoe(decks), t.cards)), rules.rules(vars));
    ev = { 庄: pct(e.B), 闲: pct(e.P), 和: pct(e.T), 庄对: pct(e.BP), 闲对: pct(e.PP) };
  } catch (e) {
    note = e.message;
  }
}
const summary = {
  桌: t.tableName,
  靴: t.shoe,
  局: t.index,
  剩余: remaining,
  完整: !!stat?.complete,
  校验: t.verified && !stat?.bad,
  期望: ev ?? note,
};
set('百家乐', summary);
return summary;
