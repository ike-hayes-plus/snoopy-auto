// 库「派彩规则」：结果与投注的约定、赔率、结算。和、对子的赔率因台而异，用变量「和赔率」「对子赔率」调整（rules(vars)）
// 结果：'B' 庄、'P' 闲、'T' 和；投注区：B 庄、P 闲、T 和、BP 庄对、PP 闲对
// 开奖详情 outcome：{ result: 'B' | 'P' | 'T', bankerPair, playerPair, bankerPoint }，也可只写 'B'

exports.RULES = {
  B: 0.95, // 庄赢净赔（抽 5% 佣金）
  P: 1,
  T: 8,
  BP: 11,
  PP: 11,
  tiePush: true, // 开和时庄、闲注退回
  noCommission: false, // 免佣台：庄赢赔 1，庄以 6 点赢赔 0.5（此时 B 的赔率不用）
};

const outcomeOf = (o) => (typeof o === 'string' ? { result: o } : o || {});

/** 某投注区的净赔率（免佣台的庄按不以 6 点赢计） */
exports.odds = (area, rules = exports.RULES) => (area === 'B' && rules.noCommission ? 1 : rules[area]);

/** 结算一注：返回净输赢（赢为正、输为负、退回为 0）。bet：{ area, amount } */
exports.settle = (bet, outcome, rules = exports.RULES) => {
  const o = outcomeOf(outcome);
  const amount = Number(bet.amount) || 0;
  const r = o.result;
  switch (bet.area) {
    case 'B':
      if (r === 'B') return amount * (rules.noCommission ? (o.bankerPoint === 6 ? 0.5 : 1) : rules.B);
      return r === 'T' && rules.tiePush ? 0 : -amount;
    case 'P':
      if (r === 'P') return amount * rules.P;
      return r === 'T' && rules.tiePush ? 0 : -amount;
    case 'T':
      return r === 'T' ? amount * rules.T : -amount;
    case 'BP':
      return o.bankerPair ? amount * rules.BP : -amount;
    case 'PP':
      return o.playerPair ? amount * rules.PP : -amount;
    default:
      throw new Error(`未知投注区：${bet.area}`);
  }
};

/**
 * 某投注区的赢 / 输 / 退回概率与净赔率，交给凯利公式；ev 为每注 1 元的期望净收益。
 * probs 来自库「胜率」的 exact()。免佣台的庄：b 取平均赔率（期望准确，凯利为近似）
 */
exports.bet = (area, probs, rules = exports.RULES) => {
  let p, q, b;
  if (area === 'B' || area === 'P') {
    p = probs[area];
    q = probs[area === 'B' ? 'P' : 'B'] + (rules.tiePush ? 0 : probs.T);
    b = area === 'B' && rules.noCommission ? (p - probs.bankerSix * 0.5) / p : rules[area];
  } else {
    p = probs[area];
    q = 1 - p;
    b = rules[area];
  }
  return { area, p, q, push: 1 - p - q, b, ev: p * b - q };
};

const num = (x, d) => (x === undefined || x === '' || !Number.isFinite(Number(x)) ? d : Number(x));

/** 按变量调整赔率（变量可不建）：和赔率、对子赔率 */
exports.rules = (vars = {}) => {
  const r = exports.RULES;
  return { ...r, T: num(vars.和赔率, r.T), BP: num(vars.对子赔率, r.BP), PP: num(vars.对子赔率, r.PP) };
};

/** 五个投注区每注 1 元的期望净收益；probs 来自库「胜率」的 exact() */
exports.evs = (probs, rules = exports.RULES) => Object.fromEntries(['B', 'P', 'T', 'BP', 'PP'].map((a) => [a, exports.bet(a, probs, rules).ev]));
