/** 对照表（shared/compare.ts）：看板里整张表、点名称看排名，运行页只看现在这个来源的 */
import { useEffect, useState } from 'react';
import { countOf, plansOf, rateOf, RECENT, sourcesOf, type Compare, type CompareCell, type CompareView, type Here, type Ranked, type Tally } from '../../shared/compare';
import { t } from '../../shared/i18n';
import type { Dashboard } from '../../shared/dashboard';
import { api, errorText } from '../lib/api';
import { useStore } from '../store';
import { num } from './Dashboard';
import { Card } from './run/Card';
import { Button, cx } from './ui';

/** 数据集一有变化就重新取；同一局会接连改几次，合成一次 */
const SETTLE_MS = 1000;
let kept: { packId: string; view: CompareView } | null = null;

function useCompare(packId: string, spec: Dashboard) {
  const { datasets, view: config } = useStore();
  const info = datasets.find((d) => d.name === spec.dataset && !d.shadowedBy);
  const [view, setView] = useState<CompareView | null>(kept?.packId === packId ? kept.view : null);
  const [error, setError] = useState('');
  // 策略的参数变了，押哪边也会变
  const params = JSON.stringify(config.variables.map((v) => [v.name, v.value]));
  useEffect(() => {
    let live = true;
    const timer = setTimeout(
      () =>
        void api()
          .compare(packId)
          .then((v) => live && ((kept = { packId, view: v }), setView(v), setError('')))
          .catch((e: unknown) => live && setError(errorText(e))),
      kept?.packId === packId ? SETTLE_MS : 0,
    );
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [packId, params, info?.rows, info?.updatedAt]);
  return { view, error };
}

/** 现在在哪个来源上；没有或已经离开为 null */
function useCurrent(packId: string, spec: Compare): Here | null {
  const { runtimeData } = useStore();
  const at = runtimeData.find((d) => d.key === spec.current?.data)?.updatedAt;
  const [here, setHere] = useState<Here | null>(null);
  useEffect(() => {
    let live = true;
    void api()
      .compareHere(packId)
      // 数据一秒变几次，桌没变就不重画
      .then((next) => live && setHere((old) => (old?.key === next?.key && old?.name === next?.name ? old : next)))
      .catch(() => undefined); // 换方案的一瞬间包可能已经不在了
    return () => {
      live = false;
    };
  }, [packId, at]);
  return here;
}

/** 现在用的方案，去掉库名的前缀 */
function useUsing(spec: Compare): string {
  const { view } = useStore();
  const v = view.variables.find((x) => x.name === spec.using);
  return v ? (v.prefix && v.value.startsWith(v.prefix) ? v.value.slice(v.prefix.length) : v.value) : '';
}

const rate = (c: Tally) => `${rateOf(c).toFixed(1)}%`;
const tone = (spec: Compare, c: CompareCell) => {
  if (countOf(c) < spec.few) return 'text-slate-500';
  if (spec.above !== undefined && rateOf(c) > spec.above) return 'text-emerald-400';
  if (spec.below !== undefined && rateOf(c) < spec.below) return 'text-red-400';
  return 'text-slate-200';
};

/** 排名：名称、胜率、最近的胜率、次数 */
function Ranking({ spec, unit, list, mark, extra }: { spec: Compare; unit: string; list: Ranked[]; mark?: (r: Ranked) => string; extra?: (r: Ranked) => React.ReactNode }) {
  return (
    <div role="table" className={cx('grid items-center gap-x-3 gap-y-1 whitespace-nowrap text-[12.5px] tabular-nums text-slate-300', extra ? 'grid-cols-[1fr_repeat(4,auto)]' : 'grid-cols-[1fr_repeat(3,auto)]')}>
      <div role="row" className="contents text-[11.5px] text-slate-500">
        <span role="columnheader" />
        {[t('胜率', 'Win rate'), t(`最近 ${RECENT}`, `Last ${RECENT}`), t(`${unit}数`, 'Count')].map((x) => (
          <span key={x} role="columnheader" className="text-right">{x}</span>
        ))}
        {extra && <span role="columnheader" />}
      </div>
      {list.map((r) => {
        const few = countOf(r.cell) < spec.few;
        const tag = mark?.(r);
        return (
          <div key={r.key} role="row" className="contents">
            <span role="rowheader" className={cx('min-w-0 truncate', few && 'text-slate-500')}>
              {r.name}
              {tag && <span className="ml-1.5 rounded bg-blue-500/15 px-1.5 py-0.5 text-[11px] text-blue-300">{tag}</span>}
            </span>
            <span role="cell" className={cx('text-right', tone(spec, r.cell))}>{rate(r.cell)}</span>
            <span role="cell" className={cx('text-right', few && 'text-slate-500')}>{countOf(r.cell) > RECENT ? rate(r.cell.recent) : '—'}</span>
            <span role="cell" className="text-right text-slate-500">{num(countOf(r.cell))}{few && t(' 太少', ' (few)')}</span>
            {extra && <span role="cell">{extra(r)}</span>}
          </div>
        );
      })}
    </div>
  );
}

/** 运行页：现在这个来源上各方案的胜率 */
export function CurrentRates({ packId, spec }: { packId: string; spec: Dashboard & { compare: Compare } }) {
  const c = spec.compare;
  const { view, error } = useCompare(packId, spec);
  const here = useCurrent(packId, c);
  const using = useUsing(c);
  if (!c.current) return null;
  const source = here && view?.sources.find((s) => s.key === here.key);
  return (
    <Card title={c.current.title} aside={here?.name}>
      {error ? (
        <p className="text-[12.5px] text-red-400">{error}</p>
      ) : source ? (
        <Ranking spec={c} unit={spec.unit} list={plansOf(source, c.few)} mark={(r) => (r.key === using ? t('正在用', 'In use') : '')} />
      ) : (
        <p className="text-[12.5px] text-slate-500">{!here ? t('进了以后显示', 'Shown once you are in') : view ? t('还没有记录', 'No records yet') : ''}</p>
      )}
    </Card>
  );
}

/** 看板里的整张表 */
export function CompareBody({ packId, spec }: { packId: string; spec: Dashboard & { compare: Compare } }) {
  const c = spec.compare;
  const { view, error } = useCompare(packId, spec);
  const here = useCurrent(packId, c);
  const using = useUsing(c);
  const [picked, setPicked] = useState<{ by: 'source' | 'plan'; key: string } | null>(null);
  const [said, setSaid] = useState<{ source: { key: string; name: string }; confirm?: string; message?: string; failed?: boolean } | null>(null);
  const [busy, setBusy] = useState(false);

  const go = async (source: { key: string; name: string }, confirmed: boolean) => {
    setBusy(true);
    try {
      setSaid({ source, ...(await api().compareGo(packId, { source: source.key, name: source.name, confirmed })) });
    } catch (e) {
      setSaid({ source, message: errorText(e), failed: true });
    } finally {
      setBusy(false);
    }
  };

  if (error) return <p className="p-4 text-[12px] text-red-400">{error}</p>;
  if (!view) return <p className="p-4 text-[12px] text-slate-400">{t('正在统计…', 'Working out the results…')}</p>;
  if (!view.sources.length) return <p className="p-4 text-[12px] text-slate-500">{t('还没有记录。', 'No records yet.')}</p>;
  // 没点过：先看现在这个来源的，没有就看现在用的方案
  const start = here && view.sources.some((s) => s.key === here.key) ? ({ by: 'source', key: here.key } as const) : ({ by: 'plan', key: view.plans.includes(using) ? using : view.plans[0]! } as const);
  const shown = picked ?? start;
  const source = shown.by === 'source' ? view.sources.find((s) => s.key === shown.key) : undefined;
  const name = (by: 'source' | 'plan', key: string, text: string) => (
    <button type="button" aria-pressed={shown.by === by && shown.key === key} className="cursor-pointer rounded px-1.5 py-1 text-slate-200 hover:bg-white/5 aria-pressed:bg-blue-500/15 aria-pressed:text-blue-300" onClick={() => setPicked({ by, key })}>
      {text}
    </button>
  );
  /** 去这个来源的按钮；已经在那的标出来 */
  const goTo = (s: { key: string; name: string }) =>
    s.key === here?.key ? (
      <span className="text-[11px] text-blue-300">{t('现在在这', 'You are here')}</span>
    ) : (
      s.key.startsWith(c.go!.only) && (
        <Button className="h-6 px-2 text-[12px]" disabled={busy} aria-label={`${c.go!.label} ${s.name}`} onClick={() => void go(s, false)}>
          {c.go!.label}
        </Button>
      )
    );
  return (
    <div className="min-h-0 flex-1 space-y-4 overflow-auto p-4 text-[12px]">
      {c.note && <p className="text-slate-400">{c.note}</p>}
      <div className="max-h-[360px] overflow-auto rounded-md border border-line">
        <table aria-label={c.label} className="w-full border-collapse whitespace-nowrap tabular-nums">
          <thead className="sticky top-0 bg-panel-2">
            <tr>
              <th className="px-2 py-1.5 text-left font-normal text-slate-500">{c.source}</th>
              {view.plans.map((p) => (
                <th key={p} scope="col" className="px-1 py-1.5 text-right font-normal">{name('plan', p, p)}</th>
              ))}
              {c.go && <td />}
            </tr>
          </thead>
          <tbody>
            {view.sources.map((s) => (
              <tr key={s.key} className="border-t border-line">
                <th scope="row" className="px-1 py-1 text-left font-normal">{name('source', s.key, s.name)}</th>
                {view.plans.map((p) => {
                  const cell = s.cells[p];
                  return (
                    <td key={p} className="px-2.5 py-1 text-right">
                      {cell ? (
                        <>
                          <span className={tone(c, cell)}>{rate(cell)}</span>
                          <span className="ml-1.5 inline-block min-w-9 text-slate-500">{num(countOf(cell))}</span>
                        </>
                      ) : (
                        <span className="text-slate-600">—</span>
                      )}
                    </td>
                  );
                })}
                {c.go && <td className="px-2 py-1 text-right">{goTo(s)}</td>}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div aria-live="polite" className="text-[12.5px]">
        {said?.confirm ? (
          <div className="flex flex-wrap items-center gap-2 text-amber-300">
            {said.confirm}
            <Button className="h-6 px-2 text-[12px]" disabled={busy} onClick={() => void go(said.source, true)}>{t('还是去', 'Go anyway')}</Button>
            <Button className="h-6 px-2 text-[12px]" onClick={() => setSaid(null)}>{t('不去了', 'Cancel')}</Button>
          </div>
        ) : (
          said?.message && <p className={said.failed ? 'text-red-400' : 'text-blue-300'}>{said.message}</p>
        )}
      </div>
      <p className="text-slate-500">
        {c.above !== undefined && t(`绿色：高于 ${c.above}%。`, `Green: above ${c.above}%. `)}
        {c.below !== undefined && t(`红色：低于 ${c.below}%。`, `Red: below ${c.below}%. `)}
        {t(`灰色：不到 ${c.few} ${spec.unit}，太少。点${c.source}名或${c.plan}名看排名。`, `Gray: fewer than ${c.few}. Click a name to rank by it.`)}
      </p>
      <section aria-label={t('排名', 'Ranking')} className="max-w-[560px] space-y-2">
        <h3 className="text-[13px] font-medium text-slate-200">{source ? t(`${source.name}：哪个${c.plan}高`, `${source.name}: best ${c.plan}`) : t(`${shown.key}：哪个${c.source}高`, `${shown.key}: best ${c.source}`)}</h3>
        {source ? (
          <Ranking spec={c} unit={spec.unit} list={plansOf(source, c.few)} mark={(r) => (r.key === using ? t('正在用', 'In use') : '')} />
        ) : (
          <Ranking
            spec={c}
            unit={spec.unit}
            list={sourcesOf(view, shown.key, c.few)}
            {...(c.go && { extra: goTo })}
          />
        )}
      </section>
    </div>
  );
}
