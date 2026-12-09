// 场景示例：开奖后结算（记录开奖结果，按派彩规则补上本局投注的输赢）。只是示例，按自己的规则改
// 流程：等待数据更新 table（或条件“data.table.status == result”）→ 运行计算脚本
const t = lib('台桌适配').read(data);
if (!t || !t.outcome) return skip('还没有开奖结果');

// 开奖记录（统计、回测用；靴号与开出的牌供回测按牌靴计算），同一局只记一次
const draws = dataset('开奖');
if (!(await draws.get(t.round))) await draws.add({ id: t.round, shoe: t.shoe, ...t.outcome, totals: t.totals });

const bets = dataset('投注');
const id = `${account || '默认'}:${t.round}`;
const bet = await bets.get(id);
if (!bet) return skip('本局没有投注');
if (bet.result) return skip('本局已结算');
const net = lib('派彩规则').settle(bet, t.outcome);
const result = net > 0 ? 'win' : net < 0 ? 'loss' : 'push';
await bets.update(id, { result, net, outcome: t.outcome.result });
log(`第 ${t.round} 局开${{ B: '庄', P: '闲', T: '和' }[t.outcome.result]}，${bet.observing ? '（观察）' : ''}${net >= 0 ? '+' : ''}${net}`);
return { round: t.round, result, net };
