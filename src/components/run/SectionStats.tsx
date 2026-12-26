/** 面板里的数据集统计：条数、合计、平均、分组和累计曲线 */
import { useEffect, useState } from 'react';
import type { DatasetStats } from '../../../shared/dataset-stats';
import { t } from '../../../shared/i18n';
import type { PanelSection } from '../../../shared/types';
import { api } from '../../lib/api';
import { useStore } from '../../store';
import { Curve, Tile } from '../DatasetStatsView';

const fmt = (v: number | null | undefined) => (v === null || v === undefined ? '—' : Math.abs(v) >= 1000 ? v.toFixed(0) : String(Math.round(v * 100) / 100));

export function SectionStats({ stats: q }: { stats: NonNullable<PanelSection['stats']> }) {
  const { datasets } = useStore();
  const [stats, setStats] = useState<DatasetStats | null>(null);
  const [error, setError] = useState('');
  const info = datasets.find((d) => d.name === q.dataset && !d.shadowedBy);
  const version = `${info?.rows ?? 0}:${info?.updatedAt ?? 0}`;
  useEffect(() => {
    if (!info) return;
    let live = true;
    api()
      .datasetStats(q.dataset, { value: q.value, groupBy: q.groupBy, filter: q.filter ?? null })
      .then((s) => live && (setStats(s), setError('')))
      .catch((e: Error) => live && setError(e.message));
    return () => void (live = false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [q.dataset, q.value, q.groupBy, q.filter?.field, q.filter?.value, version]);
  if (!info) return <p className="text-[12px] text-slate-500">{t(`数据集「${q.dataset}」未找到`, `Dataset "${q.dataset}" not found`)}</p>;
  if (error) return <p className="text-[12px] text-red-400">{error}</p>;
  if (!stats) return null;
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap gap-1.5">
        <Tile title={t('记录', 'Records')} value={String(stats.matched)} />
        {stats.value && (
          <>
            <Tile title={t(`${q.label || q.value} 合计`, `${q.label || q.value} total`)} value={fmt(stats.value.sum)} />
            <Tile title={t('平均', 'Average')} value={fmt(stats.value.avg)} />
          </>
        )}
        {stats.curve && <Tile title={t('最大回撤', 'Max drawdown')} value={fmt(stats.curve.maxDrawdown)} />}
      </div>
      {stats.groups.length > 0 && q.groupBy && (
        <div className="space-y-0.5 text-[12px]">
          {stats.groups.slice(0, 8).map((g) => (
            <div key={g.key} className="flex gap-2 text-slate-300">
              <span className="w-24 truncate text-slate-400">{g.key || t('（空）', '(empty)')}</span>
              <span className="tabular-nums">{t(`${g.rows} 条`, `${g.rows} record${g.rows === 1 ? '' : 's'}`)}</span>
              {stats.value && <span className="ml-auto tabular-nums">{fmt(g.sum)}</span>}
            </div>
          ))}
        </div>
      )}
      {q.chart && stats.curve && stats.curve.points.length > 1 && <Curve points={stats.curve.points} />}
    </div>
  );
}
