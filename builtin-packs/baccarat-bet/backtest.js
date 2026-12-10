// 计算「回测」：逐局重放库「下注」（与实盘同一份决策代码：同一个策略、同样的规则和注码），按派彩规则结算，模拟资金变化。
// 不点击、不写投注记录。每局下注写入数据集「回测」（run 区分每次回测），在数据集的“统计”里按 run 筛选、数值选 net 看累计曲线。
// 试运行时把“限时”调长：按期望计算时，20 靴约需几秒。
//
// 变量：
//   回测数据    '模拟'（默认，按牌靴随机发牌，可复现）或数据集名，如 '开奖'（「开奖记录」写入，有 shoe 与 cards）
//   回测靴数、回测种子（模拟用）
//   以及「百家乐」包的 副数、切牌剩余、烧牌、漏局比例（模拟用，按平台的实际值填）、和赔率、对子赔率、返水，
//   和「下注」的所有设置（投注策略、注码方式、凯利倍数、专用本金 = 起始资金……）
// 凯利按当前资金算（复利）；娱乐注（期望为负的选边）在回测里照常下，便于对照。
const num = (x, d) => (x === undefined || x === '' || !Number.isFinite(Number(x)) ? d : Number(x));
const bet = lib('下注');
const pay = lib('派彩规则');
const s = bet.settings(vars);
const source = vars.回测数据 || '模拟';
const start = s.bankroll;

let rounds;
let missRate = 0;
if (source === '模拟') {
  const prob = lib('胜率');
  const shoes = Math.max(1, Math.round(num(vars.回测靴数, 20)));
  const seed = Math.round(num(vars.回测种子, 1));
  const cut = num(vars.切牌剩余, 14);
  const burn = num(vars.烧牌, 0);
  missRate = Math.min(Math.max(num(vars.漏局比例, 0), 0), 1);
  rounds = [];
  for (let k = 0; k < shoes; k++) prob.dealShoe(s.decks, seed + k, cut, burn).forEach((r, i) => rounds.push({ id: `${k + 1}-${i + 1}`, shoe: k + 1, index: i + 1, ...r }));
} else {
  rounds = await dataset(source).list({ limit: 5000 });
  if (!rounds.length) return skip(`数据集「${source}」没有记录`);
}

const random = lib('胜率').rng(num(vars.回测种子, 1) * 7919 + 3);
let bankroll = start;
let shoe;
let results = [];
let cards = [];
let since = 0;
let expected = 0;
let variance = 0;
let rebates = 0;
const shoesWithBet = new Set();
const out = [];
for (const r of rounds) {
  if (r.shoe !== shoe) {
    shoe = r.shoe;
    results = [];
    cards = [];
    since = 0;
  }
  // 漏看：不在桌上，不下注，这局的牌和结果也看不到
  if (missRate && random() < missRate) continue;
  const t = { table: '回测', round: r.id, index: r.index ?? null, shoe, seat: shoe, phase: 'betting', countdown: null, results, totals: r.totals || { B: 0, P: 0, T: 0 }, balance: bankroll, cards, outcome: null, partial: false, verified: true, caps: {} };
  const d = bet.decide(t, { ...s, bankroll }, { observing: true, sinceLastBet: since });
  if (d.act) {
    let net = 0;
    let rebate = 0;
    for (const b of d.bets) {
      net += pay.settle(b, r, s.rules);
      rebate += pay.rebate(b, r, s.rules);
    }
    const sum = bet.totals(d.bets, s.rules);
    expected += sum.ev;
    variance += sum.variance;
    rebates += rebate;
    bankroll += net + rebate;
    since = 0;
    shoesWithBet.add(shoe);
    out.push({ round: r.id, shoe, areas: d.bets.map((b) => `${b.name} ${b.amount}`).join('、'), amount: sum.amount, ev: Math.round(sum.ev * 100) / 100, net: Math.round(net * 100) / 100, rebate: Math.round(rebate * 100) / 100, bankroll: Math.round(bankroll * 100) / 100 });
  } else since++;
  results = [...results, r.result];
  cards = cards.concat(r.cards || []);
  if (bankroll < Math.min(...s.chips)) break;
}

const run = new Date().toISOString().slice(0, 19).replace('T', ' ');
const ds = dataset('回测');
for (const row of out) await ds.add({ run, ...row });
const stats = lib('统计');
const summary = stats.summary(out);
const shoes = new Set(rounds.map((r) => r.shoe)).size;
const score = stats.score(out.length, expected, summary.net, variance);
log(`回测 ${run}：${shoes} 靴 ${rounds.length} 局，下注 ${summary.count} 局，期望 ${score.期望}，实际 ${summary.net}，资金 ${start} → ${Math.round(bankroll)}`);
return {
  run,
  source,
  strategy: s.strategy,
  shoes,
  rounds: rounds.length,
  start,
  end: Math.round(bankroll * 100) / 100,
  rebate: Math.round(rebates * 100) / 100,
  shoesWithoutBet: shoes - shoesWithBet.size,
  ...summary,
  ...score,
};
