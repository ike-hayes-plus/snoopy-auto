// 库「台桌」：把厂商脚本按约定写入的运行数据 table 整理成统一格式，策略、记录、评估只认统一格式。
// 换厂商写厂商包（页面脚本按约定写 table），不改这个库。
//
// 约定（厂商脚本写入 data.table 的字段）：
//   tableId / tableName  桌号 / 桌名
//   roundId  局号；index  本局在本靴中的序号（从 1 起）；shoe  靴的标识（换靴时变化；拿不准是否换了靴就当成新靴）
//   status   'betting' / 'dealing' / 'result' 等；endsAt  下注截止的时间点（毫秒）
//   history  本靴历史结果；bets  各投注区的总额或人数 { banker, player, tie }；balance  余额
//   cards    本靴已看到的牌；roundCards  本局的牌（按发牌顺序：闲、庄、闲、庄、补牌）
//   result / bankerPair / playerPair / bankerPoint  本局开奖
//   partial  本局没从开局看起；seat  每次进桌都换新值；verified  本靴牌面与开奖都对得上（false 时不能按牌面计算）
//   caps     厂商能提供什么，如 { cards: true, countdown: true, confirm: true }
//   myBets   本局平台确认了的注单 { B: 金额, BP: 金额, … }（下注用，核对注有没有下进去；没有确认的协议就不写）
//   myNet    本局平台结算的输赢（不含返水；下注用，核对平台盈亏；没有就不写）
//
// 统一格式（read() 的返回值）：
//   table / tableName / round / index / shoe / seat
//   phase      'betting' 可下注 / 'closed' 停止下注 / 'result' 已开奖 / '' 未知
//   countdown  剩余下注秒数（读取时计算；不知道为 null）
//   results    本靴历史结果 'B' / 'P' / 'T'，旧在前
//   totals     各方投注额或人数 { B, P, T }；balance 余额
//   cards      本靴已看到的牌（库「胜率」的 remove() 用），没有为 []
//   outcome    本局开奖 { result, bankerPair, playerPair, bankerPoint, cards }，未开奖为 null
//   partial / verified / caps / myBets / myNet（没有为 null）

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
    table: String(t.tableId ?? ''),
    tableName: String(t.tableName ?? t.tableId ?? ''),
    round: t.roundId ?? null,
    index: Number.isFinite(Number(t.index)) && t.index !== null && t.index !== '' ? Number(t.index) : null,
    shoe: t.shoe ?? null,
    seat: t.seat ?? null,
    phase: PHASE[t.status] ?? '',
    countdown: t.endsAt ? Math.max(0, (t.endsAt - now) / 1000) : null,
    results: (t.history || []).map(exports.side).filter(Boolean),
    totals: { B: num(t.bets?.banker), P: num(t.bets?.player), T: num(t.bets?.tie) },
    balance: num(t.balance),
    cards: Array.isArray(t.cards) ? t.cards : [],
    outcome: result ? { result, bankerPair: !!t.bankerPair, playerPair: !!t.playerPair, bankerPoint: t.bankerPoint ?? null, cards: Array.isArray(t.roundCards) ? t.roundCards : [] } : null,
    partial: !!t.partial,
    verified: t.verified !== false,
    caps: t.caps && typeof t.caps === 'object' ? t.caps : {},
    myBets: t.myBets && typeof t.myBets === 'object' ? t.myBets : null,
    myNet: Number.isFinite(Number(t.myNet)) && t.myNet !== null && t.myNet !== '' ? Number(t.myNet) : null,
  };
};

/** 同一张桌的同一局：开奖记录的 id（局号只在桌内唯一） */
exports.roundKey = (t) => `${t.table}:${t.round}`;

/** 同一张桌的同一靴：牌靴统计的 id */
exports.shoeKey = (t) => `${t.table}:${t.shoe}`;
