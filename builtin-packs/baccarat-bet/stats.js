// 库「统计」：投注记录的汇总。
// summary(records)：[{ amount, net }] 按时间顺序（net 为空的视为未结算，跳过）→ 胜率、回报率、最大回撤、连赢连输
// track(records)：投注记录（「下注决策」写、「投注结算」补）→ 纸面与实盘分开的成绩：
//   期望（每注期望求和，没有抽样噪声，用来比较策略）、实际盈亏、标准差、z = (实际 − 期望) / 标准差，
//   以及按现在的平均优势，还要多少局才能在 2 个标准差上确认“实际为正”。
//   纸面的实际为计算盈亏；实盘的实际为平台盈亏（只算有平台数据的局，核对局数）。z 长期在 ±2 以内说明计算、数据和执行都对

const round2 = (x) => Math.round(x * 100) / 100;

exports.summary = (records) => {
  let count = 0, wins = 0, losses = 0, pushes = 0, turnover = 0, net = 0, peak = 0, maxDrawdown = 0;
  let run = 0, longestWin = 0, longestLoss = 0;
  for (const r of records) {
    if (typeof r.net !== 'number') continue;
    count++;
    turnover += Number(r.amount) || 0;
    net += r.net;
    if (net > peak) peak = net;
    if (peak - net > maxDrawdown) maxDrawdown = peak - net;
    if (r.net > 0) {
      wins++;
      run = run > 0 ? run + 1 : 1;
    } else if (r.net < 0) {
      losses++;
      run = run < 0 ? run - 1 : -1;
    } else pushes++;
    longestWin = Math.max(longestWin, run);
    longestLoss = Math.max(longestLoss, -run);
  }
  return {
    count,
    wins,
    losses,
    pushes,
    winRate: wins + losses ? round2((wins / (wins + losses)) * 100) : null, // 百分比，不含退回
    turnover: round2(turnover),
    net: round2(net),
    roi: turnover ? round2((net / turnover) * 100) : null, // 净输赢占投注额的百分比
    peak: round2(peak),
    maxDrawdown: round2(maxDrawdown),
    longestWin,
    longestLoss,
  };
};

/** 期望、实际、方差 → 成绩 */
exports.score = (n, ev, actual, variance) => {
  const sd = Math.sqrt(variance);
  // 按平均每局的期望与方差，要多少局才能让期望达到 2 个标准差：n ≥ 4·v / μ²
  const need = n && ev > 0 ? Math.ceil((4 * (variance / n)) / (ev / n) ** 2) : null;
  return {
    期望: round2(ev),
    实际: round2(actual),
    标准差: round2(sd),
    z: sd > 0 ? round2((actual - ev) / sd) : null,
    结论: need === null ? '期望不为正' : need <= n ? '已可确认期望为正（2 个标准差）' : `还差约 ${need - n} 局`,
  };
};

exports.track = (records) => {
  const by = (mode) => records.filter((r) => r.mode === mode && typeof r.net === 'number');
  const sum = (rs, f) => rs.reduce((a, r) => a + (Number(f(r)) || 0), 0);
  const paper = by('纸面');
  const real = by('实盘');
  const checked = real.filter((r) => typeof r.platformNet === 'number');
  return {
    纸面: { 局数: paper.length, 注额: round2(sum(paper, (r) => r.amount)), 返水: round2(sum(paper, (r) => r.rebate)), ...exports.score(paper.length, sum(paper, (r) => r.ev), sum(paper, (r) => r.net), sum(paper, (r) => r.variance)) },
    实盘: {
      局数: real.length,
      注额: round2(sum(real, (r) => r.amount)),
      计算盈亏: round2(sum(real, (r) => r.net)),
      返水: round2(sum(real, (r) => r.rebate)),
      未确认: real.filter((r) => r.confirmed === false).length,
      核对局数: checked.length,
      ...exports.score(checked.length, sum(checked, (r) => r.ev), sum(checked, (r) => r.platformNet), sum(checked, (r) => r.variance)),
    },
  };
};
