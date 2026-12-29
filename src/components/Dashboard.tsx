/**
 * 看板：包在面板里声明字段，这里画出来。运行页的「成绩」显示今天的概况，点开是独立窗口：筛选、汇总、累计曲线、分组对比、明细。
 */
import { ChartLine } from 'lucide-react';
import { useEffect, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import type { Dashboard, DashboardGroupRow, DashboardQuery, DashboardStats } from '../../shared/dashboard';
import type { Research } from '../../shared/research';
import { lang, t } from '../../shared/i18n';
import { api } from '../lib/api';
import { useCurrentAccount } from '../lib/use-account';
import { researchOf } from '../../shared/packs';
import { useStore } from '../store';
import { Curve, Tile } from './DatasetStatsView';
import { ResearchBody, researchStatus } from './ResearchBody';
import { setPackVariable } from './packs-ui';
import { Card } from './run/Card';
import { RecentTrend } from './TrendMark';
import { Button, cx, Segmented, Select, Toggle } from './ui';

const locale = () => (lang() === 'en' ? 'en-US' : 'zh-CN');
export const num = (v: number) => v.toLocaleString(locale(), { maximumFractionDigits: 2 });
export const signed = (v: number) => (v > 0 ? `+${num(v)}` : num(v));
const percent = (a: number, b: number) => (b ? `${((a / b) * 100).toFixed(1)}%` : '—');
export const winRate = (s: { wins: number; losses: number }) => percent(s.wins, s.wins + s.losses);

export const RANGES = ['1h', '2h', '4h', 'today', '1d', '2d', '7d', '15d', '30d', 'all'] as const;
export type Range = (typeof RANGES)[number];
export const rangeLabel = (r: Range) => ({ '1h': t('近 1 小时', 'Last hour'), '2h': t('近 2 小时', 'Last 2 hours'), '4h': t('近 4 小时', 'Last 4 hours'), today: t('今天', 'Today'), '1d': t('近 1 天', 'Last 24 hours'), '2d': t('近 2 天', 'Last 2 days'), '7d': t('近 7 天', 'Last 7 days'), '15d': t('近 15 天', 'Last 15 days'), '30d': t('近 30 天', 'Last 30 days'), all: t('全部', 'All') })[r];
const HOUR = 3600_000;
const SPAN: Partial<Record<Range, number>> = { '1h': HOUR, '2h': 2 * HOUR, '4h': 4 * HOUR, '1d': 24 * HOUR, '2d': 48 * HOUR, '7d': 7 * 24 * HOUR, '15d': 15 * 24 * HOUR, '30d': 30 * 24 * HOUR };
/** 今天从零点算，其余从此刻往前数。取整到分钟：每次画界面都算，结果老在变会不停重新查询 */
export const sinceOf = (r: Range) => {
  if (r === 'all') return null;
  const d = new Date();
  if (r === 'today') return d.setHours(0, 0, 0, 0);
  return d.setSeconds(0, 0) - SPAN[r]!;
};

/** 数据集有更新时重新计算；过了零点，“今天”在下一次更新时跟着变 */
function useDashboard(spec: Dashboard, split: string, range: Range, account: string, filters: Record<string, string>, show: DashboardQuery['show'] = 'acted') {
  const { datasets } = useStore();
  const info = datasets.find((d) => d.name === spec.dataset && !d.shadowedBy);
  const [stats, setStats] = useState<DashboardStats | null>(null);
  const [error, setError] = useState('');
  const filterKey = JSON.stringify(filters);
  useEffect(() => {
    let live = true;
    api()
      .dashboardStats(spec, { split, since: sinceOf(range), account, filters, show })
      .then((s) => live && (setStats(s), setError('')))
      .catch((e: Error) => live && setError(e.message));
    return () => void (live = false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [spec, split, range, account, show, filterKey, info?.rows, info?.updatedAt]);
  return { stats, error };
}

/** 当前账号今天的概况：每种一行，和表头对齐 */
function Today({ spec, split }: { spec: Dashboard; split: string }) {
  const { name } = useCurrentAccount();
  const { stats, error } = useDashboard(spec, split, spec.time ? 'today' : 'all', name, {});
  return (
    <div role="row" className="contents">
      <span role="rowheader" className="text-slate-400">{split}</span>
      {stats?.acted && !error ? (
        <>
          <span role="cell" className={cx('text-right', stats.value > 0 && 'text-emerald-400', stats.value < 0 && 'text-red-400')}>{signed(stats.value)}</span>
          <span role="cell" className="text-right">{num(stats.decided)}</span>
          <span role="cell" className="text-right">{`${stats.wins} / ${stats.losses} / ${stats.acted}`}</span>
          <span role="cell" className="text-right">{winRate(stats)}<RecentTrend trend={stats.trend} /></span>
        </>
      ) : (
        <span role="cell" className={cx('col-span-4', error ? 'text-red-400' : 'text-slate-500')}>{error || (stats ? t('还没有', 'None yet') : '')}</span>
      )}
    </div>
  );
}

/** 分析模式补不补细节（research.details.when）的开关：改的是包的变量 */
function DetailsSwitch({ when }: { when: { name: string; value: string } }) {
  const { view, update } = useStore();
  const v = view.variables.find((x) => x.name === when.name);
  const off = v?.options?.find((o) => o !== when.value);
  if (!v || off === undefined) return null;
  return (
    <div className="flex items-center gap-2 text-[12.5px]" title={v.description}>
      <span className="min-w-0 flex-1 truncate text-slate-400">{v.name}</span>
      <Toggle color="blue" label={v.name} checked={v.value === when.value} onChange={(on) => update((d) => setPackVariable(d, v, on ? when.value : off))} />
    </div>
  );
}

const titleOf = (spec: Dashboard) => spec.title || t('看板', 'Dashboard');

/** 成绩：今天的概况、看板入口、分析模式的开关；没有看板也没有分析模式时不显示 */
export function ResultCard({ packId, spec }: { packId?: string; spec?: Dashboard }) {
  const { composition, research: state, openDashboard, run } = useStore();
  const research = researchOf(composition.packs);
  if (!spec && !research && !state.on) return null;
  const now = research ? researchStatus(state, research) : state.message;
  return (
    <Card
      title={t('成绩', 'Results')}
      note={spec?.time && t('（今天）', ' (today)')}
      aside={
        packId && spec && (
          <Button className="h-6 px-2 text-[12px]" onClick={() => openDashboard(packId, titleOf(spec))}>
            <ChartLine size={13} />
            {t('查看看板', 'Open dashboard')}
          </Button>
        )
      }
    >
      {spec && (
        <div role="table" className="grid grid-cols-[auto_repeat(4,auto)] gap-x-2.5 gap-y-1 whitespace-nowrap text-[12.5px] tabular-nums text-slate-300">
          <div role="row" className="contents text-[11.5px] text-slate-500">
            <span role="columnheader" />
            {[t('输赢', 'Net'), spec.decided || t('投入', 'Amount'), t(`胜 / 负 / 总${spec.unit}`, 'Won / lost / all'), t('胜率', 'Win rate')].map((x) => (
              <span key={x} role="columnheader" className="text-right">{x}</span>
            ))}
          </div>
          {spec.split.values.map((v) => (
            <Today key={v} spec={spec} split={v} />
          ))}
        </div>
      )}
      {(research || state.on) && (
        <div
          className="flex items-center gap-2 text-[12.5px]"
          title={t(
            '分析模式：开启后在后台的隐藏页面里收集数据，用来比较各个方案；只看不操作，可以同时运行流程。还没登录进去时，会先用当前流程进去一次（这一段不会真的执行观察步骤）。结果在看板里看',
            'Analysis mode: when on, a hidden background page collects data for comparing plans; it only watches, and you can run flows at the same time. If you are not signed in yet, it first uses the current flow to get in (observed steps are never carried out then). See the results in the dashboard',
          )}
        >
          <span className="shrink-0 text-slate-400">{t('分析', 'Analysis')}</span>
          <span className={cx('min-w-0 flex-1 truncate', state.on ? 'text-slate-300 tabular-nums' : 'text-slate-500')} title={state.on ? now : undefined}>{state.on ? now : t('没有开启', 'Off')}</span>
          <Toggle color="blue" label={t('分析模式', 'Analysis mode')} checked={state.on} onChange={(v) => void run(() => api().setResearch(v))} />
        </div>
      )}
      {research?.details?.when && <DetailsSwitch when={research.details.when} />}
    </Card>
  );
}

/** 分析数据的来源选项（不是记录里的分栏值，用空串区分） */
const RESEARCH = '';

/** 看板窗口的内容：画进 openDashboard 打开的窗口里 */
export function DashboardWindow({ packId, win }: { packId: string; win: Window }) {
  const { composition } = useStore();
  const spec = composition.packs.find((u) => u.pack.id === packId)?.pack.panel?.dashboard;
  return spec ? createPortal(<DashboardView spec={spec} research={researchOf(composition.packs)} />, win.document.body) : null;
}

function DashboardView({ spec, research }: { spec: Dashboard; research: Research | null }) {
  const [split, setSplit] = useState(spec.split.values[0]!);
  const [range, setRange] = useState<Range>('all');
  const [filters, setFilters] = useState<Record<string, string>>({});
  const { name: current } = useCurrentAccount();
  const [picked, setPicked] = useState<string | null>(null); // 没选过就跟着当前账号
  const account = picked ?? current;
  const tabs = [...(spec.time ? [t('按天', 'By day')] : []), ...spec.groups.map((g) => g.label)];
  const [tab, setTab] = useState(0);
  const [show, setShow] = useState<NonNullable<DashboardQuery['show']>>('all');
  const { stats: s, error } = useDashboard(spec, split || spec.split.values[0]!, range, account, filters, show);

  const acted = spec.acted || t('参与', 'Acted');
  const unit = spec.unit || t('条', ' records');
  const groupRows = s && (spec.time ? [s.days, ...s.groups] : s.groups)[tab];

  return (
    <main aria-label={titleOf(spec)} className="flex h-full flex-col bg-panel">
      <div className="flex flex-wrap items-center gap-2 border-b border-line px-4 py-2.5">
        <Segmented value={split} onChange={setSplit} options={[...spec.split.values.map((v) => ({ value: v, label: v })), ...(research ? [{ value: RESEARCH, label: t('分析', 'Analysis') }] : [])]} />
        {(spec.time || split === RESEARCH) && (
          <Select aria-label={t('时间范围', 'Time range')} className="w-28" value={range} onChange={(e) => setRange(e.target.value as Range)}>
            {RANGES.map((r) => (
              <option key={r} value={r}>{rangeLabel(r)}</option>
            ))}
          </Select>
        )}
        {split !== RESEARCH && spec.account && (
          <Select aria-label={t('账号', 'Account')} className="w-40" value={account} onChange={(e) => setPicked(e.target.value)}>
            <option value="">{t('全部账号', 'All accounts')}</option>
            {[...new Set([current, account, ...(s?.accounts ?? [])])].filter(Boolean).map((v) => (
              <option key={v}>{v}</option>
            ))}
          </Select>
        )}
        {split !== RESEARCH && spec.filters.map((f) => {
          const chosen = filters[f.field] ?? '';
          const options = s?.options[f.field] ?? [];
          return (
            <Select key={f.field} aria-label={f.label} className="w-40" value={chosen} onChange={(e) => setFilters((x) => ({ ...x, [f.field]: e.target.value }))}>
              <option value="">{t(`全部${f.label}`, `${f.label}: all`)}</option>
              {/* 换了时间范围后选中的值可能不在里面：仍列出，免得看起来像没筛选 */}
              {(chosen && !options.includes(chosen) ? [chosen, ...options] : options).map((v) => (
                <option key={v}>{v}</option>
              ))}
            </Select>
          );
        })}
      </div>
      {split === RESEARCH && research ? <ResearchBody spec={research} since={sinceOf(range)} periods={RANGES.filter((r) => r !== 'today' && r !== '30d').map((r) => ({ label: rangeLabel(r), since: sinceOf(r) }))} /> : <div className="min-h-0 flex-1 space-y-5 overflow-auto p-4 text-[12px]">
        {spec.note && <p className="text-slate-400">{spec.note}</p>}
        {error && <p className="text-red-400">{error}</p>}
        {s && (
          <>
            <div className="grid grid-cols-[repeat(auto-fill,minmax(132px,1fr))] gap-2">
              <Tile title={t(`总${unit}数`, 'Total')} value={num(s.total)} />
              <Tile title={t(`${acted}${unit}数`, acted)} value={num(s.acted)} />
              <Tile title={t('赢 / 输 / 平', 'Won / lost / even')} value={`${num(s.wins)} / ${num(s.losses)} / ${num(s.ties)}`} />
              <Tile title={t('胜率（不含平）', 'Win rate (excl. even)')} value={<>{winRate(s)}<RecentTrend trend={s.trend} /></>} />
              <Tile title={t('净输赢', 'Net')} value={signed(s.value)} />
              <Tile title={t(`${acted}额`, 'Amount')} value={num(s.amount)} />
              <Tile title={spec.decided || t(`${acted}额（不含平）`, 'Amount (excl. even)')} value={num(s.decided)} />
              {spec.bonus && s.bonus !== null && <Tile title={spec.bonus.label} value={num(s.bonus)} />}
              {spec.bonus && s.bonus !== null && <Tile title={t(`净输赢（含${spec.bonus.label}）`, `Net (incl. ${spec.bonus.label})`)} value={signed(s.value + s.bonus)} />}
              <Tile title={t('回报率', 'Return')} value={s.amount ? `${signed((s.value / s.amount) * 100)}%` : '—'} />
              {s.expected !== null && <Tile title={t('预期输赢', 'Expected')} value={signed(s.expected)} />}
              {s.expected !== null && <Tile title={t('运气（标准差）', 'Luck (std devs)')} value={s.z === null ? '—' : signed(s.z)} />}
              <Tile title={t('最大回撤', 'Max drawdown')} value={num(s.maxDrawdown)} />
              <Tile title={t('最长连赢 / 连输', 'Longest win / loss run')} value={`${s.longestWin} / ${s.longestLoss}`} />
              {s.unsettled > 0 && <Tile title={t('没有结算', 'Unsettled')} value={num(s.unsettled)} />}
            </div>

            {s.curve.length > 1 && (
              <section>
                <h3 className="mb-1 text-[13px] font-medium text-slate-200">{t('累计输赢', 'Cumulative net')}</h3>
                <Curve points={s.curve} refLabel={t('预期', 'Expected')} label={t('实际', 'Actual')} unit={unit} />
              </section>
            )}

            {tabs.length > 0 && (
              <section>
                <div className="mb-2 flex flex-wrap gap-1.5">
                  {tabs.map((label, i) => (
                    <Button key={label} aria-pressed={i === tab} className="h-7 px-2.5 text-[12px]" tone={i === tab ? 'primary' : 'default'} onClick={() => setTab(i)}>
                      {label}
                    </Button>
                  ))}
                </div>
                <GroupTable bonus={spec.bonus?.label} rows={groupRows ?? []} name={tabs[tab]!} acted={`${acted}${t(unit, '')}`} trends={!(spec.time && tab === 0)} />
              </section>
            )}

            {(s.skipped > 0 || s.undecided > 0) && (
              <section>
                <h3 className="mb-1.5 text-[13px] font-medium text-slate-200">{t(`没有${acted}的 ${s.skipped + s.undecided} ${unit}`, `Not acted on: ${s.skipped + s.undecided}`)}</h3>
                <ul className="space-y-1 text-slate-300">
                  {s.reasons.map((r) => (
                    <li key={r.key} className="flex gap-3">
                      <span className="w-12 shrink-0 text-right font-mono">{num(r.count)}</span>
                      <span>{r.key || t('没有记下理由', 'No reason recorded')}</span>
                    </li>
                  ))}
                  {s.undecided > 0 && (
                    <li className="flex gap-3">
                      <span className="w-12 shrink-0 text-right font-mono">{num(s.undecided)}</span>
                      <span>{t('只记录了结果，当时没有做决定', 'Only the result was recorded; no decision was made')}</span>
                    </li>
                  )}
                </ul>
              </section>
            )}

            {spec.columns.length > 0 && s.total > 0 && (
              <section>
                <div className="mb-1.5 flex flex-wrap items-center gap-2">
                  <h3 className="text-[13px] font-medium text-slate-200">{t(`最近 ${s.recent.length} ${unit}`, `Latest ${s.recent.length}`)}</h3>
                  <Segmented value={show} onChange={(v) => setShow(v as typeof show)} options={[{ value: 'all', label: t('全部', 'All') }, { value: 'acted', label: t(`只看${acted}的`, 'Acted on') }, { value: 'skipped', label: t(`只看没${acted}的`, 'Not acted on') }]} />
                </div>
                <Table head={spec.columns.map((c) => ({ label: c.label, right: c.format === 'number' || c.format === 'signed' }))} rows={s.recent.map((r) => r.map((v, i) => cell(v, spec.columns[i]!.format)))} />
              </section>
            )}
          </>
        )}
      </div>}
    </main>
  );
}

const cell = (v: unknown, format: Dashboard['columns'][number]['format']) => {
  if (v === null || v === undefined || v === '') return '—';
  if (typeof v !== 'number') return typeof v === 'string' ? v : JSON.stringify(v);
  if (format === 'time') return new Date(v).toLocaleString(locale(), { hour12: false });
  return format === 'signed' ? signed(v) : format === 'number' ? num(v) : String(v);
};

/** trends：胜率旁边标涨跌 */
function GroupTable({ rows, name, acted, bonus, trends }: { bonus?: string; rows: DashboardGroupRow[]; name: string; acted: string; trends: boolean }) {
  if (!rows.length) return <p className="text-slate-500">{t('这个范围内还没有。', 'None in this range yet.')}</p>;
  const expected = rows.some((r) => r.expected !== null);
  const extra = !!bonus && rows.some((r) => r.bonus !== null);
  const head = [name, acted, t('赢', 'Won'), t('输', 'Lost'), t('平', 'Even'), t('胜率', 'Win rate'), t('投入', 'Amount'), t('净输赢', 'Net'), ...(extra ? [t(`含${bonus}`, `Incl. ${bonus}`)] : []), ...(expected ? [t('预期', 'Expected')] : []), t('回报率', 'Return')];
  return (
    <Table
      head={head.map((label, i) => ({ label, right: i > 0 }))}
      rows={rows.map((r) => [
        r.key || t('（空）', '(empty)'),
        num(r.acted),
        num(r.wins),
        num(r.losses),
        num(r.ties),
        trends ? <>{winRate(r)}<RecentTrend trend={r.trend} /></> : winRate(r),
        num(r.amount),
        signed(r.value),
        ...(extra ? [r.bonus === null ? '—' : signed(r.value + r.bonus)] : []),
        ...(expected ? [r.expected === null ? '—' : signed(r.expected)] : []),
        r.amount ? `${signed((r.value / r.amount) * 100)}%` : '—',
      ])}
    />
  );
}

/** 有 onSort 的表头可以点；sorted 为现在按这一列排的方向 */
export interface TableHead {
  label: string;
  right: boolean;
  sorted?: 'ascending' | 'descending';
  onSort?: () => void;
}

export function Table({ head, rows }: { head: TableHead[]; rows: ReactNode[][] }) {
  return (
    <div className="max-h-[320px] overflow-auto rounded-md border border-line">
      <table className="w-full border-collapse whitespace-nowrap">
        <thead className="sticky top-0 bg-panel-2 text-slate-400">
          <tr>
            {head.map((h, i) => (
              <th key={i} aria-sort={h.sorted} className={cx('px-2.5 py-1.5 font-medium', h.right ? 'text-right' : 'text-left')}>
                {h.onSort ? (
                  <button type="button" className={cx('cursor-pointer hover:text-slate-100', h.sorted && 'text-blue-400')} onClick={h.onSort}>
                    {h.label}
                    {h.sorted && (h.sorted === 'descending' ? ' ↓' : ' ↑')}
                  </button>
                ) : (
                  h.label
                )}
              </th>
            ))}
          </tr>
        </thead>
        <tbody className="text-slate-200 tabular-nums">
          {rows.map((r, k) => (
            <tr key={k} className="border-t border-line/50 hover:bg-white/5">
              {r.map((v, i) => (
                <td key={i} className={cx('px-2.5 py-1 select-text', head[i]!.right && 'text-right')}>{v}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
