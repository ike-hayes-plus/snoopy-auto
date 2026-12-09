// 库「形态」：常见选边信号。结果序列为 'B' / 'P' / 'T'，旧在前；每个函数给出建议投注的一方，没有信号返回 null
// 组合用法：dragon(rs) ?? pingpong(rs) ?? crowd(totals)

const clean = (results) => results.filter((r) => r === 'B' || r === 'P');
const other = (side) => (side === 'B' ? 'P' : 'B');

/** 去掉和局后的序列 */
exports.clean = clean;

/** 当前连开：{ side, length }（忽略和局）；没有结果为 null */
exports.streak = (results) => {
  const rs = clean(results);
  const side = rs[rs.length - 1];
  if (!side) return null;
  let length = 0;
  for (let i = rs.length - 1; i >= 0 && rs[i] === side; i--) length++;
  return { side, length };
};

/** 跟龙：连开至少 min 局时跟这一方 */
exports.dragon = (results, min = 4) => {
  const s = exports.streak(results);
  return s && s.length >= min ? s.side : null;
};

/** 斩龙：连开至少 min 局时投另一方 */
exports.cutDragon = (results, min = 6) => {
  const s = exports.streak(results);
  return s && s.length >= min ? other(s.side) : null;
};

/** 单跳：最近 min 局庄闲交替时，投与上一局相反的一方 */
exports.pingpong = (results, min = 4) => {
  const rs = clean(results).slice(-min);
  if (rs.length < min) return null;
  for (let i = 1; i < rs.length; i++) if (rs[i] === rs[i - 1]) return null;
  return other(rs[rs.length - 1]);
};

/**
 * 形态匹配（如“两庄一闲投庄”）：rules 为 [{ when: 'BBP', bet: 'B' }, …]，
 * 按顺序找第一个与最近结果（去掉和局）结尾相同的，返回 { bet, when }
 */
exports.pattern = (results, rules) => {
  const tail = clean(results).join('');
  for (const r of rules) if (r.when && tail.endsWith(r.when)) return { bet: r.bet, when: r.when };
  return null;
};

/**
 * 跟庄 / 跟闲：totals 为各方投注额（或人数）{ B, P }，投多的一方；
 * minRatio 为多的一方至少是另一方的几倍；follow: false 为反着投（投少的一方）
 */
exports.crowd = (totals, { minRatio = 1.2, follow = true } = {}) => {
  const b = Number(totals && totals.B) || 0;
  const p = Number(totals && totals.P) || 0;
  if (b === p) return null;
  const [more, less] = b > p ? ['B', 'P'] : ['P', 'B'];
  if (Math.max(b, p) < Math.min(b, p) * minRatio) return null;
  return follow ? more : less;
};

/** 最近 n 局各方出现次数 { B, P, T } */
exports.count = (results, n = results.length) => {
  const c = { B: 0, P: 0, T: 0 };
  for (const r of results.slice(-n)) if (r in c) c[r]++;
  return c;
};
