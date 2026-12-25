/**
 * 包的操作面板：按包里的声明用通用控件画出来（变量控件、观察模式开关、运行数据显示项、数据集统计、按钮）。
 * 面板不存任何自己的状态；改的变量值存在方案里，和变量面板是同一份。
 */
import { ChevronDown } from 'lucide-react';
import { useEffect, useState, type ReactNode } from 'react';
import { DashboardCard } from './Dashboard';
import type { DatasetStats } from '../../shared/dataset-stats';
import { packOf, prefixed } from '../../shared/packs';
import type { Panel } from '../../shared/types';
import { api } from '../lib/api';
import { useStore } from '../store';
import { Curve, Tile } from './DatasetStatsView';
import { LibraryNote, setPackVariable, VariableValue } from './packs-ui';
import { Button, cx, Toggle } from './ui';
import { t } from '../../shared/i18n';

const fmt = (v: number | null | undefined) => (v === null || v === undefined ? '—' : Math.abs(v) >= 1000 ? v.toFixed(0) : String(Math.round(v * 100) / 100));

/** 运行数据预览是 JSON（过长时截断，解析不了就整体显示） */
function readField(preview: string | undefined, path: string): string {
  if (preview === undefined) return t('未找到', 'Not found');
  let value: unknown;
  try {
    value = JSON.parse(preview);
  } catch {
    return path ? t('（数据过长）', '(data too long)') : preview;
  }
  for (const k of path ? path.split('.') : []) value = value && typeof value === 'object' ? (value as Record<string, unknown>)[k] : undefined;
  return value === undefined ? '—' : typeof value === 'string' ? value : JSON.stringify(value);
}

function Stats({ stats: q }: { stats: NonNullable<Panel['sections'][number]['stats']> }) {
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

/** 面板的一块；collapsed 的默认收起，点标题展开 */
function PanelSection({ title, collapsed, children }: { title: string; collapsed: boolean; children: ReactNode }) {
  const [open, setOpen] = useState(!collapsed);
  const text = 'text-[13px] font-semibold text-slate-200';
  return (
    <div className="space-y-2 rounded-md border border-line bg-panel-2 p-2.5">
      {collapsed ? (
        <button type="button" aria-expanded={open} className={cx('flex w-full cursor-pointer items-center gap-1 text-left', text, !open && 'text-slate-400')} onClick={() => setOpen((o) => !o)}>
          <span className="min-w-0 flex-1">{title}</span>
          <ChevronDown size={14} className={cx('shrink-0 text-slate-500', open && 'rotate-180')} />
        </button>
      ) : (
        title && <h3 className={text}>{title}</h3>
      )}
      {open && children}
    </div>
  );
}

function PanelView({ packId, panel }: { packId: string; panel: Panel }) {
  const { config, view, update, runtimeData, runner, flush, setObserve, run, runtimeId } = useStore();
  const idle = runner.status === 'idle';
  const flow = view.flows.find((f) => f.id === config.activeFlowId) ?? view.flows[0];
  const varByName = (name: string) => view.variables.find((v) => v.name.trim() === name.trim());

  const act = async (a: Panel['actions'][number]) => {
    if (a.setVariable) {
      const v = varByName(a.setVariable.name);
      if (v) update((d) => setPackVariable(d, v, a.setVariable!.value));
    }
    if (a.runScript) {
      await flush();
      // 面板里的脚本 id 不带前缀时指本包的脚本；计算脚本最多跑 10 分钟（结果写入日志）
      const id = packOf(a.runScript) ? a.runScript : prefixed(packId, a.runScript);
      await run(() => api().runScript(runtimeId(id), 600_000));
    }
    if (a.run === 'start' && flow) {
      await flush();
      void run(() => api().runFlow(runtimeId(flow.id)));
    }
    if (a.run === 'stop') await run(() => api().stop());
  };

  /** 一个变量的控件；label 为面板上的名称（普通函数而不是组件：组件每次渲染都会重新挂载，输入框会丢焦点） */
  const control = (name: string, label: string) => {
    const v = varByName(name);
    if (v?.showWhen && varByName(v.showWhen.name)?.value !== v.showWhen.value) return null; // 现在用不上
    const row = (
      <div key={name} className="flex items-center gap-2" title={(v?.kind !== 'library' && v?.description) || undefined}>
        <span className="w-[38%] max-w-[144px] shrink-0 truncate text-[12.5px] text-slate-400" title={v?.description ? `${label}\n${v.description}` : label}>{label}</span>
        {v ? (
          <VariableValue variable={v} view={view} label={name} value={v.value} onChange={(value) => update((d) => setPackVariable(d, v, value))} />
        ) : (
          <span className="text-[12px] text-slate-600">{t('未找到', 'Not found')}</span>
        )}
      </div>
    );
    if (v?.kind !== 'library') return row;
    return (
      <div key={name} className="space-y-1">
        {row}
        <LibraryNote variable={v} view={view} />
      </div>
    );
  };

  /** 所选的库的参数：名称以“库名去掉前缀 + ·”开头的变量 */
  const params = (of: string) => {
    const selector = varByName(of);
    if (!selector) return <p className="text-[12px] text-slate-600">{t(`变量「${of}」未找到`, `Variable "${of}" not found`)}</p>;
    const chosen = selector.value.trim();
    const short = selector.prefix && chosen.startsWith(selector.prefix) ? chosen.slice(selector.prefix.length) : chosen;
    const list = short ? view.variables.filter((v) => v.name.trim().startsWith(`${short}·`)) : [];
    if (!list.length) return <p className="text-[12px] text-slate-500">{t(`「${chosen || '（未选）'}」没有参数`, `"${chosen || '(none selected)'}" has no parameters`)}</p>;
    return list.map((v) => control(v.name.trim(), v.name.trim().slice(short.length + 1)));
  };

  return (
    <div className="space-y-3 px-4 pb-4">
      {panel.dashboard && <DashboardCard packId={packId} spec={panel.dashboard} />}
      {panel.sections.map((s, i) => (
        <PanelSection key={i} title={s.title} collapsed={s.collapsed}>
          {s.controls.map((name) => control(name, name))}
          {s.paramsOf && params(s.paramsOf)}
          {s.observeToggle && (
            <div className="flex items-center gap-2 text-[12.5px] text-slate-400">
              <span className="w-24 shrink-0">{t('观察模式', 'Observe mode')}</span>
              <Toggle color="blue" checked={config.observeMode} label={t('观察模式', 'Observe mode')} onChange={setObserve} />
              <span className="text-[11px] text-slate-500">{t('照常决策、记录，只是不点击', 'Decides and records as usual, but does not click')}</span>
            </div>
          )}
          {s.readouts.map((r, k) => {
            const entry = runtimeData.find((d) => d.key === r.data);
            const fields = r.fields.length ? r.fields : [''];
            return (
              <div key={k} className="space-y-0.5 text-[12px]">
                {r.label && <div className="text-slate-500">{r.label}</div>}
                <div className={r.grid ? 'grid grid-cols-[repeat(auto-fill,minmax(136px,1fr))] gap-x-3 gap-y-2 pt-1' : 'space-y-0.5'}>
                  {fields.map((f) => (
                    <div key={f} className={r.grid ? 'min-w-0' : cx('flex gap-2', r.big && 'items-baseline')}>
                      <span className={cx('truncate font-mono text-slate-500', r.grid ? 'block' : 'w-24 shrink-0')}>{f || r.data}</span>
                      <span className={cx('min-w-0 break-all', entry ? 'text-slate-200' : 'text-slate-600', r.big && 'text-2xl font-semibold tabular-nums')}>{readField(entry?.preview, f)}</span>
                    </div>
                  ))}
                </div>
              </div>
            );
          })}
          {s.stats && <Stats stats={s.stats} />}
        </PanelSection>
      ))}
      {panel.actions.length > 0 && (
        // 面板很长，按钮固定在底部，不用滚到最后才找得到
        <div className="sticky bottom-0 z-10 -mx-4 flex flex-wrap gap-2 border-t border-line bg-panel px-4 py-2.5">
          {panel.actions.map((a, i) => (
            <Button
              key={i}
              tone={a.run === 'start' ? 'success' : a.run === 'stop' ? 'danger' : 'default'}
              disabled={(a.run === 'start' && (!idle || !flow)) || (a.run === 'stop' && idle)}
              title={a.run === 'start' ? (flow ? t(`开始方案当前选中的流程「${flow.name}」`, `Start the scheme's selected flow "${flow.name}"`) : t('方案里还没有流程', 'The scheme has no flows yet')) : undefined}
              onClick={() => void act(a)}
            >
              {a.label}
            </Button>
          ))}
        </div>
      )}
    </div>
  );
}

/** 被引用的包声明的面板；多个时切换 */
export function PackPanels() {
  const { composition } = useStore();
  const panels = composition.packs.filter((u) => u.pack.panel).map((u) => ({ id: u.pack.id, name: u.pack.name || u.pack.id, panel: u.pack.panel! }));
  const [selected, setSelected] = useState<string | null>(null);
  const current = panels.find((p) => p.id === selected) ?? panels[0];
  if (!current) return <p className="px-4 text-[12px] text-slate-500">{t('引用的包里没有操作面板。', 'None of the referenced packs has a control panel.')}</p>;
  return (
    <div className="min-h-0 flex-1 overflow-y-auto">
      {panels.length > 1 && (
        <div className="flex gap-1.5 px-4 pb-2">
          {panels.map((p) => (
            <Button key={p.id} className="h-6 px-2 text-[12px]" tone={p.id === current.id ? 'primary' : 'default'} onClick={() => setSelected(p.id)}>
              {p.name}
            </Button>
          ))}
        </div>
      )}
      {current.panel.title && <h2 className="px-4 pb-2 text-[14px] font-semibold text-slate-100">{current.panel.title}</h2>}
      <PanelView key={current.id} packId={current.id} panel={current.panel} />
    </div>
  );
}
