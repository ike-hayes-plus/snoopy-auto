// 计算「期望扫描」：按平台的实际参数模拟很多靴，看靴尾下对子的机会有多大，作为决定做不做下注的依据（第二期的开始条件）。
// 只算庄对、闲对：庄闲和只在最后几十张牌里偶尔有千分之几的优势，机会几乎都在对子上。
// 每局开牌前按看到的牌算对子的概率（没看到的牌都算未知），期望为正就两个对子各下 1 单位，按实际开牌结算。
// 变量（包里声明，可在面板上改）：副数、切牌剩余（剩几张换靴）、烧牌（开靴烧掉、不亮出的张数）、漏局比例（0–1）、对子赔率、扫描靴数、扫描种子
// 试运行时把“限时”调长：2000 靴约需几秒
const num = (x, d) => (x === undefined || x === '' || !Number.isFinite(Number(x)) ? d : Number(x));
const decks = num(vars.副数, 8);
const cut = num(vars.切牌剩余, 14);
const burn = num(vars.烧牌, 0);
const miss = Math.min(Math.max(num(vars.漏局比例, 0), 0), 1);
const shoes = Math.max(1, Math.round(num(vars.扫描靴数, 2000)));
const seed = Math.round(num(vars.扫描种子, 1));
const odds = lib('派彩规则').rules(vars).PP;
const prob = lib('胜率');
const random = prob.rng(seed * 7919 + 1);

const per = []; // 每靴 { bets, ev, net }
for (let s = 0; s < shoes; s++) {
  const counts = prob.shoe(decks);
  let n = decks * 52;
  let bets = 0;
  let ev = 0;
  let net = 0;
  for (const r of prob.dealShoe(decks, seed + s, cut, burn)) {
    if (random() < miss) continue; // 漏看：不在桌上，不下注，这局的牌也看不到
    const p = counts.reduce((a, c) => a + c * (c - 1), 0) / (n * (n - 1));
    const e = p * odds - (1 - p);
    if (e > 0) {
      bets += 2;
      ev += 2 * e;
      net += (r.bankerPair ? odds : -1) + (r.playerPair ? odds : -1);
    }
    for (const c of r.cards) {
      counts[prob.rank(c)]--;
      n--;
    }
  }
  per.push({ bets, ev, net });
}

const mean = (xs) => xs.reduce((a, b) => a + b, 0) / xs.length;
const evPerShoe = mean(per.map((x) => x.ev));
const netPerShoe = mean(per.map((x) => x.net));
const sd = Math.sqrt(mean(per.map((x) => (x.net - netPerShoe) ** 2)));
const round = (x, d = 3) => Math.round(x * 10 ** d) / 10 ** d;
// 破产概率 1% 所需本金（扩散近似）：σ² / (2μ) × ln(100)，单位为每注的注码
const bankroll = evPerShoe > 0 ? Math.ceil(((sd * sd) / (2 * evPerShoe)) * Math.log(100)) : null;

const summary = {
  参数: { 副数: decks, 切牌剩余: cut, 烧牌: burn, 漏局比例: miss, 对子赔率: odds, 靴数: shoes, 种子: seed },
  每靴下注次数: round(mean(per.map((x) => x.bets)), 2),
  不下注的靴: `${round((per.filter((x) => !x.bets).length / shoes) * 100, 1)}%`,
  每靴期望: round(evPerShoe),
  每靴模拟盈亏: round(netPerShoe),
  每靴标准差: round(sd, 2),
  所需本金: bankroll === null ? '期望不为正，不下注' : `约 ${bankroll} 注（破产概率 1%，近似）`,
};
log(`期望扫描 ${shoes} 靴：每靴下注 ${summary.每靴下注次数} 次，每靴期望 ${summary.每靴期望} 注，${summary.所需本金}`);
return summary;
