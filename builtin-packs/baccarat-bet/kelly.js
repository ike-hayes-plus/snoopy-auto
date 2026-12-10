// 库「凯利」：按胜率与赔率算建议投注比例。p 赢的概率，q 输的概率（其余为退回，如开和退回庄闲注），
// b 赢时每 1 元的净收益，loss 输时每 1 元的损失（默认 1；有返水时小于 1，见库「派彩规则」的 bet()）
// f = (b·p − loss·q) / (b·loss·(p + q))；期望为负时返回 0，即不应下注

/** 建议投注比例（占本金），0–1 */
exports.fraction = ({ p, q, b, loss = 1 }) => {
  if (!(b > 0) || !(loss > 0) || !(p + q > 0)) return 0;
  const f = (b * p - loss * q) / (b * loss * (p + q));
  return f > 0 ? Math.min(f, 1) : 0;
};

/** 每注 1 元的期望净收益 */
exports.edge = ({ p, q, b, loss = 1 }) => b * p - loss * q;

/**
 * 建议金额（未取整）：bankroll 本金；scale 凯利倍数（0.5 = 半凯利，波动更小）；max 上限（如单注限红）。
 * 筹码凑不出任意金额，用库「筹码」的 round() 取相近、可下的金额
 */
exports.stake = ({ p, q, b, loss = 1, bankroll, scale = 0.5, max = Infinity }) =>
  Math.min((Number(bankroll) || 0) * exports.fraction({ p, q, b, loss }) * scale, max);
