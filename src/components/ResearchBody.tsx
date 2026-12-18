/**
 * 看板里的「分析」：分析模式收集的全部数据上，各方案的成绩对比。和意向、实盘放在同一个窗口里看，数据各存各的。
 */
import { Download } from 'lucide-react';
import { useEffect, useState } from 'react';
import { t } from '../../shared/i18n';
import { ALL_KINDS, type Research, type ResearchRow, type ResearchState, type ResearchView } from '../../shared/research';
import { api, errorText } from '../lib/api';
import { useStore } from '../store';
import { num, signed, Table, winRate } from './Dashboard';
import { Tile } from './DatasetStatsView';
import { Button, Select } from './ui';

const units = (u: Research['units']) => ({ source: u.source || t('来源', ' sources'), series: u.series || t('组', ' series'), item: u.item || t('条', ' items') });

export function researchStatus(s: ResearchState, spec: Research): string {
  const u = units(spec.units);
  return `${s.message} · ${num(s.sources)} ${u.source} · ${num(s.series)} ${u.series} · ${num(s.items)} ${u.item}`;
}

/** 扣掉误差后能不能下结论；前后两半方向不一致的也不算数 */
function verdict(r: ResearchRow): string {
  if (r.per100 === null) return t('只看胜率', 'Win rate only');
  if (r.margin === null) return t('数据太少', 'Too little data');
  if (r.per100 - r.margin > 0) return (r.firstHalf ?? 0) > 0 && (r.secondHalf ?? 0) > 0 ? t('目前是赚的', 'Ahead so far') : t('前后不一致', 'Halves disagree');
  if (r.per100 + r.margin < 0) return t('亏', 'Losing');
  return t('还看不出', 'Unclear');
}

export function ResearchBody({ spec, since }: { spec: Research; since: number | null }) {
  const { research: state, run } = useStore();
  const [vendor, setVendor] = useState('');
  const [kind, setKind] = useState('');
  const [source, setSource] = useState('');
  const [view, setView] = useState<ResearchView | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    let live = true;
    api()
      .researchView({ since, vendor, source, kind })
      .then((v) => live && (setView(v), setError('')))
      .catch((e: unknown) => live && setError(errorText(e)));
    return () => void (live = false);
  }, [since, vendor, source, kind, state]); // 每走完一遍、评分算完都会推送一次状态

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
            {spec.kinds.some((k) => k.base) && <option value="">{spec.kindsLabel || t('规则相同的类型', 'Types with the same rules')}</option>}
            {r.kinds.map((k) => (
              <option key={k}>{k}</option>
            ))}
            <option value={ALL_KINDS}>{t('全部类型', 'All types')}</option>
          </Select>
        )}
        <Select aria-label={u.source} className="w-52" value={source} onChange={(e) => setSource(e.target.value)}>
          <option value="">{t(`全部${u.source}`, 'All sources')}</option>
          {r?.sourceNames.map((v) => (
            <option key={v}>{v}</option>
          ))}
        </Select>
        <span className="text-slate-400">{state.on ? state.message : t('分析模式没有开启，下面是已经收集的数据', 'Analysis mode is off; showing data collected so far')}</span>
        <Button className="ml-auto h-7 px-2.5 text-[12px]" onClick={() => void run(() => api().exportResearch())}>
          <Download size={13} />
          {t('导出全部原始数据', 'Export all raw data')}
        </Button>
      </div>
      {error && <p className="text-red-400">{error}</p>}
      {r && (
        <>
          <div className="grid grid-cols-[repeat(auto-fill,minmax(132px,1fr))] gap-2">
            <Tile title={u.source} value={num(r.sources)} />
            <Tile title={u.series} value={num(r.series)} />
            <Tile title={u.item} value={num(r.items)} />
            <Tile title={t('时间跨度（小时）', 'Time span (hours)')} value={hours.toFixed(1)} />
            {r.pending > 0 && <Tile title={t('还在计算', 'Still scoring')} value={`${num(r.pending)} ${u.series}`} />}
          </div>
          {r.rows.length ? <Rows rows={r.rows} /> : <p className="text-slate-500">{t('还没有能比较的数据。', 'Nothing to compare yet.')}</p>}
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
              `“误差”是 95% 的范围：每 100 的输赢加减误差之后仍大于 0，且前后两半都赚，才写“目前是赚的”。同时比较 ${r.rows.length} 个，碰巧有一个超出误差并不稀奇，要看它在之后新收集的数据上是否还成立。`,
              `"Margin" is the 95% range: a plan is "Ahead so far" only if its result per 100 stays above 0 after the margin and both halves are positive. With ${r.rows.length} plans compared at once, one exceeding the margin by chance is not unusual; check that it still holds on data collected later.`,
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

function Rows({ rows }: { rows: ResearchRow[] }) {
  const head = [t('方案', 'Plan'), t('参与', 'Acted'), t('胜率', 'Win rate'), t('每 100 输赢', 'Per 100'), t('误差 ±', 'Margin ±'), t('理论', 'Theory'), t('前一半', '1st half'), t('后一半', '2nd half'), t('结论', 'Verdict')];
  return (
    <Table
      head={head.map((label, i) => ({ label, right: i > 0 && i < 8 }))}
      rows={rows.map((r) => [r.name, num(r.acted), winRate(r), per100(r.per100), margin(r), per100(r.expected), per100(r.firstHalf), per100(r.secondHalf), verdict(r)])}
    />
  );
}
