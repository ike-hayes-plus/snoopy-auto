// 库「策略·按期望」：每局开牌前按剩余牌精确计算五个投注区的期望，下期望超过阈值的区（可以同时下几个区）。
// 机会几乎都在靴尾的对子上；庄闲和只在最后几十张牌里偶尔为正。注码由库「下注」按凯利分配。
// 参数（变量名以「按期望·」开头）：
//   按期望·阈值    期望至少多少 %（含返水）才下，默认 0
//   按期望·投注区  只在这些区下，默认 庄,闲,和,庄对,闲对

const num = (x, d) => (x === undefined || x === '' || !Number.isFinite(Number(x)) ? d : Number(x));

exports.pick = (ctx, params = {}) => {
  const bet = lib('下注');
  const min = num(params.阈值, 0) / 100;
  const allowed = params.投注区 === undefined || params.投注区 === '' ? new Set(bet.AREAS) : bet.areas(params.投注区);
  return bet.AREAS.filter((a) => allowed.has(a) && ctx.odds[a].ev > min).map((a) => ({ area: a, kind: 'value', reason: `剩 ${ctx.left} 张` }));
};
