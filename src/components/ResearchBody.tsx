/**
 * 看板里的「分析」：分析模式收集的全部数据上，各方案的成绩对比。和意向、实盘放在同一个窗口里看，数据各存各的。
 */
import { Download } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { t } from '../../shared/i18n';
import { ALL_KINDS, sortRows, stillNeeded, type Research, type ResearchPeriodRow, type ResearchQuery, type ResearchRow, type ResearchSort, type ResearchState, type ResearchView } from '../../shared/research';
import { periodTrend } from '../../shared/trend';
import { api, errorText } from '../lib/api';
import { useStore } from '../store';
import { num, signed, Table, winRate, type TableHead } from './Dashboard';
import { Tile } from './DatasetStatsView';
import { TrendMark } from './TrendMark';
import { Button, Select } from './ui';

const units = (u: Research['units']) => ({ source: u.source || t('来源', ' sources'), series: u.series || t('组', ' series'), item: u.item || t('条', ' items') });

export function researchStatus(s: ResearchState, spec: Research): string {
  const u = units(spec.units);
  return `${s.message} · ${s.vendor} ${num(s.sources)} ${u.source} · ${num(s.series)} ${u.series} · ${num(s.items)} ${u.item}`;
}

/** 扣掉误差后能不能下结论；前后两半方向不一致的也不算数 */
function verdict(r: ResearchRow): string {
  if (r.per100 === null) return t('只看胜率', 'Win rate only');
  if (r.margin === null) return t('数据太少', 'Too little data');
  if (r.per100 - r.margin > 0) return (r.firstHalf ?? 0) > 0 && (r.secondHalf ?? 0) > 0 ? t('目前是赚的', 'Ahead so far') : t('前后不一致', 'Halves disagree');
  if (r.per100 + r.margin < 0) return t('亏', 'Losing');
  return t('还看不出', 'Unclear');
}

/** 验证段的结论：训练段先说得上赚，验证段又赚，才算数 */
function checked(r: ResearchRow, trained: ResearchRow | undefined): string {
  const ahead = (x: ResearchRow | undefined) => !!x && x.per100 !== null && x.margin !== null && x.per100 - x.margin > 0;
  if (!ahead(trained)) return t('训练段就没过', 'Failed in training');
  if (r.margin === null || r.per100 === null) return t('数据太少', 'Too little data');
  if (ahead(r)) return t('验证通过', 'Confirmed');
  return r.per100 + r.margin < 0 ? t('没通过', 'Not confirmed') : t('还看不出', 'Unclear');
}

/** 分出输赢的不到这么多次时，胜率的误差超过 ±10 个百分点 */
const ENOUGH = 100;
const periodCell = (r: ResearchPeriodRow | undefined) => {
  const n = r ? r.wins + r.losses : 0;
  if (!r || !n) return '—';
  const p = r.wins / n;
  return `${winRate(r)} ${n < ENOUGH ? t('太少', 'too few') : `±${(196 * Math.sqrt((p * (1 - p)) / n)).toFixed(1)}`} · ${num(n)}`;
};

/** 最短的时段比它前面那段涨了还是跌了 */
function PeriodTrend({ spans }: { spans: (ResearchPeriodRow | undefined)[] }) {
  const trend = periodTrend(spans);
  if (!trend) return null;
  const [now, ...before] = trend.rates.map((x) => `${x.toFixed(1)}%`);
  return <TrendMark level={trend.level} title={t(`这一段 ${now}，往前依次是 ${before.join('、')}`, `${now} now; before that ${before.join(', ')}`)} />;
}

/** 每个方案一行、每个时段一列；先后和上面的表一致 */
function Periods({ periods, rows, item, series }: { periods: { label: string }[]; rows: ResearchPeriodRow[][]; item: string; series: string }) {
  const longest = rows.at(-1) ?? [];
  if (!longest.length) return null;
  const of = rows.map((l) => new Map(l.map((r) => [r.name, r])));
  return (
    <section aria-label={t('各时段对比', 'By period')}>
      <h3 className="mb-1.5 text-[13px] font-medium text-slate-200">{t('各时段对比（胜率 ± 误差 · 分出输赢的次数）', 'By period (win rate ± margin · decided count)')}</h3>
      <Table
        head={[{ label: t('方案', 'Plan'), right: false }, ...periods.map((p) => ({ label: p.label, right: true }))]}
        rows={longest.map((r) => {
          const cells = of.map((m) => m.get(r.name));
          return [r.name, ...cells.map((c, i) => (i ? periodCell(c) : <>{periodCell(c)}<PeriodTrend spans={cells.slice(0, 3)} /></>))];
        })}
      />
      <p className="mt-1.5 text-slate-500">
        {t(
          `不到 ${ENOUGH} ${item}写“太少”，那时的胜率基本是运气。各时段是重叠的：短的包含在长的里面，不能当作几次独立的印证。近 2 天以内按每一${item}的时间算（10 分钟一段），更长的按${series}开始的时间算。`,
          `Below ${ENOUGH} is marked "too few": the win rate is mostly luck. Periods overlap, so they do not confirm each other. Up to 2 days uses each item's own time (10-minute steps); longer periods go by when the series started.`,
        )}
      </p>
    </section>
  );
}

/** 自动刷新至少隔这么久 */
const REFRESH_MS = 10_000;
/** 最近一次的结果 */
let kept: { query: string; view: ResearchView } | null = null;

export function ResearchBody({ spec, since, periods }: { spec: Research; since: number | null; periods: { label: string; since: number | null }[] }) {
  const { research: state, run } = useStore();
  const [vendor, setVendor] = useState('');
  const [kind, setKind] = useState(ALL_KINDS);
  const [source, setSource] = useState('');
  const [part, setPart] = useState<ResearchQuery['part']>('train');
  const [splits, setSplits] = useState(0);
  const query = JSON.stringify([since, vendor, source, kind, part, splits]);
  // 同一个查询关掉再打开：先显示上次的，再换成新的
  const [view, setView] = useState<ResearchView | null>(kept?.query === query ? kept.view : null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(true);
  const load = useRef<{ wanted: string; running: boolean; again: ReturnType<typeof setTimeout> | null }>({ wanted: query, running: false, again: null });
  const refresh = useRef(() => {});
  refresh.current = () => {
    const l = load.current;
    if (l.again) clearTimeout(l.again);
    l.again = null;
    l.running = true;
    setBusy(true);
    const current = () => l.wanted === query;
    api()
      .researchView({ since, vendor, source, kind, part, periods: periods.map((p) => p.since) })
      .then((v) => current() && ((kept = { query, view: v }), setView(v), setError('')))
      .catch((e: unknown) => current() && setError(errorText(e)))
      .finally(() => current() && ((l.running = false), setBusy(false)));
  };
  // 换了条件立刻取
  useEffect(() => {
    load.current.wanted = query;
    refresh.current();
  }, [query]);
  // 收集、评分一有进展就会推送状态：隔一会儿合起来取一次，不排队
  useEffect(() => {
    const l = load.current;
    const later = () => setTimeout(() => (l.running ? (l.again = later()) : refresh.current()), REFRESH_MS);
    l.again ??= later();
  }, [state]);
  useEffect(() => () => {
    if (load.current.again) clearTimeout(load.current.again);
  }, []);

  const split = async (on: boolean, win: Window) => {
    if (!on && !win.confirm(t('要把训练和验证两段合回一份吗？\n\n点“OK”：不再分段，数据一条都不会删。以后可以重新划分，分界会按那时的数据重新算。\n点“Cancel”：保持现在的分段。\n\n如果已经看过验证段的成绩，建议不要取消：重新划分后，看过的数据可能又被拿来当验证，结果就不可信了。', 'Merge training and validation back into one?\n\nOK: no more split. No data is deleted. You can split again later; the cut-off is then worked out from the data at that time.\nCancel: keep the current split.\n\nIf you have already looked at the validation results, it is better not to: after splitting again, data you have seen may be used for validation, and the result would not be reliable.'))) return;
    await run(() => api().splitResearch(on));
    setPart('train');
    setSplits((n) => n + 1);
  };
  const u = units(spec.units);
  const r = view?.report;
  const hours = r?.from && r.to ? (r.to - r.from) / 3600_000 : 0;
  return (
    <div className="min-h-0 flex-1 space-y-4 overflow-auto p-4 text-[12px]">
      {spec.note && <p className="text-slate-400">{spec.note}</p>}
      <div className="flex flex-wrap items-center gap-2">
        {r && r.vendors.length > 1 && (
          <Select aria-label={t('厂商', 'Vendor')} className="w-40" value={vendor} onChange={(e) => (setVendor(e.target.value), setSource(''))}>
            <option value="">{t('全部厂商', 'All vendors')}</option>
            {r.vendors.map((v) => (
              <option key={v}>{v}</option>
            ))}
          </Select>
        )}
        {r && r.kinds.length > 1 && (
          <Select aria-label={t('类型', 'Type')} className="w-44" value={kind} onChange={(e) => (setKind(e.target.value), setSource(''))}>
            <option value={ALL_KINDS}>{t('全部类型', 'All types')}</option>
            {spec.kinds.some((k) => k.base) && <option value="">{spec.kindsLabel || t('规则相同的类型', 'Types with the same rules')}</option>}
            {r.kinds.map((k) => (
              <option key={k}>{k}</option>
            ))}
          </Select>
        )}
        <Select aria-label={u.source} className="w-52" value={source} onChange={(e) => setSource(e.target.value)}>
          <option value="">{t(`全部${u.source}`, 'All sources')}</option>
          {r?.sourceNames.map((v) => (
            <option key={v}>{v}</option>
          ))}
        </Select>
        {r?.split && (
          <Select aria-label={t('数据分段', 'Data split')} className="w-52" value={part} onChange={(e) => setPart(e.target.value as ResearchQuery['part'])}>
            <option value="train">{t(`训练：找规则用（${num(r.split.train)} ${u.item}）`, `Training (${num(r.split.train)}${u.item})`)}</option>
            <option value="test">{t(`验证：选定后再看（${num(r.split.test)} ${u.item}）`, `Validation (${num(r.split.test)}${u.item})`)}</option>
            <option value="all">{t('两段合起来', 'Both')}</option>
          </Select>
        )}
        {r && (
          <Button className="h-7 px-2.5 text-[12px]" title={r.split ? t('把两段合回一份，不删数据', 'Merge both parts back into one; no data is deleted') : t('按时间分：前七成用来找规则、调参数，之后的和以后新收的只用来验证。分界定下来就不动', 'Split by time: the first 70% is for finding and tuning rules; the rest, plus anything collected later, is only for validation. The cut-off stays fixed')} onClick={(e) => void split(!r.split, e.currentTarget.ownerDocument.defaultView!)}>
            {r.split ? t('取消划分', 'Remove split') : t('划分训练 / 验证', 'Split training / validation')}
          </Button>
        )}
        {busy && r && <span className="text-slate-500">{t('正在更新…', 'Updating…')}</span>}
        <span className="text-slate-400">{state.on ? state.message : t('分析模式没有开启，下面是已经收集的数据', 'Analysis mode is off; showing data collected so far')}</span>
        <Button className="ml-auto h-7 px-2.5 text-[12px]" onClick={() => void run(() => api().exportResearch())}>
          <Download size={13} />
          {t('导出全部原始数据', 'Export all raw data')}
        </Button>
      </div>
      {error && <p className="text-red-400">{error}</p>}
      {busy && !error && !r && <p className="text-slate-400">{t('正在统计…', 'Working out the results…')}</p>}
      {r && (
        <>
          <div className="grid grid-cols-[repeat(auto-fill,minmax(132px,1fr))] gap-2">
            <Tile title={u.source} value={num(r.sources)} />
            <Tile title={u.series} value={num(r.series)} />
            <Tile title={u.item} value={num(r.items)} />
            <Tile title={t('时间跨度（小时）', 'Time span (hours)')} value={hours.toFixed(1)} />
            {r.pending > 0 && <Tile title={t('还在计算', 'Still scoring')} value={`${num(r.pending)} ${u.series}`} />}
          </div>
          <ul aria-label={t('已收集的全部数据', 'Everything collected')} className="space-y-1 text-slate-400">
            {view.stock.map((v) => (
              <li key={v.vendor}>
                <span className="text-slate-200">{v.vendor}</span>
                {t(` 一共 ${num(v.sources)} ${u.source} · ${num(v.series)} ${u.series} · ${num(v.items)} ${u.item}`, `: ${num(v.sources)}${u.source}, ${num(v.series)}${u.series}, ${num(v.items)}${u.item}`)}
                {spec.kinds.length > 0 && `（${v.kinds.map((k) => `${k.name || t('还不知道名称', 'Name unknown')} ${num(k.sources)}`).join('、')}）`}
              </li>
            ))}
          </ul>
          {r.split && (
            <p className="text-slate-400">
              {t(`分界：${new Date(r.split.at).toLocaleString('zh-CN', { hour12: false })}。`, `Cut-off: ${new Date(r.split.at).toLocaleString('en-US')}. `)}
              {part === 'test'
                ? t('照验证段再改规则，它就不再是没见过的数据了；要改就等新数据。', 'If you change rules based on this segment, it is no longer unseen data; wait for new data instead.')
                : part === 'train'
                  ? t('在这一段里挑规则、调参数，“还差”都够了、选定以后再去看验证段。', 'Pick and tune rules here; look at validation only once “Still needed” is met and your choice is final.')
                  : ''}
            </p>
          )}
          {r.rows.length ? <Rows rows={r.rows} trained={r.split && part === 'test' ? r.trained : undefined} /> : <p className="text-slate-500">{t('还没有能比较的数据。', 'Nothing to compare yet.')}</p>}
          <Periods periods={periods} rows={view.periods} item={u.item} series={u.series} />
          {r.acts.length > 0 && (
            <section>
              <h3 className="mb-1.5 text-[13px] font-medium text-slate-200">{t('自己的记录，和同一方案在收集数据上的成绩对比', 'Your own records, next to the same plan on collected data')}</h3>
              <Table
                head={[t('方式', 'Mode'), t('方案', 'Plan'), t('参与', 'Acted'), t('胜率', 'Win rate'), t('每 100 输赢', 'Per 100'), t('误差 ±', 'Margin ±'), t('理论', 'Theory'), t('收集数据上', 'On collected data'), t('误差 ±', 'Margin ±')].map((label, i) => ({ label, right: i > 1 }))}
                rows={r.acts.map((a) => {
                  const same = r.rows.find((x) => x.name === a.name);
                  return [a.mode, a.name, num(a.acted), winRate(a), per100(a.per100), margin(a), per100(a.expected), same ? per100(same.per100) : '—', same ? margin(same) : '—'];
                })}
              />
            </section>
          )}
          <p className="text-slate-500">
            {t(
              `“误差”是 95% 的范围：每 100 的输赢加减误差之后仍大于 0，且前后两半都赚，才写“目前是赚的”。同时比较 ${r.rows.length} 个，碰巧有一个超出误差并不稀奇，要看它在之后新收集的数据上是否还成立。默认按“每 100 输赢减去误差”从高到低排，数据少、碰巧赢得多的排不到前面；点表头可以换一列排。“还差”是大约还要参与多少次才能下结论。`,
              `"Margin" is the 95% range: a plan is "Ahead so far" only if its result per 100 stays above 0 after the margin and both halves are positive. With ${r.rows.length} plans compared at once, one exceeding the margin by chance is not unusual; check that it still holds on data collected later. Plans are ranked by result per 100 minus the margin, so lucky plans with little data do not rise to the top; click a column header to sort by it. "Still needed" is roughly how many more times a plan must act before it can be judged.`,
            )}
            {view.params && t(` 参数：${view.params}。`, ` Parameters: ${view.params}.`)}
          </p>
          {view.saved.map((s) => (
            <details key={s.id} className="rounded-md border border-line p-2.5">
              <summary className="cursor-pointer text-slate-300">
                {t(`${new Date(s.at).toLocaleString('zh-CN', { hour12: false })} 改动前的结论（${num(s.report.items)} ${u.item}）`, `Results before the change on ${new Date(s.at).toLocaleString('en-US')} (${num(s.report.items)}${u.item})`)}
              </summary>
              <div className="mt-2 space-y-2">
                {s.params && <p className="text-slate-500">{s.params}</p>}
                <Rows rows={s.report.rows} />
              </div>
            </details>
          ))}
        </>
      )}
    </div>
  );
}

const per100 = (v: number | null) => (v === null ? '—' : signed(v));
const margin = (r: ResearchRow) => (r.margin === null ? '—' : num(r.margin));

const needed = (r: ResearchRow) => {
  const n = stillNeeded(r);
  return n === null ? '—' : n ? t(`约 ${num(n)}`, `~${num(n)}`) : t('够了', 'Enough');
};

function Rows({ rows, trained }: { rows: ResearchRow[]; trained?: ResearchRow[] }) {
  const [sort, setSort] = useState<ResearchSort | null>(null);
  // 点一下从大到小，再点从小到大，再点回到默认
  const next = (by: ResearchSort['by']) => setSort(sort?.by !== by ? { by, up: false } : sort.up ? null : { by, up: true });
  const column = (by: ResearchSort['by'], label: string): TableHead => ({ label, right: true, onSort: () => next(by), ...(sort?.by === by && { sorted: sort.up ? 'ascending' : 'descending' }) });
  const head: TableHead[] = [
    { label: t('方案', 'Plan'), right: false },
    column('acted', t('参与', 'Acted')),
    column('winRate', t('胜率', 'Win rate')),
    column('per100', t('每 100 输赢', 'Per 100')),
    column('margin', t('误差 ±', 'Margin ±')),
    column('expected', t('理论', 'Theory')),
    column('firstHalf', t('前一半', '1st half')),
    column('secondHalf', t('后一半', '2nd half')),
    column('needed', t('还差', 'Still needed')),
    ...(trained ? [{ label: t('训练段', 'Training'), right: true }] : []),
    { label: t('结论', 'Verdict'), right: false },
  ];
  return (
    <Table
      head={head}
      rows={(sort ? sortRows(rows, sort) : rows).map((r) => {
        const before = trained?.find((x) => x.name === r.name);
        return [r.name, num(r.acted), winRate(r), per100(r.per100), margin(r), per100(r.expected), per100(r.firstHalf), per100(r.secondHalf), needed(r), ...(trained ? [before ? per100(before.per100) : '—'] : []), trained ? checked(r, before) : verdict(r)];
      })}
    />
  );
}
