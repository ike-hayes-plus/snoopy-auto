// 计算「回测」：逐局重放库「策略」（与实盘同一份代码），按派彩规则结算，模拟资金变化；不点击、不写投注记录
// 试运行时把“限时”调长。每局结果写入数据集「回测」（run 区分每次回测），
// 可在数据集的“统计”里按 run 筛选、数值选 net 看累计曲线
// 变量（可不建）：
//   回测数据：'模拟'（默认，按牌靴随机发牌，可复现）或数据集名，如 '开奖'（由「百家乐」包的开奖记录写入；有 shoe 与 cards 时按牌靴计算胜率）
//   回测靴数（模拟，默认 20）、回测种子（模拟，默认 1）、回测本金（默认 10000）
//   以及库「策略」读取的变量：凯利倍数、单注上限、固定注码
const num = (x, d) => (x === undefined || x === '' || !Number.isFinite(Number(x)) ? d : Number(x));
const source = vars.回测数据 || '模拟';
const start = num(vars.回测本金, 10000);

let rounds;
if (source === '模拟') {
  const prob = lib('胜率');
  const shoes = num(vars.回测靴数, 20);
  const seed = num(vars.回测种子, 1);
  rounds = [];
  for (let s = 0; s < shoes; s++) prob.dealShoe(lib('策略').OPTIONS.decks, seed + s).forEach((r, i) => rounds.push({ id: `${s + 1}-${i + 1}`, shoe: s + 1, ...r }));
} else {
  rounds = await dataset(source).list({ limit: 5000 });
  if (!rounds.length) return skip(`数据集「${source}」没有记录`);
}

const strategy = lib('策略');
const rules = lib('派彩规则');
const o = strategy.options(vars);
const minChip = Math.min(...o.chips);
let bankroll = start;
let shoe;
let results = [];
let cards = [];
const bets = [];
for (const r of rounds) {
  if (r.shoe !== shoe) {
    shoe = r.shoe;
    results = [];
    cards = [];
  }
  const t = { round: r.id, phase: 'betting', countdown: null, results, totals: r.totals || { B: 0, P: 0, T: 0 }, balance: bankroll, cards, outcome: null };
  const d = strategy.decide(t, o);
  if (d.act) {
    const net = rules.settle(d, r);
    bankroll += net;
    bets.push({ round: r.id, area: d.area, amount: d.amount, net, bankroll, ev: d.ev });
  }
  results = [...results, r.result];
  cards = cards.concat(r.cards || []);
  if (bankroll < minChip) break;
}

const run = new Date().toISOString().slice(0, 19).replace('T', ' ');
const out = dataset('回测');
for (const b of bets) await out.add({ run, ...b });
const summary = lib('统计').summary(bets);
log(`回测 ${run}：${rounds.length} 局，下注 ${summary.count} 次，净输赢 ${summary.net}，本金 ${start} → ${bankroll}`);
return { run, source, rounds: rounds.length, start, end: bankroll, ...summary };
