/** 胜率的涨跌：看板用箭头表示。只说明刚过去的一段比再前面一段高还是低，不预测后面 */

/** 正为涨、负为跌，2 为大涨大跌 */
export type TrendLevel = -2 | -1 | 0 | 1 | 2;
export interface Trend {
  level: TrendLevel;
  /** 最近一段、再前面一段各赢几次；凑不满两段时为 null */
  wins: { recent: number; before: number } | null;
  /** 现在连着赢（正）或输（负）了几次 */
  run: number;
}

/** 一段几次 */
export const TREND_SIZE = 10;
const RISE = 2;
const SURGE = 4;
const LONG_RUN = 5;

const toLevel = (d: number, some: number, much: number): TrendLevel => (d >= much ? 2 : d >= some ? 1 : d <= -much ? -2 : d <= -some ? -1 : 0);

/** 按先后排好的输赢（平的不算）：最近 10 次比再前 10 次多赢或少赢 2 次算涨跌，4 次算大涨大跌；连赢连输 5 次也算 */
export function trendOf(values: readonly number[]): Trend {
  const won = values.filter((v) => v !== 0).map((v) => v > 0);
  const turn = won.lastIndexOf(!won.at(-1));
  const run = (won.length - 1 - turn) * (won.at(-1) ? 1 : -1) || 0;
  const count = (list: boolean[]) => list.filter(Boolean).length;
  const wins = won.length < 2 * TREND_SIZE ? null : { recent: count(won.slice(-TREND_SIZE)), before: count(won.slice(-2 * TREND_SIZE, -TREND_SIZE)) };
  const level = Math.abs(run) >= LONG_RUN ? (run > 0 ? 2 : -2) : wins ? toLevel(wins.recent - wins.before, RISE, SURGE) : 0;
  return { level, wins, run };
}

interface Tally {
  wins: number;
  losses: number;
}
/** 每段分出输赢的不到这么多次就不比 */
const ENOUGH = 20;
const POINTS = 5;

/**
 * 几个都到现在为止、一个比一个长的时段（长的包含短的）：最短那段比它前面那段高或低 5 个百分点算涨跌，前面那段也同向变化就是连涨连跌。
 * rates 为拆开后各段的胜率（%），最近的在前；凑不满两段为 null
 */
export function periodTrend(spans: readonly (Tally | undefined)[]): { level: TrendLevel; rates: number[] } | null {
  const rates: number[] = [];
  let [wins, losses] = [0, 0];
  for (const s of spans) {
    if (!s) break;
    const [w, l] = [s.wins - wins, s.losses - losses];
    if (w < 0 || l < 0 || w + l < ENOUGH) break;
    rates.push((100 * w) / (w + l));
    [wins, losses] = [s.wins, s.losses];
  }
  if (rates.length < 2) return null;
  const step = (i: number) => (rates.length > i + 1 ? toLevel(rates[i]! - rates[i + 1]!, POINTS, Infinity) : 0);
  const level = step(0);
  return { level: (level && step(1) === level ? level * 2 : level) as TrendLevel, rates };
}
