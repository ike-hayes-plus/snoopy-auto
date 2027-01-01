/**
 * 数据集统计视图（通用）：选筛选字段、分组字段、数值字段，显示汇总、分组表与累计曲线。
 */
import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { DatasetStats, StatsQuery } from '../../shared/dataset-stats';
import { api } from '../lib/api';
import { clock } from '../lib/time';
import { Select } from './ui';
import { lang, t } from '../../shared/i18n';

/** 每个数据集上次的统计设置（弹窗关闭后保留） */
const lastQuery = new Map<string, StatsQuery>();
const EMPTY: StatsQuery = { filter: null, groupBy: '', value: '' };

const locale = () => (lang() === 'en' ? 'en-US' : 'zh-CN');
const num = (v: number | null | undefined) => (v === null || v === undefined ? '—' : v.toLocaleString(locale(), { maximumFractionDigits: 2 }));
const label = (key: string) => (key === '' ? t('（空）', '(empty)') : key);

export function DatasetStatsView({ name, version }: { name: string; version: string }) {
  const [query, setQuery] = useState<StatsQuery>(() => lastQuery.get(name) ?? EMPTY);
  const [stats, setStats] = useState<DatasetStats | null>(null);
  const [error, setError] = useState('');

  useEffect(() => {
    lastQuery.set(name, query);
    let live = true;
    api()
      .datasetStats(name, query)
      .then((s) => live && (setStats(s), setError('')))
      .catch((e: Error) => live && setError(e.message));
    return () => void (live = false);
  }, [name, query, version]);

  const fields = stats?.fields ?? [];
  const filterField = fields.find((f) => f.name === query.filter?.field);
  const set = (patch: Partial<StatsQuery>) => setQuery((q) => ({ ...q, ...patch }));

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-auto p-4 text-[12px]">
      <div className="flex flex-wrap items-center gap-2 text-slate-400">
        <span>{t('筛选', 'Filter')}</span>
        <Select
          aria-label={t('筛选字段', 'Filter field')}
          className="w-36"
          value={query.filter?.field ?? ''}
          onChange={(e) => {
            const f = fields.find((x) => x.name === e.target.value);
            set({ filter: f ? { field: f.name, value: f.values[0] ?? '' } : null });
          }}
        >
          <option value="">{t('（全部记录）', '(All records)')}</option>
          {fields
            .filter((f) => !f.more)
            .map((f) => (
              <option key={f.name}>{f.name}</option>
            ))}
        </Select>
        {query.filter && (
          <Select aria-label={t('筛选值', 'Filter value')} className="w-36" value={query.filter.value} onChange={(e) => set({ filter: { field: query.filter!.field, value: e.target.value } })}>
            {(filterField?.values ?? [query.filter.value]).map((v) => (
              <option key={v} value={v}>
                {label(v)}
              </option>
            ))}
          </Select>
        )}
        <span className="ml-3">{t('分组', 'Group by')}</span>
        <Select aria-label={t('分组字段', 'Group-by field')} className="w-36" value={query.groupBy} onChange={(e) => set({ groupBy: e.target.value })}>
          <option value="">{t('（不分组）', '(No grouping)')}</option>
          {fields.map((f) => (
            <option key={f.name}>{f.name}</option>
          ))}
        </Select>
        <span className="ml-3">{t('数值', 'Value')}</span>
        <Select aria-label={t('数值字段', 'Value field')} className="w-36" value={query.value} onChange={(e) => set({ value: e.target.value })}>
          <option value="">{t('（不统计数值）', '(No value)')}</option>
          {fields
            .filter((f) => f.numeric)
            .map((f) => (
              <option key={f.name}>{f.name}</option>
            ))}
        </Select>
      </div>

      {error && <p className="text-red-400">{error}</p>}
      {stats && (
        <>
          <div className="flex flex-wrap gap-2">
            <Tile title={t('记录', 'Records')} value={stats.matched === stats.total ? num(stats.total) : `${num(stats.matched)} / ${num(stats.total)}`} />
            {stats.value && (
              <>
                <Tile title={t(`${query.value} 合计`, `${query.value} total`)} value={num(stats.value.sum)} />
                <Tile title={t('平均', 'Average')} value={num(stats.value.avg)} />
                <Tile title={t('最小', 'Min')} value={num(stats.value.min)} />
                <Tile title={t('最大', 'Max')} value={num(stats.value.max)} />
              </>
            )}
            {stats.curve && stats.curve.points.length > 1 && (
              <>
                <Tile title={t('累计最高', 'Peak')} value={num(stats.curve.peak)} />
                <Tile title={t('最大回撤', 'Max drawdown')} value={num(stats.curve.maxDrawdown)} />
              </>
            )}
          </div>

          {stats.curve && stats.curve.points.length > 1 && (
            <section>
              <h3 className="mb-1 text-[12px] font-medium text-slate-300">{t(`${query.value} 累计（按记录顺序）`, `${query.value} cumulative (in record order)`)}</h3>
              <Curve points={stats.curve.points} />
            </section>
          )}

          {query.groupBy && (
            <table className="w-max min-w-[480px] border-collapse">
              <thead className="text-left text-slate-400">
                <tr>
                  {[query.groupBy, t('条数', 'Count'), t('占比', 'Share'), ...(stats.value ? [t('合计', 'Total'), t('平均', 'Average'), t('最小', 'Min'), t('最大', 'Max')] : [])].map((c, i) => (
                    <th key={c} className={`border-b border-line px-2.5 py-1.5 font-medium ${i ? 'text-right' : ''}`}>
                      {c}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody className="font-mono text-slate-200">
                {stats.groups.map((g) => (
                  <tr key={g.key} className="hover:bg-white/5">
                    <td className="border-b border-line/50 px-2.5 py-1">{label(g.key)}</td>
                    <td className="border-b border-line/50 px-2.5 py-1 text-right">{num(g.rows)}</td>
                    <td className="border-b border-line/50 px-2.5 py-1 text-right">{((g.rows / Math.max(1, stats.matched)) * 100).toFixed(1)}%</td>
                    {stats.value &&
                      [g.sum, g.avg, g.min, g.max].map((v, i) => (
                        <td key={i} className="border-b border-line/50 px-2.5 py-1 text-right">
                          {g.count ? num(v) : '—'}
                        </td>
                      ))}
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          {stats.moreGroups && <p className="text-slate-500">{t('分组过多，只显示条数最多的 100 组。', 'Too many groups; showing the 100 largest.')}</p>}
          {!query.groupBy && !query.value && <p className="text-slate-500">{t('选择分组字段可按取值计数（如结果、类别）；选择数值字段可看合计与累计曲线（如输赢）。', 'Pick a group-by field to count by value (e.g. result, category); pick a value field to see totals and a cumulative curve (e.g. win/loss).')}</p>}
        </>
      )}
    </div>
  );
}

export function Tile({ title, value }: { title: string; value: ReactNode }) {
  return (
    <div className="min-w-[96px] rounded-md border border-line bg-field px-3 py-2">
      <div className="text-[11px] text-slate-500">{title}</div>
      <div className="mt-0.5 font-mono text-[15px] text-slate-100">{value}</div>
    </div>
  );
}

const W = 1000;
const H = 220;
const PAD = { l: 64, r: 16, t: 12, b: 24 };
/** 有时间时：底下多一行时间，上面多一行“停了多久” */
const LINE = 16;
const TICKS = 5;
/** 两个“停了多久”之间至少隔这么宽，挤不下时留停得久的 */
const PAUSE_GAP = 90;

const pauseText = (ms: number) => {
  const min = Math.round(ms / 60_000);
  if (min < 60) return t(`停 ${min} 分钟`, `${min} min pause`);
  const h = Math.round(min / 60);
  return h < 48 ? t(`停 ${h} 小时`, `${h} h pause`) : t(`停 ${Math.round(h / 24)} 天`, `${Math.round(h / 24)} d pause`);
};

/** 累计曲线：0 基线；悬停显示第几条与累计值。点里有 ref 时另画一条灰色虚线作参照；有 at（时间）时横轴仍按条数，另标出时间和停了多久 */
export function Curve({ points, label: name = '', refLabel = '', unit = t('条', ''), pauses = [] }: { points: { n: number; y: number; ref?: number; at?: number }[]; pauses?: { n: number; ms: number }[]; label?: string; refLabel?: string; unit?: string }) {
  const svg = useRef<SVGSVGElement>(null);
  const [hover, setHover] = useState<number | null>(null);
  const maxN = points[points.length - 1]!.n || 1;
  const hasRef = points[0]!.ref !== undefined;
  const ys = points.flatMap((p) => (hasRef ? [p.y, p.ref!] : [p.y]));
  const lo = Math.min(0, ...ys);
  const hi = Math.max(0, ...ys);
  const span = hi - lo || 1;
  const x = (n: number) => PAD.l + (n / maxN) * (W - PAD.l - PAD.r);
  const timed = points.some((p) => p.at);
  const top = PAD.t + (pauses.length ? LINE : 0);
  const bottom = top + H - PAD.t - PAD.b;
  const height = bottom + PAD.b + (timed ? LINE : 0);
  const y = (v: number) => top + ((hi - v) / span) * (bottom - top);
  const p = hover === null ? null : points[hover]!;

  const onMove = (e: React.MouseEvent) => {
    const r = svg.current!.getBoundingClientRect();
    const n = ((e.clientX - r.left) / r.width * W - PAD.l) / (W - PAD.l - PAD.r) * maxN;
    let best = 0;
    for (let i = 1; i < points.length; i++) if (Math.abs(points[i]!.n - n) < Math.abs(points[best]!.n - n)) best = i;
    setHover(best);
  };

  // 刻度落在真有的点上；日期只在换天时写
  const ticks = timed ? [...new Set(Array.from({ length: TICKS + 1 }, (_, i) => points.find((q) => q.at && q.n >= (maxN * i) / TICKS)!))] : [];
  const shown: typeof pauses = [];
  for (const q of [...pauses].sort((a, b) => b.ms - a.ms)) if (shown.every((s) => Math.abs(x(s.n) - x(q.n)) >= PAUSE_GAP)) shown.push(q);

  const when = p?.at ? t(`第 ${p.n.toLocaleString('zh-CN')} ${unit} · ${clock(p.at)}`, `Record ${p.n.toLocaleString('en-US')} · ${clock(p.at)}`) : '';
  const values = p && `${name}${name && ' '}${num(p.y)}${hasRef ? ` · ${refLabel} ${num(p.ref)}` : ''}`;
  const tip = p && (when ? [when, values!] : [t(`第 ${p.n.toLocaleString('zh-CN')} ${unit}：${values}`, `Record ${p.n.toLocaleString('en-US')}: ${values}`)]);
  const tipW = tip ? Math.max(...tip.map((l) => l.length)) * 7.5 + 16 : 0;
  const tipX = p ? (x(p.n) + 10 + tipW > W ? x(p.n) - 10 - tipW : x(p.n) + 10) : 0;

  return (
    <>
    {hasRef && (
      <div className="mb-1 flex gap-4 text-[12px] text-slate-300">
        <span className="inline-flex items-center gap-1.5"><svg width="18" height="4"><line x1="0" x2="18" y1="2" y2="2" stroke="#60a5fa" strokeWidth="2" /></svg>{name}</span>
        <span className="inline-flex items-center gap-1.5"><svg width="18" height="4"><line x1="0" x2="18" y1="2" y2="2" stroke="#94a3b8" strokeWidth="2" strokeDasharray="5 4" /></svg>{refLabel}</span>
      </div>
    )}
    <svg ref={svg} viewBox={`0 0 ${W} ${height}`} className="w-full" role="img" aria-label={t('累计曲线', 'Cumulative curve')} onMouseMove={onMove} onMouseLeave={() => setHover(null)}>
      <g fontSize="11" fill="#64748b">
        {[hi, 0, lo].filter((v, i, a) => a.indexOf(v) === i).map((v) => (
          <g key={v}>
            <line x1={PAD.l} x2={W - PAD.r} y1={y(v)} y2={y(v)} stroke={v === 0 ? 'rgba(148,163,184,0.45)' : 'rgba(148,163,184,0.15)'} />
            <text x={PAD.l - 8} y={y(v) + 4} textAnchor="end">
              {num(v)}
            </text>
          </g>
        ))}
        {!timed && <text x={PAD.l} y={bottom + 18}>0</text>}
        <text x={W - PAD.r} y={bottom + 18} textAnchor="end">
          {t(`${maxN.toLocaleString('zh-CN')} ${unit}`, `${maxN.toLocaleString('en-US')} record${maxN === 1 ? '' : 's'}`)}
        </text>
        {ticks.map((q, i) => {
          const end = q.n === maxN;
          const anchor = end ? 'end' : i ? 'middle' : 'start';
          return (
            <g key={q.n} textAnchor={anchor}>
              {!end && <text x={x(q.n)} y={bottom + 18}>{q.n.toLocaleString(locale())}</text>}
              <text x={x(q.n)} y={bottom + 18 + LINE}>{clock(q.at!, ticks[i - 1]?.at)}</text>
            </g>
          );
        })}
        {shown.map((q) => (
          <g key={q.n}>
            <line x1={x(q.n - 0.5)} x2={x(q.n - 0.5)} y1={top} y2={bottom} stroke="rgba(148,163,184,0.45)" strokeDasharray="3 4" />
            <text x={Math.min(Math.max(x(q.n), PAD.l + 30), W - PAD.r - 30)} y={top - 6} textAnchor="middle">{pauseText(q.ms)}</text>
          </g>
        ))}
      </g>
      {hasRef && <polyline fill="none" stroke="#94a3b8" strokeWidth="2" strokeDasharray="5 4" points={points.map((q) => `${x(q.n)},${y(q.ref!)}`).join(' ')} />}
      <polyline fill="none" stroke="#60a5fa" strokeWidth="2" strokeLinejoin="round" points={points.map((q) => `${x(q.n)},${y(q.y)}`).join(' ')} />
      {p && (
        <g pointerEvents="none">
          <line x1={x(p.n)} x2={x(p.n)} y1={top} y2={bottom} stroke="rgba(148,163,184,0.5)" />
          <circle cx={x(p.n)} cy={y(p.y)} r="4" fill="#60a5fa" stroke="#111827" strokeWidth="2" />
          <rect x={tipX} y={top} width={tipW} height={tip!.length * LINE + 8} rx="4" fill="#0b1220" stroke="rgba(148,163,184,0.35)" />
          {tip!.map((l, i) => (
            <text key={i} x={tipX + 8} y={top + 16 + i * LINE} fontSize="12" fill="#e2e8f0">
              {l}
            </text>
          ))}
        </g>
      )}
    </svg>
    </>
  );
}
