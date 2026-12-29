/** 胜率旁边的涨跌箭头：单箭头是涨跌，加粗的双箭头是大涨大跌；没有明显变化的不画。悬停看怎么算的 */
import { ArrowDown, ArrowUp, ChevronsDown, ChevronsUp } from 'lucide-react';
import { t } from '../../shared/i18n';
import { TREND_SIZE, type Trend, type TrendLevel } from '../../shared/trend';
import { cx } from './ui';

export function TrendMark({ level, title }: { level: TrendLevel; title: string }) {
  if (!level) return null;
  const strong = Math.abs(level) === 2;
  const Icon = level > 0 ? (strong ? ChevronsUp : ArrowUp) : strong ? ChevronsDown : ArrowDown;
  const name = level > 0 ? (strong ? t('大涨', 'Rising sharply') : t('涨', 'Rising')) : strong ? t('大跌', 'Falling sharply') : t('跌', 'Falling');
  return (
    <span role="img" aria-label={name} title={`${name}：${title}`} className={cx('ml-1 inline-flex align-[-2px]', level > 0 ? 'text-emerald-400' : 'text-red-400')}>
      <Icon size={strong ? 15 : 12} strokeWidth={strong ? 3.5 : 2} />
    </span>
  );
}

/** 按先后算的涨跌（见 shared/trend.ts 的 trendOf） */
export function RecentTrend({ trend: { level, wins, run } }: { trend: Trend }) {
  const parts = [
    wins && t(`最近 ${TREND_SIZE} 次赢 ${wins.recent} 次，再前 ${TREND_SIZE} 次赢 ${wins.before} 次`, `won ${wins.recent} of the last ${TREND_SIZE}, ${wins.before} of the ${TREND_SIZE} before`),
    Math.abs(run) > 1 && (run > 0 ? t(`现在连赢 ${run} 次`, `${run} wins in a row`) : t(`现在连输 ${-run} 次`, `${-run} losses in a row`)),
  ];
  return <TrendMark level={level} title={parts.filter(Boolean).join(t('；', '; '))} />;
}
