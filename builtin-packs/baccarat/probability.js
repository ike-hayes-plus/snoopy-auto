// 库「胜率」：按牌靴剩余的牌精确计算庄、闲、和及对子的概率（逐一枚举所有发牌顺序，非抽样）
// 牌靴 shoe：长度 13 的数组，依次为 A、2 … 10、J、Q、K 的剩余张数
// 已发出的牌已知时（比如推送里有开牌数据），用 remove() 扣掉，结果随牌靴变化

const RANKS = ['A', '2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K'];

/** 新牌靴：decks 副牌 */
exports.shoe = (decks = 8) => RANKS.map(() => 4 * decks);

/** 牌面 → 下标 0–12：接受 1–13、'A'、'2'…'10'、'T'、'J'、'Q'、'K'（不分大小写） */
const rankIndex = (card) => {
  const s = String(card).trim().toUpperCase();
  const i = s === 'T' ? 9 : RANKS.indexOf(s);
  if (i >= 0) return i;
  const n = Number(s);
  if (Number.isInteger(n) && n >= 1 && n <= 13) return n - 1;
  throw new Error(`无法识别的牌：${card}`);
};

/** 牌面 → 下标 0–12（A … K） */
exports.rank = rankIndex;

/** 扣掉已发出的牌，返回新牌靴 */
exports.remove = (shoe, cards) => {
  const next = shoe.slice();
  for (const c of cards) {
    const i = rankIndex(c);
    if (next[i] <= 0) throw new Error(`牌靴里已经没有 ${RANKS[i]}`);
    next[i]--;
  }
  return next;
};

/** 点数：A=1，10/J/Q/K=0 */
const valueCounts = (shoe) => {
  const v = new Array(10).fill(0);
  shoe.forEach((n, i) => (v[i >= 9 ? 0 : i + 1] += n));
  return v;
};

/** 庄补牌规则：庄两张牌点数 bt，闲第三张点数 x */
/** 庄补牌规则：庄两张牌点数 bt，闲第三张点数 x（闲没补牌时用 bt <= 5 判断） */
const bankerDraws = (bt, x) => {
  if (bt <= 2) return true;
  if (bt === 3) return x !== 8;
  if (bt === 4) return x >= 2 && x <= 7;
  if (bt === 5) return x >= 4 && x <= 7;
  if (bt === 6) return x === 6 || x === 7;
  return false;
};

/**
 * 精确概率：{ B, P, T, BP, PP, bankerSix }
 * bankerSix 为庄以 6 点赢的概率（免佣台用）；对子按前两张同点数（A–K 区分 10/J/Q/K）
 */
exports.bankerDraws = bankerDraws;

/** 点数：A=1，2–9 照牌面，10/J/Q/K=0 */
exports.value = (card) => {
  const i = rankIndex(card);
  return i >= 9 ? 0 : i + 1;
};

exports.exact = (shoe = exports.shoe()) => {
  if (!Array.isArray(shoe) || shoe.length !== 13) throw new Error('牌靴应为 13 个数字（A … K 的张数）');
  const v = valueCounts(shoe);
  const total = v.reduce((a, b) => a + b, 0);
  if (total < 6) throw new Error('牌靴剩余不足 6 张');
  let B = 0, P = 0, T = 0, six = 0;
  const record = (p, b, w) => {
    if (p > b) P += w;
    else if (b > p) {
      B += w;
      if (b === 6) six += w;
    } else T += w;
  };
  // 依次抽一张点数为 x 的牌（权重 = 剩余张数 / 剩余总数），抽完放回
  const each = (n, fn) => {
    for (let x = 0; x < 10; x++) {
      if (!v[x]) continue;
      const w = v[x] / n;
      v[x]--;
      fn(x, w);
      v[x]++;
    }
  };
  const bankerTurn = (pt, bt, x, n, w) => {
    if (x === null ? bt <= 5 : bankerDraws(bt, x)) each(n, (y, wy) => record(pt, (bt + y) % 10, w * wy));
    else record(pt, bt, w);
  };
  // 发牌顺序：闲、庄、闲、庄
  each(total, (p1, w1) =>
    each(total - 1, (b1, w2) =>
      each(total - 2, (p2, w3) =>
        each(total - 3, (b2, w4) => {
          const w = w1 * w2 * w3 * w4;
          const pt = (p1 + p2) % 10;
          const bt = (b1 + b2) % 10;
          if (pt >= 8 || bt >= 8) return record(pt, bt, w);
          if (pt <= 5) each(total - 4, (x, wx) => bankerTurn((pt + x) % 10, bt, x, total - 5, w * wx));
          else bankerTurn(pt, bt, null, total - 4, w);
        }),
      ),
    ),
  );
  // 对子：第 1、3 张（或第 2、4 张）同点数；牌可交换，等于任取两张同点数的概率
  const pair = shoe.reduce((s, n) => s + n * (n - 1), 0) / (total * (total - 1));
  return { B, P, T, BP: pair, PP: pair, bankerSix: six };
};

/** 只算对子（很快）：任取两张同牌面的概率，庄对、闲对相同 */
exports.pair = (shoe) => {
  const total = shoe.reduce((a, b) => a + b, 0);
  return total < 2 ? 0 : shoe.reduce((s, n) => s + n * (n - 1), 0) / (total * (total - 1));
};

/** 随机数（可复现）：同一个 seed 得到同一串结果 */
exports.rng = (seed = 1) => {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
};

/**
 * 按牌靴发牌（回测、期望扫描用）：洗一靴 decks 副牌，开靴先烧掉 burn 张（不亮出），发到剩余不足 cut 张为止。
 * 每局 { result, cards（按发牌顺序的牌面）, bankerPoint, playerPair, bankerPair }；同一个 seed 结果相同
 */
exports.dealShoe = (decks = 8, seed = 1, cut = 14, burn = 0) => {
  const random = exports.rng(seed);
  const cards = [];
  RANKS.forEach((r) => {
    for (let i = 0; i < 4 * decks; i++) cards.push(r);
  });
  for (let i = cards.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [cards[i], cards[j]] = [cards[j], cards[i]];
  }
  const value = (c) => Math.min(10, RANKS.indexOf(c) + 1) % 10;
  const rounds = [];
  let at = Math.max(0, burn);
  while (cards.length - at >= Math.max(cut, 6)) {
    const p = [cards[at++]], b = [cards[at++]];
    p.push(cards[at++]);
    b.push(cards[at++]);
    const dealt = [p[0], b[0], p[1], b[1]];
    let pt = (value(p[0]) + value(p[1])) % 10, bt = (value(b[0]) + value(b[1])) % 10;
    if (pt < 8 && bt < 8) {
      let x = null;
      if (pt <= 5) {
        const c = cards[at++];
        dealt.push(c);
        x = value(c);
        pt = (pt + x) % 10;
      }
      if (x === null ? bt <= 5 : bankerDraws(bt, x)) {
        const c = cards[at++];
        dealt.push(c);
        bt = (bt + value(c)) % 10;
      }
    }
    rounds.push({ result: pt > bt ? 'P' : bt > pt ? 'B' : 'T', cards: dealt, bankerPoint: bt, playerPair: p[0] === p[1], bankerPair: b[0] === b[1] });
  }
  return rounds;
};

/**
 * 蒙特卡洛模拟：从同一牌靴发 rounds 局，统计频率 { B, P, T }。
 * 只用于核对或演示；20000 局的误差约 ±0.7%，判断是否下注请用 exact()
 */
exports.simulate = (shoe = exports.shoe(), rounds = 20000, seed = 1) => {
  const random = exports.rng(seed);
  const base = valueCounts(shoe);
  const count = { B: 0, P: 0, T: 0 };
  for (let i = 0; i < rounds; i++) {
    const v = base.slice();
    let n = v.reduce((a, b) => a + b, 0);
    const draw = () => {
      let r = random() * n;
      for (let x = 0; x < 10; x++) {
        if (r < v[x]) {
          v[x]--;
          n--;
          return x;
        }
        r -= v[x];
      }
      throw new Error('牌靴剩余不足');
    };
    const p1 = draw(), b1 = draw(), p2 = draw(), b2 = draw();
    let pt = (p1 + p2) % 10, bt = (b1 + b2) % 10;
    if (pt < 8 && bt < 8) {
      let x = null;
      if (pt <= 5) {
        x = draw();
        pt = (pt + x) % 10;
      }
      if (x === null ? bt <= 5 : bankerDraws(bt, x)) bt = (bt + draw()) % 10;
    }
    count[pt > bt ? 'P' : bt > pt ? 'B' : 'T']++;
  }
  return { B: count.B / rounds, P: count.P / rounds, T: count.T / rounds };
};
