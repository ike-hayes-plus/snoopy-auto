// 库「策略·形态」：按路单选边——长龙跟龙，单跳跟跳，否则跟投注额多的一方。留作对照。
// 路单不改变概率，这样选边的期望总是负的（庄约 −1.06%、闲约 −1.24%），所以给出的是娱乐注（kind: 'play'）：
// 只在观察模式（纸面）下按固定注码下，实盘一律不下。可以和「策略·按期望」比较累计期望盈亏。
// 参数（变量名以「形态·」开头）：形态·长龙（连开几局算长龙，默认 4）、形态·单跳（交替几局算单跳，默认 4）、
//   形态·跟多倍数（跟投注多的一方：多的一方至少是另一方的几倍，默认 1.3）

const num = (x, d) => (x === undefined || x === '' || !Number.isFinite(Number(x)) ? d : Number(x));

exports.pick = (ctx, params = {}) => {
  const sig = lib('形态');
  const { results, totals } = ctx.t;
  const dragon = sig.dragon(results, num(params.长龙, 4));
  if (dragon) return [{ area: dragon, kind: 'play', reason: '跟龙' }];
  const ping = sig.pingpong(results, num(params.单跳, 4));
  if (ping) return [{ area: ping, kind: 'play', reason: '跟单跳' }];
  const crowd = sig.crowd(totals, { minRatio: num(params.跟多倍数, 1.3) });
  if (crowd) return [{ area: crowd, kind: 'play', reason: '跟投注多的一方' }];
  return [];
};
