// 计算「投注结算」：开奖后结算本局投注，核对平台的实际输赢，更新成绩（运行数据「下注成绩」），必要时风控暂停（运行数据「风控」）。
// 流程：子流程「每局下注」里，「开奖记录」之后运行。
//
// net 为按开奖结果算的输赢（计算盈亏，不含返水），rebate 为返水。纸面和实盘按开奖算出的是同一个数，
// 所以实盘要核对平台：厂商脚本按约定在运行数据 table 里写
//   myBets  本局平台确认的注单 { B: 金额, BP: 金额, ... }（与下单不一致或没有 → 未确认）
//   myNet   本局平台结算的输赢（不含返水；没有就不核对平台盈亏）
// 实盘的注没有得到确认 → 风控暂停；平台实际盈亏比期望低「偏差暂停线」个标准差以上（至少 30 局有平台数据）→ 风控暂停。
const t = lib('台桌').read(data);
if (!t || !t.outcome) return skip('还没有开奖结果');

const records = dataset('投注');
const id = `${account || '默认'}:${t.table}:${t.round}`;
const rec = await records.get(id);
if (!rec) return skip('本局没有投注');
if (rec.result) return skip('本局已结算');

const pay = lib('派彩规则');
const rules = { ...pay.rules(vars), rebate: rec.rebateRate || 0 };
let net = 0;
let rebate = 0;
for (const b of rec.bets) {
  net += pay.settle(b, t.outcome, rules);
  rebate += pay.rebate(b, t.outcome, rules);
}
net = Math.round(net * 100) / 100;
rebate = Math.round(rebate * 100) / 100;

const patch = { result: t.outcome.result, net, rebate };
const pause = (原因) => set('风控', { 暂停: true, 原因, 时间: Date.now() });
if (rec.mode === '实盘') {
  const mine = t.myBets && typeof t.myBets === 'object' ? t.myBets : null;
  const planned = Object.fromEntries(rec.bets.map((b) => [b.area, b.amount]));
  const keys = new Set([...Object.keys(planned), ...Object.keys(mine || {}).filter((k) => Number(mine[k]) > 0)]);
  const confirmed = !!mine && [...keys].every((k) => Number(mine[k]) === planned[k]);
  patch.confirmed = confirmed;
  patch.platformBets = mine;
  patch.platformNet = typeof t.myNet === 'number' ? t.myNet : null;
  if (!confirmed) await pause(`第 ${t.index ?? t.round} 局的注没有得到平台确认：下单 ${JSON.stringify(planned)}，平台 ${JSON.stringify(mine)}`);
}
await records.update(id, patch);

// 成绩：纸面看计算盈亏，实盘看平台盈亏（有平台数据的局）
const s = lib('下注').settings(vars);
const all = (await records.list({ limit: 5000 })).filter((r) => r.result && r.account === rec.account);
const score = lib('统计').track(all);
await set('下注成绩', score);
const real = score.实盘;
if (rec.mode === '实盘' && real.核对局数 >= 30 && real.z !== null && real.z < -s.pauseZ) {
  await pause(`平台实际盈亏比期望低 ${(-real.z).toFixed(1)} 个标准差（${real.核对局数} 局）：可能有注没下进去、赔率不对或数据有误`);
}
const where = { B: '庄', P: '闲', T: '和' }[t.outcome.result];
log(`第 ${t.index ?? t.round} 局开${where}，${rec.mode} ${net >= 0 ? '+' : ''}${net}${rebate ? `（返水 ${rebate}）` : ''}${rec.mode === '实盘' ? `，平台${patch.confirmed ? '已确认' : '未确认'}${patch.platformNet === null ? '' : ` ${patch.platformNet}`}` : ''}`);
return { round: t.round, mode: rec.mode, net, rebate, ...(rec.mode === '实盘' ? { confirmed: patch.confirmed, platformNet: patch.platformNet } : {}) };
