// 库「下注」：下注决策的核心，纯函数，不读写任何东西。「下注决策」（实盘、纸面）与「回测」共用这一份，回测才代表实盘会怎么做。
//
// settings(vars)  读设置（变量见包的说明，没建的取 DEFAULTS）
// context(t, s)   按本靴看到的牌算五个投注区的概率与期望（t 为库「台桌」read() 的统一格式）
// decide(t, s, { observing, sinceLastBet })
//                 调用所选策略的 pick(ctx, params) 得到候选，按规则筛选、分配注码，返回
//                 { act: true, bets, reason } 或 { act: false, reason }
//
// 规则在这里执行，面板只负责改变量（不开面板、直接改变量，规则照样生效）：
//   - 价值注（kind: 'value'）必须期望为正（含返水）；牌面校验没通过或厂商不给牌面时，只按整靴计算，等于不会有价值注
//   - 娱乐注（kind: 'play'，如按路单选边，期望为负）只在观察模式（纸面）下允许，实盘一律拒绝
//   - 保活注（kind: 'keepalive'）：连续「保活间隔」局没下注时，在期望较高的庄或闲下最小注，避免被移出桌台
//   - 注码：凯利按「专用本金」算（不看平台余额），乘凯利倍数（上限 0.5）；固定注码只用于娱乐注或注码方式为“固定”时
//   - 每个投注区受各自的最小注、最大注限制（庄闲为主注，和与对子为边注）；一局合计不超过本金的「单局上限」%，超过时按比例缩小
//   - 取整只往下取（凑不出时少下，不会多下）；不到最小注的注不下
//   - 实盘时一局合计不超过平台余额

const AREAS = ['B', 'P', 'T', 'BP', 'PP'];
const NAME = { B: '庄', P: '闲', T: '和', BP: '庄对', PP: '闲对' };
const CODE = Object.fromEntries(Object.entries(NAME).map(([k, v]) => [v, k]));
const MAIN = new Set(['B', 'P']);
/** 剩余张数不超过这个数时才精确计算庄闲和（更多时它们从来没有正期望，按整靴计算，省时间）；对子总是用公式精确计算 */
const EXACT_BELOW = 120;

exports.AREAS = AREAS;
exports.NAME = NAME;
exports.EXACT_BELOW = EXACT_BELOW;

/** 变量的默认值（与包里声明的默认值一致，测试核对） */
exports.DEFAULTS = {
  投注策略: '策略·按期望',
  注码方式: '凯利',
  凯利倍数: '0.5',
  固定注码: '10',
  保活间隔: '0',
  专用本金: '10000',
  单局上限: '5',
  主注最小: '10',
  主注最大: '0',
  边注最小: '10',
  边注最大: '0',
  最短倒计时: '3',
  偏差暂停线: '3',
  投注区组件: '庄,闲,和,庄对,闲对',
  筹码面额: '10,50,100,500,1000',
  筹码组件: '筹码{面额}',
};

const num = (x, d) => (x === undefined || x === null || x === '' || !Number.isFinite(Number(x)) ? d : Number(x));
const round2 = (x) => Math.round(x * 100) / 100;
const pct = (x) => `${(x * 100).toFixed(2)}%`;

/** 投注区写法：庄 / 闲 / 和 / 庄对 / 闲对，或 B / P / T / BP / PP */
exports.area = (x) => {
  const s = String(x ?? '').trim();
  return AREAS.includes(s.toUpperCase()) ? s.toUpperCase() : CODE[s] ?? null;
};

/** 逗号分隔的投注区列表 → Set */
exports.areas = (text) => new Set(String(text ?? '').split(/[,，、\s]+/).map(exports.area).filter(Boolean));

exports.settings = (vars = {}) => {
  const v = (k) => (vars[k] === undefined || vars[k] === '' ? exports.DEFAULTS[k] : vars[k]);
  const strategy = String(v('投注策略')).trim();
  // 策略的参数：变量名以“策略名去掉「策略·」再加「·」”开头，如「按期望·阈值」
  const short = strategy.replace(/^策略·/, '');
  const params = {};
  for (const [k, value] of Object.entries(vars)) if (k.startsWith(`${short}·`)) params[k.slice(short.length + 1)] = value;
  const names = String(v('投注区组件')).split(/[,，]/).map((s) => s.trim());
  const limit = (min, max) => ({ min: Math.max(0, num(v(min), 0)), max: num(v(max), 0) > 0 ? num(v(max), 0) : Infinity });
  return {
    strategy,
    params,
    sizing: String(v('注码方式')).trim() === '固定' ? 'fixed' : 'kelly',
    kellyScale: Math.min(Math.max(num(v('凯利倍数'), 0.5), 0), 0.5),
    fixed: Math.max(0, num(v('固定注码'), 10)),
    keepalive: Math.max(0, Math.round(num(v('保活间隔'), 0))),
    bankroll: Math.max(0, num(v('专用本金'), 10000)),
    roundCap: Math.max(0, num(v('单局上限'), 5)) / 100,
    limits: { main: limit('主注最小', '主注最大'), side: limit('边注最小', '边注最大') },
    minCountdown: num(v('最短倒计时'), 3),
    pauseZ: Math.max(0, num(v('偏差暂停线'), 3)),
    components: Object.fromEntries(AREAS.map((a, i) => [a, names[i] || ''])),
    chips: String(v('筹码面额')).split(/[,，\s]+/).filter(Boolean).map(Number),
    chipName: String(v('筹码组件')),
    decks: num(vars.副数, 8),
    rules: lib('派彩规则').rules(vars),
  };
};

const fullShoe = {};

/** 五个投注区的概率与期望（按需计算）。ctx.odds[区] = 库「派彩规则」bet() 的结果 */
exports.context = (t, s) => {
  const prob = lib('胜率');
  const pay = lib('派彩规则');
  let note = '';
  let usable = t.verified !== false && t.caps?.cards !== false;
  if (t.verified === false) note = '本靴牌面校验没通过，只按整靴计算';
  else if (t.caps?.cards === false) note = '厂商不提供牌面，只按整靴计算';
  let shoe = prob.shoe(s.decks);
  if (usable) {
    try {
      shoe = prob.remove(shoe, t.cards || []);
    } catch (e) {
      usable = false;
      note = `看到的牌与副数对不上（${e.message}），只按整靴计算`;
    }
  }
  const left = shoe.reduce((a, b) => a + b, 0);
  let probs = null;
  const getProbs = () => {
    if (probs) return probs;
    if (left <= EXACT_BELOW) return (probs = prob.exact(shoe));
    const base = (fullShoe[s.decks] ??= prob.exact(prob.shoe(s.decks)));
    const pair = prob.pair(shoe);
    return (probs = { ...base, BP: pair, PP: pair });
  };
  const odds = {};
  for (const a of AREAS) {
    let cached;
    Object.defineProperty(odds, a, { enumerable: true, get: () => (cached ??= pay.bet(a, getProbs(), s.rules)) });
  }
  return { t, left, usable, note, odds, rules: s.rules };
};

/** 给候选分配注码：返回 { bets, notes } */
exports.size = (ctx, candidates, s, { observing = false } = {}) => {
  const kelly = lib('凯利');
  const chips = lib('筹码');
  const notes = [];
  const wants = candidates.map((c) => {
    const o = ctx.odds[c.area];
    const lim = MAIN.has(c.area) ? s.limits.main : s.limits.side;
    let want;
    if (c.kind === 'keepalive') want = lim.min;
    else if (c.kind === 'play' || s.sizing === 'fixed') want = s.fixed;
    else want = s.bankroll * kelly.fraction(o) * s.kellyScale;
    return { c, o, lim, want: Math.min(want, lim.max) };
  });
  // 一局合计不超过本金的单局上限（保活注是最小注，不缩）
  const cap = s.roundCap > 0 ? s.bankroll * s.roundCap : Infinity;
  const total = wants.filter((w) => w.c.kind !== 'keepalive').reduce((a, w) => a + w.want, 0);
  const scale = total > cap ? cap / total : 1;
  if (scale < 1) notes.push(`合计 ${round2(total)} 超过单局上限 ${round2(cap)}，按比例缩小`);
  const bets = [];
  for (const w of wants) {
    const want = w.c.kind === 'keepalive' ? w.want : w.want * scale;
    const { amount } = chips.round(want, s.chips, { mode: 'down', max: w.lim.max });
    const name = NAME[w.c.area];
    if (!amount || amount < w.lim.min) {
      notes.push(`${name}：建议 ${round2(want)}，不到最小注 ${w.lim.min}`);
      continue;
    }
    bets.push({
      area: w.c.area,
      name,
      kind: w.c.kind,
      amount,
      want: round2(want),
      p: w.o.p,
      q: w.o.q,
      b: w.o.b,
      loss: w.o.loss,
      ev: w.o.ev,
      game: w.o.game,
      variance: w.o.variance,
      reason: w.c.reason || '',
    });
  }
  // 实盘：不超过平台余额
  const sum = bets.reduce((a, b) => a + b.amount, 0);
  if (!observing && sum > 0 && !(ctx.t.balance >= sum)) {
    notes.push(`合计 ${sum} 超过平台余额 ${ctx.t.balance}`);
    return { bets: [], notes };
  }
  return { bets, notes };
};

exports.decide = (t, s, { observing = false, sinceLastBet = 0 } = {}) => {
  const ctx = exports.context(t, s);
  const strategy = lib(s.strategy);
  if (!strategy || typeof strategy.pick !== 'function') throw new Error(`库「${s.strategy}」不是策略：要导出 pick(ctx, params)`);
  let picked = strategy.pick(ctx, s.params) || [];
  if (!Array.isArray(picked)) picked = [picked];
  const notes = ctx.note ? [ctx.note] : [];
  const candidates = [];
  for (const c of picked) {
    const area = exports.area(c.area);
    const kind = c.kind || 'value';
    if (!area) notes.push(`不认识的投注区：${c.area}`);
    else if (!s.components[area]) notes.push(`${NAME[area]}：没有设置投注区组件`);
    else if (kind === 'value' && !(ctx.odds[area].ev > 0)) notes.push(`${NAME[area]}：期望 ${pct(ctx.odds[area].ev)}，不为正`);
    else if (kind === 'play' && !observing) notes.push(`${NAME[area]}：期望为负的注只在观察模式（纸面）下允许`);
    else if (!['value', 'play', 'keepalive'].includes(kind)) notes.push(`不认识的注类型：${kind}`);
    else if (!candidates.some((x) => x.area === area)) candidates.push({ ...c, area, kind });
  }
  if (!candidates.length && s.keepalive && sinceLastBet >= s.keepalive) {
    const side = ['B', 'P'].filter((a) => s.components[a]).sort((a, b) => ctx.odds[b].ev - ctx.odds[a].ev)[0];
    if (side) candidates.push({ area: side, kind: 'keepalive', reason: `连续 ${sinceLastBet} 局没下注` });
  }
  if (!candidates.length) return { act: false, reason: notes.join('；') || '策略没有给出投注' };
  const { bets, notes: more } = exports.size(ctx, candidates, s, { observing });
  notes.push(...more);
  if (!bets.length) return { act: false, reason: notes.join('；') };
  const why = bets.map((b) => `${b.name} ${b.amount}（${b.kind === 'keepalive' ? '保活' : `期望 ${pct(b.ev)}`}${b.reason ? `，${b.reason}` : ''}）`).join('、');
  return { act: true, bets, reason: [why, ...notes].join('；') };
};

/** 点击计划：投注区组件名与筹码组件名按设置 */
exports.plan = (bets, s) =>
  lib('筹码').plan(
    bets.map((b) => ({ area: s.components[b.area], amount: b.amount })),
    s.chips,
    { chipName: (c) => s.chipName.replace('{面额}', String(c)) },
  );

/** 一局注单的汇总：合计注额、游戏期望（不含返水）、方差、返水期望 */
exports.totals = (bets, rules) => ({
  amount: bets.reduce((a, b) => a + b.amount, 0),
  ev: bets.reduce((a, b) => a + b.amount * b.game, 0),
  variance: bets.reduce((a, b) => a + b.amount * b.amount * b.variance, 0),
  rebate: bets.reduce((a, b) => a + b.amount * (rules.rebate || 0) * (b.p + b.q), 0),
});
