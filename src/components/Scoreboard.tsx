/**
 * 运行页的计分板：当前账号从程序启动（或上次清零）到现在的输赢、胜率、胜负、流水；清零只改起点，不删记录。
 * 历史弹窗看某一段时间的，看板看详细的。没有另外计数，都从看板用的数据集里算。
 */
import { ChartLine, History, X } from 'lucide-react';
import { Fragment, useEffect, useState } from 'react';
import type { Dashboard, DashboardGroupRow } from '../../shared/dashboard';
import { t } from '../../shared/i18n';
import { refIn, researchOf } from '../../shared/packs';
import type { Research } from '../../shared/research';
import { api } from '../lib/api';
import { clock } from '../lib/time';
import { useCurrentAccount } from '../lib/use-account';
import { useStore } from '../store';
import { num, rangeLabel, signed, titleOf, useDashboard, winRate, type Range, type Span } from './Dashboard';
import { Modal } from './Layer';
import { setPackVariable } from './packs-ui';
import { researchStatus } from './ResearchBody';
import { Card } from './run/Card';
import { useRuntimeField } from './run/Readouts';
import { RecentTrend } from './TrendMark';
import { Button, cx, IconButton, Input, Segmented, Toggle } from './ui';

/** 起点存在 sessionStorage：界面重新载入时还在，程序退出就没了，下次启动重新算 */
const STARTS = 'scoreboard';
interface Starts {
  launched: number;
  /** 账号 → 上次清零的时间 */
  cleared: Record<string, number>;
}
const saved = sessionStorage.getItem(STARTS);
let starts: Starts = saved ? (JSON.parse(saved) as Starts) : { launched: Date.now(), cleared: {} };
const keep = (next: Starts) => sessionStorage.setItem(STARTS, JSON.stringify((starts = next)));
keep(starts);
/** 计分板开着时，起点在别处改了要重画 */
let startsChanged = () => undefined as void;
const clearAt = (account: string, at: number) => {
  keep({ ...starts, cleared: { ...starts.cleared, [account]: at } });
  startsChanged();
};
api().onBoardReset((e) => clearAt(e.account, e.at));

const GRID = 'grid grid-cols-[auto_repeat(4,auto)] items-baseline gap-x-2.5 gap-y-1 whitespace-nowrap tabular-nums text-slate-300';

function Head({ spec, first }: { spec: Dashboard; first?: string }) {
  return (
    <div role="row" className="contents text-[11.5px] text-slate-500">
      <span role="columnheader">{first}</span>
      {[t('输赢', 'Net'), t('胜率', 'Win rate'), t('胜 / 负 / 平', 'Won / lost / even'), spec.decided || t('投入', 'Amount')].map((x) => (
        <span key={x} role="columnheader" className="text-right">{x}</span>
      ))}
    </div>
  );
}

const tone = (v: number) => (v > 0 ? 'text-emerald-400' : v < 0 ? 'text-red-400' : '');

type Tally = Pick<DashboardGroupRow, 'value' | 'wins' | 'losses' | 'ties' | 'decided' | 'trend'>;

/** 一行的四格；big 的输赢放大 */
function Cells({ s, big }: { s: Tally | null; big?: boolean }) {
  return (
    <>
      <span role="cell" className={cx('text-right', big && 'text-[18px] font-semibold', tone(s?.value ?? 0))}>{s && signed(s.value)}</span>
      <span role="cell" className="text-right">{s && <>{winRate(s)}<RecentTrend trend={s.trend} /></>}</span>
      <span role="cell" className="text-right">{s && `${s.wins} / ${s.losses} / ${s.ties}`}</span>
      <span role="cell" className="text-right">{s && num(s.decided)}</span>
    </>
  );
}

/** 合计下面分开的几行（spec.parts） */
function Parts({ list }: { list?: DashboardGroupRow[] }) {
  return list?.map((g) => (
    <div key={g.key} role="row" className="contents text-[12px] text-slate-400">
      <span role="rowheader" className="pl-2.5 text-slate-500">{g.key}</span>
      <Cells s={g} />
    </div>
  ));
}

/** 一种（如实盘）一行；open 时下面再分几行 */
function Line({ spec, split, range, account, big, open }: { spec: Dashboard; split: string; range: Range | Span; account: string; big: boolean; open: boolean }) {
  const { stats: s, error } = useDashboard(spec, split, range, account, {});
  return (
    <>
      <div role="row" className="contents">
        <span role="rowheader" className="text-slate-400">{split}</span>
        {error ? <span role="cell" className="col-span-4 text-red-400">{error}</span> : <Cells s={s} big={big} />}
      </div>
      {open && !error && <Parts list={s?.parts} />}
    </>
  );
}

/** only：只展开这一种，不填每种都展开 */
function Lines({ spec, range, account, only }: { spec: Dashboard; range: Range | Span; account: string; only?: string }) {
  return (
    <div role="table" className={cx(GRID, 'text-[12.5px]')}>
      <Head spec={spec} />
      {spec.split.values.map((v, i) => (
        <Line key={v} spec={spec} split={v} range={range} account={account} big={i === 0} open={!only || only === v} />
      ))}
    </div>
  );
}

const midnight = (daysAgo = 0) => {
  const d = new Date();
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() - daysAgo).getTime();
};
/** datetime-local 输入框的值，按本机时间 */
const local = (ms: number) => new Date(ms - new Date(ms).getTimezoneOffset() * 60_000).toISOString().slice(0, 16);

type Period = '1h' | 'today' | 'yesterday' | '7d' | 'all' | 'custom';
const periods = (): { value: Period; label: string }[] => [
  { value: '1h', label: rangeLabel('1h') },
  { value: 'today', label: rangeLabel('today') },
  { value: 'yesterday', label: t('昨天', 'Yesterday') },
  { value: '7d', label: rangeLabel('7d') },
  { value: 'all', label: rangeLabel('all') },
  { value: 'custom', label: t('自定义', 'Custom') },
];

function HistoryDialog({ spec, account, onClose }: { spec: Dashboard; account: string; onClose(): void }) {
  const [period, setPeriod] = useState<Period>('today');
  const [from, setFrom] = useState(() => local(midnight()));
  const [to, setTo] = useState(() => local(Date.now() + 60_000));
  const [split, setSplit] = useState(spec.split.values[0]!);
  const [since, until] = [new Date(from).getTime(), new Date(to).getTime()];
  const valid = period !== 'custom' || since < until; // 没填全时是 NaN，也不成立
  const range = period === 'yesterday' ? { since: midnight(1), until: midnight() } : period === 'custom' ? { since, until } : period;
  const title = [t('历史成绩', 'Past results'), account].filter(Boolean).join(' · ');
  return (
    <Modal label={t('历史成绩', 'Past results')} onClose={onClose} draggable className="max-h-full max-w-[560px]">
      <div data-drag className="flex cursor-move select-none items-center gap-2 border-b border-line px-4 py-3">
        <h2 className="min-w-0 flex-1 truncate text-[15px] font-semibold text-slate-100">{title}</h2>
        <IconButton title={t('关闭', 'Close')} onClick={onClose}>
          <X size={16} />
        </IconButton>
      </div>
      <div className="min-h-0 space-y-3 overflow-y-auto p-4">
        <div className="flex flex-wrap gap-1.5">
          {periods().map((p) => (
            <Button key={p.value} aria-pressed={p.value === period} className="h-7 px-2.5 text-[12px]" tone={p.value === period ? 'primary' : 'default'} onClick={() => setPeriod(p.value)}>
              {p.label}
            </Button>
          ))}
        </div>
        {period === 'custom' && (
          <div className="flex flex-wrap items-center gap-2 text-[12.5px] text-slate-400">
            <Input type="datetime-local" aria-label={t('开始时间', 'From')} className="w-[190px] [color-scheme:dark]" value={from} onChange={(e) => setFrom(e.target.value)} />
            {t('到', 'to')}
            <Input type="datetime-local" aria-label={t('结束时间', 'To')} className="w-[190px] [color-scheme:dark]" value={to} onChange={(e) => setTo(e.target.value)} />
          </div>
        )}
        {valid ? (
          <>
            <Lines spec={spec} range={range} account={account} />
            <div className="flex items-center gap-2 border-t border-line pt-3">
              <h3 className="flex-1 text-[13px] font-medium text-slate-200">{t('按天', 'By day')}</h3>
              {spec.split.values.length > 1 && <Segmented value={split} onChange={setSplit} options={spec.split.values.map((v) => ({ value: v, label: v }))} />}
            </div>
            <Days spec={spec} split={split} range={range} account={account} />
          </>
        ) : (
          <p className="text-[12.5px] text-red-400">{t('结束时间要晚于开始时间', 'The end must be later than the start')}</p>
        )}
      </div>
    </Modal>
  );
}

function Days({ spec, split, range, account }: { spec: Dashboard; split: string; range: Range | Span; account: string }) {
  const { stats } = useDashboard(spec, split, range, account, {});
  if (!stats) return null;
  if (!stats.days.length) return <p className="text-[12.5px] text-slate-500">{t('这段时间还没有。', 'None in this period.')}</p>;
  return (
    <div role="table" className={cx(GRID, 'text-[12.5px]')}>
      <Head spec={spec} first={t('日期', 'Date')} />
      {stats.days.map((d) => (
        <Fragment key={d.key}>
          <div role="row" className="contents">
            <span role="rowheader" className="text-slate-400">{d.key}</span>
            <Cells s={d} />
          </div>
          <Parts list={d.parts} />
        </Fragment>
      ))}
    </div>
  );
}

function Score({ packId, spec }: { packId?: string; spec: Dashboard }) {
  const { run, runtimeId } = useStore();
  const { name } = useCurrentAccount();
  const read = useRuntimeField();
  const [, redraw] = useState(0);
  const cleared = starts.cleared[name];
  const since = cleared ?? starts.launched;
  useEffect(() => {
    startsChanged = () => redraw((n) => n + 1);
    return () => void (startsChanged = () => undefined);
  }, []);
  useEffect(() => void api().setBoardSince(name, since), [name, since]);
  const current = spec.parts?.current;
  const now = current && read(current.data)?.(current.field);
  const only = spec.split.values.find((v) => v === now) ?? spec.split.values[0]!;
  const clear = () => {
    clearAt(name, Date.now());
    if (packId && spec.onReset) void run(() => api().runScript(runtimeId(refIn(packId, spec.onReset))));
  };
  // 没有时间字段的分不出先后，只能算全部
  if (!spec.time) return <Lines spec={spec} range="all" account={name} only={only} />;
  return (
    <>
      <div className="flex items-center gap-1.5 text-[12px] text-slate-500">
        {name && <span className="min-w-0 truncate" title={name}>{name}</span>}
        <span className="shrink-0">
          {name && '· '}
          {cleared ? t(`从 ${clock(since)} 清零开始`, `Since reset at ${clock(since)}`) : t(`从 ${clock(since)} 启动开始`, `Since launch at ${clock(since)}`)}
        </span>
        <button type="button" className="shrink-0 cursor-pointer px-1 text-blue-400 hover:text-blue-300" title={t('只把计分板归零、从现在重新算；记录不删，历史和看板的数字不变', 'Only restarts this scoreboard from now; no records are deleted, and history and the dashboard stay the same')} onClick={clear}>
          {t('清零', 'Reset')}
        </button>
      </div>
      <Lines spec={spec} range={{ since, until: null }} account={name} only={only} />
    </>
  );
}

/** 分析模式补不补细节（research.details.when）的开关：改的是包的变量；没开分析时用不上，不显示 */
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

function AnalysisSwitch({ research }: { research: Research | null }) {
  const { research: state, run } = useStore();
  const now = research ? researchStatus(state, research) : state.message;
  return (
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
  );
}

/** 计分板、历史和看板的入口、分析模式的开关；没有看板也没有分析模式时不显示 */
export function ScoreCard({ packId, spec }: { packId?: string; spec?: Dashboard }) {
  const { composition, research: state, openDashboard } = useStore();
  const { name } = useCurrentAccount();
  const [history, setHistory] = useState(false);
  const research = researchOf(composition.packs);
  const analysis = !!research || state.on;
  if (!spec && !analysis) return null;
  return (
    <Card
      title={spec ? t('计分板', 'Scoreboard') : t('分析', 'Analysis')}
      aside={
        packId && spec && (
          <div className="flex gap-1.5">
            {spec.time && (
              <Button className="h-6 px-2 text-[12px]" onClick={() => setHistory(true)}>
                <History size={13} />
                {t('历史', 'History')}
              </Button>
            )}
            <Button className="h-6 px-2 text-[12px]" onClick={() => openDashboard(packId, titleOf(spec))}>
              <ChartLine size={13} />
              {t('查看看板', 'Open dashboard')}
            </Button>
          </div>
        )
      }
    >
      {spec && <Score packId={packId} spec={spec} />}
      {analysis && (
        <div className={cx('space-y-2', spec && 'border-t border-line pt-2')}>
          <AnalysisSwitch research={research} />
          {state.on && research?.details?.when && <DetailsSwitch when={research.details.when} />}
        </div>
      )}
      {history && spec && <HistoryDialog spec={spec} account={name} onClose={() => setHistory(false)} />}
    </Card>
  );
}
