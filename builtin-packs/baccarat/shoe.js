// 库「牌靴」：每局牌面校验与每靴统计（与厂商无关，由计算「开奖记录」使用）。
// 没看到的牌（开靴烧牌、切牌线后面、漏看的局）都只是“未知牌”：只扣掉看到的牌，概率仍是已知信息下精确的。
//
// 每靴一条统计（数据集「牌靴」）：
//   ranks / maxRank      A … K 各看到几张 / 其中最多的张数（超过 24 就不是 6 副；8 副每种 32 张）
//   seen / unseen        看到的牌数 / 副数 × 52 − 看到的（靴完整且看到最后一局时，就是切牌线后面加烧掉的牌）
//   firstIndex / maxIndex  看到的第一局与最后一局的序号
//   rounds / missed / partial  看到的局数 / 跳过的局数（含第一局之前的）/ 没从开局看起的局数
//   complete             从第 1 局起每局都从开局看到
//   ended                在同一个 seat 里接着看到了下一靴的第 1 局，说明本靴最后一局也看到了
//   usable               complete 且 ended：unseen 才是切牌深度（只看了半靴就停时 complete 也可能为真）
//   bad / badSample      牌面与开奖对不上的局数 / 第一例

/**
 * 校验一局：牌按发牌顺序（闲、庄、闲、庄、补牌）。按规则推出该补几张、谁补，
 * 再与开奖的结果、庄点数、庄对闲对比对。对得上返回 null，否则返回原因
 */
exports.check = (cards, outcome) => {
  const prob = lib('胜率');
  if (!Array.isArray(cards) || cards.length < 4 || cards.length > 6) return `牌数 ${Array.isArray(cards) ? cards.length : 0} 张，应为 4–6 张`;
  let v, r;
  try {
    v = cards.map(prob.value);
    r = cards.map(prob.rank);
  } catch (e) {
    return e.message;
  }
  let pt = (v[0] + v[2]) % 10;
  let bt = (v[1] + v[3]) % 10;
  let n = 4;
  if (pt < 8 && bt < 8) {
    let x = null;
    if (pt <= 5) {
      x = v[n++];
      if (x === undefined) return '闲应补牌，但只有 4 张';
      pt = (pt + x) % 10;
    }
    if (x === null ? bt <= 5 : prob.bankerDraws(bt, x)) {
      const y = v[n++];
      if (y === undefined) return `庄应补牌，但只有 ${cards.length} 张`;
      bt = (bt + y) % 10;
    }
  }
  if (cards.length !== n) return `按规则应发 ${n} 张，实际 ${cards.length} 张`;
  const result = pt > bt ? 'P' : bt > pt ? 'B' : 'T';
  if (outcome.result && outcome.result !== result) return `牌面算出${{ B: '庄', P: '闲', T: '和' }[result]}（闲 ${pt} 庄 ${bt}），开奖为${{ B: '庄', P: '闲', T: '和' }[outcome.result]}`;
  if (outcome.bankerPoint !== null && outcome.bankerPoint !== undefined && Number(outcome.bankerPoint) !== bt) return `牌面算出庄 ${bt} 点，开奖为 ${outcome.bankerPoint} 点`;
  if (!!outcome.playerPair !== (r[0] === r[2])) return `闲对与牌面不符`;
  if (!!outcome.bankerPair !== (r[1] === r[3])) return `庄对与牌面不符`;
  return null;
};

/** 新一靴的统计 */
exports.empty = (t, decks = 8) => ({
  id: lib('台桌').shoeKey(t),
  table: t.table,
  shoe: t.shoe,
  decks,
  seat: t.seat,
  ranks: new Array(13).fill(0),
  maxRank: 0,
  seen: 0,
  unseen: decks * 52,
  firstIndex: null,
  maxIndex: null,
  rounds: 0,
  missed: 0,
  partial: 0,
  complete: false,
  ended: false,
  usable: false,
  bad: 0,
  badSample: null,
});

/**
 * 计入一局（同一局只计一次，由调用方保证）：t 为库「台桌」read() 的结果，problem 为 check() 的结果。
 * 返回新的统计，不修改传入的对象
 */
exports.add = (stat, t, problem = null) => {
  const s = { ...stat, ranks: stat.ranks.slice(), seat: t.seat };
  const prob = lib('胜率');
  for (const c of t.outcome?.cards ?? []) {
    try {
      s.ranks[prob.rank(c)]++;
      s.seen++;
    } catch {
      // 认不出的牌已由 check() 记为对不上
    }
  }
  s.maxRank = Math.max(...s.ranks);
  s.unseen = s.decks * 52 - s.seen;
  if (t.index !== null) {
    if (s.maxIndex === null) s.missed += Math.max(0, t.index - 1);
    else if (t.index > s.maxIndex + 1) s.missed += t.index - s.maxIndex - 1;
    s.firstIndex = s.firstIndex === null ? t.index : Math.min(s.firstIndex, t.index);
    s.maxIndex = s.maxIndex === null ? t.index : Math.max(s.maxIndex, t.index);
  }
  s.rounds++;
  if (t.partial) s.partial++;
  if (problem) {
    s.bad++;
    s.badSample ??= `第 ${t.index ?? t.round} 局：${problem}`;
  }
  s.complete = s.firstIndex === 1 && s.missed === 0 && s.partial === 0;
  s.usable = s.complete && s.ended;
  return s;
};

/** 本靴最后一局也看到了（在同一个 seat 里接着看到了下一靴的第 1 局） */
exports.end = (stat) => ({ ...stat, ended: true, usable: stat.complete });
