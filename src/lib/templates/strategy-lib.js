// 库「策略」：选边与注码，只依赖统一格式的台桌数据（见「台桌适配」），不读写任何东西。
// 下注决策（实盘）与回测共用这一份，回测结果才代表实盘会怎么做。按自己的规则改 pick() 与 OPTIONS

exports.OPTIONS = {
  decks: 8,
  chips: [10, 50, 100, 500, 1000], // 台子的筹码面额
  kellyScale: 0.5, // 凯利倍数（0.5 = 半凯利）
  maxBet: Infinity, // 单注上限（限红）
  fixedBet: 0, // 固定注码：大于 0 时不用凯利
  dragon: 4, // 连开几局算长龙
  pingpong: 4, // 交替几局算单跳
  crowdRatio: 1.3, // 跟庄跟闲：多的一方至少是另一方的几倍
};

/** 从变量读取设置（变量可不建）：凯利倍数、单注上限、固定注码 */
exports.options = (vars = {}) => {
  const num = (x, d) => (x === undefined || x === '' || !Number.isFinite(Number(x)) ? d : Number(x));
  const o = exports.OPTIONS;
  return { ...o, kellyScale: num(vars.凯利倍数, o.kellyScale), maxBet: num(vars.单注上限, o.maxBet), fixedBet: num(vars.固定注码, o.fixedBet) };
};

/** 选边：长龙跟龙，单跳跟跳，否则跟投注额多的一方；没有信号为 null */
exports.pick = (t, o = exports.OPTIONS) => {
  const sig = lib('形态');
  return sig.dragon(t.results, o.dragon) ?? sig.pingpong(t.results, o.pingpong) ?? sig.crowd(t.totals, { minRatio: o.crowdRatio });
};

/**
 * 决策：{ act: true, area, amount, want, p, ev, reason } 或 { act: false, reason }
 * 胜率按牌靴扣掉 t.cards 计算；注码 = 固定注码或凯利，再取筹码能凑出的相近金额（不超过余额与上限）
 */
exports.decide = (t, o = exports.OPTIONS) => {
  const side = exports.pick(t, o);
  if (!side) return { act: false, reason: '没有信号' };
  const prob = lib('胜率');
  const odds = lib('派彩规则').bet(side, prob.exact(prob.remove(prob.shoe(o.decks), t.cards || [])));
  const max = Math.min(t.balance, o.maxBet);
  const want = o.fixedBet || lib('凯利').stake({ ...odds, bankroll: t.balance, scale: o.kellyScale, max });
  const why = `投${side === 'B' ? '庄' : '闲'}，胜率 ${(odds.p * 100).toFixed(2)}%，期望 ${(odds.ev * 100).toFixed(2)}%`;
  const { amount } = lib('筹码').round(want, o.chips, { max });
  if (!amount) return { act: false, reason: `${why}，建议金额 ${want.toFixed(1)}，不到最小筹码` };
  return { act: true, area: side, amount, want: Math.round(want * 100) / 100, p: odds.p, ev: odds.ev, reason: `${why}，下注 ${amount}` };
};
