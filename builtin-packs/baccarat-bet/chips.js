// 库「筹码」：把金额换成筹码。筹码面额由台子决定，在调用处传入，如 [10, 50, 100, 500, 1000]
// round()：凯利等算出的金额往往凑不出来，取筹码能凑出的相近金额（不超过上限）；split()：用最少的筹码凑出；plan()：生成点击计划

const DP_LIMIT = 200000;
const gcd = (a, b) => (b ? gcd(b, a % b) : a);

const check = (chips) => {
  const list = [...new Set(chips.map(Number))].filter((c) => c > 0).sort((a, b) => b - a);
  if (!list.length || list.some((c) => !Number.isInteger(c))) throw new Error('筹码面额应为正整数');
  return list;
};

/** 0…limit 每个金额最少要几个筹码（凑不出为 Infinity），按面额最大公约数为单位；金额过大时返回 null */
const table = (list, limit) => {
  const g = list.reduce(gcd);
  const n = Math.floor(limit / g);
  if (n > DP_LIMIT) return null;
  const units = list.map((c) => c / g);
  const best = new Array(n + 1).fill(Infinity);
  best[0] = 0;
  for (let a = 1; a <= n; a++) for (const u of units) if (u <= a && best[a - u] + 1 < best[a]) best[a] = best[a - u] + 1;
  return { g, best };
};

/**
 * 取筹码能凑出的、与 amount 最接近的金额：{ amount, diff }（diff = 取值 − 原金额）
 * max 为上限（余额、限红），不会超过；mode：'nearest' 最接近（一样近取小的）、'down' 只往下取
 */
exports.round = (amount, chips, { max = Infinity, mode = 'nearest' } = {}) => {
  const list = check(chips);
  const want = Math.max(0, Number(amount) || 0);
  const cap = Math.min(max, mode === 'down' ? want : want + list[0]);
  const t = table(list, Math.max(0, Math.floor(cap)));
  let below = 0, above = null;
  if (t) {
    for (let a = Math.floor(Math.min(want, cap) / t.g); a > 0; a--) if (t.best[a] < Infinity) { below = a * t.g; break; }
    for (let a = Math.ceil(want / t.g); a * t.g <= cap; a++) if (a * t.g > want && t.best[a] < Infinity) { above = a * t.g; break; }
  } else {
    // 金额远大于面额：一定凑得出最大公约数的倍数
    const g = list.reduce(gcd);
    below = Math.floor(Math.min(want, cap) / g) * g;
    const up = Math.ceil(want / g) * g;
    above = up > want && up <= cap ? up : null;
  }
  const pick = mode === 'down' || above === null || want - below <= above - want ? below : above;
  return { amount: pick, diff: pick - want };
};

/** 用最少的筹码凑出 amount：[{ chip, count }]（大面额在前）；凑不出时报错，先用 round() 取值 */
exports.split = (amount, chips) => {
  const list = check(chips);
  const a = Number(amount) || 0;
  if (a <= 0) return [];
  const t = table(list, a);
  const counts = new Map();
  if (t) {
    let left = a / t.g;
    if (!Number.isInteger(left) || t.best[left] === Infinity) throw new Error(`筹码 ${list.join('/')} 凑不出 ${a}`);
    while (left > 0) {
      const c = list.find((c) => c / t.g <= left && t.best[left - c / t.g] === t.best[left] - 1);
      counts.set(c, (counts.get(c) || 0) + 1);
      left -= c / t.g;
    }
  } else {
    let left = a;
    for (const c of list) {
      const n = Math.floor(left / c);
      if (n) counts.set(c, n);
      left -= n * c;
    }
    if (left) throw new Error(`筹码 ${list.join('/')} 凑不出 ${a}`);
  }
  return list.filter((c) => counts.has(c)).map((c) => ({ chip: c, count: counts.get(c) }));
};

/**
 * 点击计划：每种筹码先点一下选中，再点投注区 count 次。
 * bets 为 [{ area: '庄', amount }]（area 为投注区的组件名）；chipName 把面额换成筹码的组件名
 */
exports.plan = (bets, chips, { chipName = (c) => `筹码${c}`, maxTimes = 50 } = {}) => {
  const out = [];
  for (const bet of bets) {
    for (const { chip, count } of exports.split(bet.amount, chips)) {
      out.push({ click: chipName(chip) });
      for (let left = count; left > 0; left -= maxTimes) out.push({ click: bet.area, times: Math.min(left, maxTimes) });
    }
  }
  return out;
};
