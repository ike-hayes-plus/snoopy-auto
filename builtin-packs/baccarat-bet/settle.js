// 计算「投注结算」：开奖后按派彩规则补上本局投注的输赢（开奖记录由「百家乐」包的「开奖记录」负责）
// 流程：等待 table 开奖 → 运行计算脚本「开奖记录」→ 运行计算脚本「投注结算」
// 注意：这里按开奖结果推算盈亏，纸面和实盘得到的是同一个数；实盘要用余额变化或平台的下注确认核对（第二期）
const t = lib('台桌').read(data);
if (!t || !t.outcome) return skip('还没有开奖结果');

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
