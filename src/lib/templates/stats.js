// 库「统计」：投注记录的汇总。records 为按时间顺序的已结算记录 [{ amount, net }]（net 为空的视为未结算，跳过）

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
  const round2 = (x) => Math.round(x * 100) / 100;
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
