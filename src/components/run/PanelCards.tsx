/**
 * 包的操作面板：按包里的声明用通用控件画出来（变量控件、运行数据、数据集统计、按钮），分到运行页的各部分。
 * 不存任何自己的状态；改的变量值存在方案里，和配置页的变量列表是同一份。
 */
import { Info } from 'lucide-react';
import { useState } from 'react';
import { t } from '../../../shared/i18n';
import { packOf, prefixed } from '../../../shared/packs';
import { areaOf, fillText } from '../../../shared/panel';
import type { Panel, PanelArea, PanelSection } from '../../../shared/types';
import { api } from '../../lib/api';
import { useStore } from '../../store';
import { LibraryNoteBody, libraryNoteLabel, setPackVariable, VariableValue } from '../packs-ui';
import { Button, cx, IconButton } from '../ui';
import { Card } from './Card';
import { Readouts, useRuntimeField } from './Readouts';
import { SectionStats } from './SectionStats';

/** 一个变量的控件；label 为面板上的名称 */
function Control({ name, label }: { name: string; label: string }) {
  const { view, update } = useStore();
  const [open, setOpen] = useState(false);
  const byName = (n: string) => view.variables.find((v) => v.name.trim() === n.trim());
  const v = byName(name);
  if (v?.showWhen && byName(v.showWhen.name)?.value !== v.showWhen.value) return null; // 现在用不上
  const about = v && libraryNoteLabel(v, view);
  const row = (
    <div className={cx('flex min-w-0 items-center gap-2', v?.percentOf && 'col-span-full')} title={(v?.kind !== 'library' && v?.description) || undefined}>
      <span className="flex w-24 shrink-0 items-center gap-0.5 text-[12.5px] text-slate-400">
        <span className="truncate" title={v?.description ? `${label}\n${v.description}` : label}>{label}</span>
        {about && (
          <IconButton className="size-5" title={about} aria-expanded={open} onClick={() => setOpen(!open)}>
            <Info size={13} />
          </IconButton>
        )}
      </span>
      {v ? (
        <VariableValue variable={v} view={view} label={name} value={v.value} onChange={(value) => update((d) => setPackVariable(d, v, value))} />
      ) : (
        <span className="text-[12px] text-slate-600">{t('未找到', 'Not found')}</span>
      )}
    </div>
  );
  if (!v || !about || !open) return row;
  return (
    <>
      {row}
      <div className="col-span-full">
        <LibraryNoteBody variable={v} view={view} />
      </div>
    </>
  );
}

/** 所选的库：short 为去掉前缀的名称，params 为它的参数，即名称以“short·”开头的变量 */
function useChosen(of: string) {
  const { view } = useStore();
  const selector = of ? view.variables.find((v) => v.name.trim() === of.trim()) : undefined;
  if (!selector) return null;
  const chosen = selector.value.trim();
  const short = selector.prefix && chosen.startsWith(selector.prefix) ? chosen.slice(selector.prefix.length) : chosen;
  return { chosen, short, params: short ? view.variables.map((v) => v.name.trim()).filter((n) => n.startsWith(`${short}·`)) : [] };
}

function Section({ section: s }: { section: PanelSection }) {
  const read = useRuntimeField();
  const chosen = useChosen(s.paramsOf);
  const seen = s.summary && read(s.summary.data);
  const summary = s.summary && (seen ? fillText(s.summary.text, seen) : s.summary.empty);
  const title = s.title || (chosen?.short ? t(`${chosen.short}的参数`, `${chosen.short} parameters`) : '');
  return (
    <Card title={title} aside={summary} collapsed={s.collapsed}>
      {(s.controls.length > 0 || !!chosen?.params.length) && (
        <div className="grid grid-flow-row-dense grid-cols-[repeat(auto-fill,minmax(190px,1fr))] gap-x-4 gap-y-2">
          {s.controls.map((name) => (
            <Control key={name} name={name} label={name} />
          ))}
          {chosen?.params.map((name) => (
            <Control key={name} name={name} label={name.slice(chosen.short.length + 1)} />
          ))}
        </div>
      )}
      {s.paramsOf && !chosen?.params.length && (
        <p className="text-[12px] text-slate-500">
          {chosen ? t(`「${chosen.chosen || '（未选）'}」没有参数`, `"${chosen.chosen || '(none selected)'}" has no parameters`) : t(`变量「${s.paramsOf}」未找到`, `Variable "${s.paramsOf}" not found`)}
        </p>
      )}
      <Readouts list={s.readouts} />
      {s.stats && <SectionStats stats={s.stats} />}
    </Card>
  );
}

/** 面板里属于这一部分的块 */
export function PanelSections({ panel, area }: { panel: Panel; area: PanelArea }) {
  return panel.sections.map((s, i) => areaOf(s) === area && <Section key={i} section={s} />);
}

/** 面板的按钮：固定在参数下面，不用滚到最后才找得到 */
export function PanelActions({ packId, panel }: { packId: string; panel: Panel }) {
  const { view, update, flush, run, runtimeId } = useStore();
  if (!panel.actions.length) return null;
  const act = async (a: Panel['actions'][number]) => {
    if (a.setVariable) {
      const v = view.variables.find((x) => x.name.trim() === a.setVariable!.name.trim());
      if (v) update((d) => setPackVariable(d, v, a.setVariable!.value));
    }
    if (a.runScript) {
      await flush();
      // 面板里的脚本 id 不带前缀时指本包的脚本；计算脚本最多跑 10 分钟（结果写入日志）
      const id = packOf(a.runScript) ? a.runScript : prefixed(packId, a.runScript);
      await run(() => api().runScript(runtimeId(id), 600_000));
    }
  };
  return (
    <div className="flex shrink-0 flex-wrap gap-2 border-t border-line px-3 py-2.5">
      {panel.actions.map((a, i) => (
        <Button key={i} onClick={() => void act(a)}>
          {a.label}
        </Button>
      ))}
    </div>
  );
}
