// 库「台桌适配」：把各平台不同的数据整理成统一格式，策略只认统一格式；换平台只改这里
// 统一格式：
//   round      局号
//   shoe       靴号（换靴时变化；回测按靴重置路单与牌靴）
//   phase      'betting' 可下注 / 'closed' 停止下注 / 'result' 已开奖 / '' 未知
//   countdown  剩余下注秒数（不知道为 null）
//   results    本靴历史结果 'B' / 'P' / 'T'，旧在前
//   totals     各方投注额或人数 { B, P, T }
//   balance    余额
//   cards      本靴已发出的牌（库「胜率」的 remove() 用），没有为 []
//   outcome    本局开奖 { result, bankerPair, playerPair, bankerPoint, cards }，未开奖为 null

// ↓ 按页面脚本写入的数据修改（示例对应模板「场景示例：WebSocket 写入台桌数据」）
const KEY = 'table';
const PHASE = { betting: 'betting', open: 'betting', dealing: 'closed', closed: 'closed', result: 'result', settle: 'result' };
const SIDE = { B: 'B', P: 'P', T: 'T', b: 'B', p: 'P', t: 'T', banker: 'B', player: 'P', tie: 'T', 庄: 'B', 闲: 'P', 和: 'T' };

const num = (x) => (Number.isFinite(Number(x)) ? Number(x) : 0);

/** 各种写法的结果 → 'B' / 'P' / 'T'，认不出为 null */
exports.side = (x) => SIDE[String(x ?? '').trim()] ?? null;

/** data 为运行数据（计算脚本中的 data）；没有数据返回 null */
exports.read = (data, now = Date.now()) => {
  const t = data[KEY];
  if (!t) return null;
  const result = exports.side(t.result);
  return {
    round: t.roundId ?? null,
    shoe: t.shoe ?? null,
    phase: PHASE[t.status] ?? '',
    countdown: t.endsAt ? Math.max(0, (t.endsAt - now) / 1000) : null,
    results: (t.history || []).map(exports.side).filter(Boolean),
    totals: { B: num(t.bets?.banker), P: num(t.bets?.player), T: num(t.bets?.tie) },
    balance: num(t.balance),
    cards: Array.isArray(t.cards) ? t.cards : [],
    outcome: result ? { result, bankerPair: !!t.bankerPair, playerPair: !!t.playerPair, bankerPoint: t.bankerPoint ?? null, cards: Array.isArray(t.roundCards) ? t.roundCards : [] } : null,
  };
};
