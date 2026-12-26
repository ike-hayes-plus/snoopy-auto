/** 配置页「流程编排」：选流程、录制、步骤增删改排 */
import { Copy, GripVertical, Hourglass, Pencil, Plus, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { describeStep, stepTypeLabel } from '../../../shared/describe';
import { t } from '../../../shared/i18n';
import type { StepStatus } from '../../../shared/ipc';
import type { Flow, StepType } from '../../../shared/types';
import { newFlow, newStep, uid } from '../../lib/factory';
import { useStore } from '../../store';
import { PackBadge, ReadOnly } from '../packs-ui';
import { Badge, Button, cx, IconButton, Input, Select, Toggle } from '../ui';
import { RepeatEditor, UnattendedEditor } from './FlowSettings';
import { StepEditor } from './StepEditor';

function stepBadge(): Record<StepStatus, { tone: 'green' | 'amber' | 'red' | 'gray'; text: string }> {
  return {
    done: { tone: 'green', text: t('已完成', 'Done') },
    running: { tone: 'amber', text: t('执行中', 'Running') },
    failed: { tone: 'red', text: t('失败', 'Failed') },
    skipped: { tone: 'gray', text: t('已跳过', 'Skipped') },
    pending: { tone: 'gray', text: t('待执行', 'Pending') },
  };
}

export function FlowSection() {
  const { config, view, update, runner, packLabel, runtimeId, pick, browser, startRecording, cancelPick } = useStore();
  const recording = pick?.kind === 'record';
  const flow = view.flows.find((f) => f.id === config.activeFlowId) ?? view.flows[0];
  // 包的流程只读（可以试运行、复制为方案的流程）
  const flowIndex = flow ? config.flows.findIndex((f) => f.id === flow.id) : -1;
  const pack = flow ? packLabel(flow.id) : null;
  const [expanded, setExpanded] = useState<string | null>(null);
  const [renaming, setRenaming] = useState(false);
  const [dragFrom, setDragFrom] = useState<number | null>(null);
  const [dragOver, setDragOver] = useState<number | null>(null);
  // 页签只放直接运行的流程；被别的流程调用的、包里带的收进「子流程」下拉，不占地方
  const called = new Set(view.flows.flatMap((f) => f.steps.flatMap((s) => (s.type === 'runFlow' && s.flowId !== f.id ? [s.flowId] : []))));
  const isSub = (f: Flow) => !!packLabel(f.id) || called.has(f.id);
  const tabs = view.flows.filter((f) => !isSub(f));
  const subFlows = view.flows.filter(isSub);
  const idle = runner.status === 'idle';
  const select = (id: string) => {
    setRenaming(false);
    update((d) => void (d.activeFlowId = id));
  };
  const statuses = flow && runner.stack.some((f) => f.flowId === runtimeId(flow.id)) ? runner.stepStatuses : {};

  const setFlow = (mut: (f: Flow) => void) => update((d) => mut(d.flows[flowIndex]!));
  const addFlow = () =>
    update((d) => {
      const f = newFlow(d);
      d.flows.push(f);
      d.activeFlowId = f.id;
    });
  const addStep = (type: StepType) =>
    !pack &&
    update((d) => {
      const s = newStep(type, d);
      if (!d.flows.length) {
        const f = newFlow(d);
        d.flows.push(f);
        d.activeFlowId = f.id;
      }
      (d.flows.find((f) => f.id === d.activeFlowId) ?? d.flows[0]!).steps.push(s);
      setExpanded(s.id);
    });

  const move = (from: number, to: number) =>
    setFlow((f) => {
      const [s] = f.steps.splice(from, 1);
      f.steps.splice(to, 0, s!);
    });

  return (
    <section className="flex min-h-0 flex-1 flex-col border-b border-line">
      <div className="flex items-center justify-between px-4 pt-3.5 pb-2.5">
        <h2 className="text-[14px] font-semibold whitespace-nowrap text-slate-100">{t('流程编排', 'Flows')}</h2>
        <Button
          className={cx('ml-auto mr-2 h-7 px-2', recording && 'border-red-500/60 bg-red-500/15 text-red-200')}
          disabled={!recording && (!!pack || !idle || !browser.open)}
          title={
            recording
              ? t('停止录制', 'Stop recording')
              : pack
                ? t('包里的流程只读，不能录制', 'Flows in a pack are read-only and cannot be recorded')
                : !browser.open
                  ? t('先打开浏览器', 'Open the browser first')
                  : t('录制：在页面上操作，点击、输入、回车依次记成当前流程的步骤，组件自动采集', 'Record: clicks, typing and Enter on the page become steps of the current flow, and components are picked automatically')
          }
          onClick={() => void (recording ? cancelPick() : startRecording())}
        >
          <span className={cx('size-2 rounded-full bg-red-500', recording && 'animate-pulse')} />
          {recording ? t('停止', 'Stop') : t('录制', 'Record')}
        </Button>
        <Select
          className="h-7 w-[128px] border-blue-500/40 bg-blue-500/10 text-blue-200"
          value=""
          disabled={!!pack}
          onChange={(e) => e.target.value && addStep(e.target.value as StepType)}
        >
          <option value="">{t('＋ 添加步骤', '+ Add step')}</option>
          {Object.entries(stepTypeLabel()).map(([k, label]) => (
            <option key={k} value={k}>
              {label}
            </option>
          ))}
        </Select>
      </div>

      {tabs.length > 0 && (
        <div role="tablist" aria-label={t('流程', 'Flows')} className="flex flex-wrap gap-1.5 px-4 pb-2">
          {tabs.map((f) => (
            <button
              key={f.id}
              type="button"
              role="tab"
              aria-selected={f.id === flow?.id}
              disabled={!idle && f.id !== flow?.id}
              title={idle ? t('选中后，点「开始」跑的就是它', 'Run starts the selected flow') : t('流程运行中，不能切换', "Can't switch while a flow is running")}
              onClick={() => select(f.id)}
              className={cx(
                'max-w-full truncate rounded-md border px-2.5 py-1 text-[12.5px] transition-colors disabled:cursor-not-allowed disabled:opacity-40',
                f.id === flow?.id ? 'border-blue-500/60 bg-blue-500/15 text-blue-100' : 'border-line text-slate-400 hover:text-slate-200',
              )}
            >
              {f.name || t('未命名流程', 'Untitled flow')}
            </button>
          ))}
        </div>
      )}

      <div className="flex items-center justify-end gap-1.5 px-4 pb-2.5">
        {renaming && flow ? (
          <Input aria-label={t('流程名称', 'Flow name')} autoFocus value={flow.name} onChange={(e) => setFlow((f) => void (f.name = e.target.value))} onBlur={() => setRenaming(false)} onKeyDown={(e) => e.key === 'Enter' && setRenaming(false)} />
        ) : subFlows.length > 0 && (
          <Select aria-label={t('查看子流程', 'View sub-flow')} value={flow && isSub(flow) ? flow.id : ''} disabled={!idle} onChange={(e) => e.target.value && select(e.target.value)}>
            <option value="">{t(`子流程（${subFlows.length} 个）…`, `Sub-flows (${subFlows.length})…`)}</option>
            {subFlows.map((f) => (
              <option key={f.id} value={f.id}>
                {f.name || t('未命名流程', 'Untitled flow')}
                {t(`（${f.steps.length} 步）`, ` (${f.steps.length} step${f.steps.length === 1 ? '' : 's'})`)}
                {packLabel(f.id) ? t(` · 包「${packLabel(f.id)}」`, ` · pack "${packLabel(f.id)}"`) : ''}
              </option>
            ))}
          </Select>
        )}
        <IconButton title={t('新建流程', 'New flow')} disabled={!idle} onClick={addFlow}>
          <Plus size={15} />
        </IconButton>
        <IconButton title={t('重命名流程', 'Rename flow')} disabled={!flow || !!pack} onClick={() => setRenaming(true)}>
          <Pencil size={14} />
        </IconButton>
        <IconButton
          title={pack ? t('复制为方案的流程', 'Copy as a scheme flow') : t('复制流程', 'Duplicate flow')}
          disabled={!flow || !idle}
          onClick={() =>
            update((d) => {
              const src = flow!;
              const ids = new Map(src.steps.map((s) => [s.id, uid()]));
              // 步骤 id 换新；循环起点、失效规则的恢复起点跟着换（复制包的流程时，其中引用包条目的地方保持带前缀，照样指向包）
              const step = (id: string) => ids.get(id) ?? id;
              const copy: Flow = {
                ...structuredClone(src),
                id: uid(),
                name: t(`${src.name} 副本`, `${src.name} copy`),
                steps: src.steps.map((s) => ({ ...structuredClone(s), id: ids.get(s.id)! })),
                repeat: { ...structuredClone(src.repeat), fromStepId: step(src.repeat.fromStepId) },
                unattended: {
                  ...structuredClone(src.unattended),
                  rules: src.unattended.rules.map((r) => ({ ...structuredClone(r), id: uid(), restartFromStepId: step(r.restartFromStepId) })),
                },
              };
              d.flows.splice(flowIndex < 0 ? d.flows.length : flowIndex + 1, 0, copy);
              d.activeFlowId = copy.id;
            })
          }
        >
          <Copy size={14} />
        </IconButton>
        <IconButton
          title={t('删除流程', 'Delete flow')}
          disabled={!flow || !idle || !!pack}
          onClick={() =>
            confirm(t(`删除流程「${flow!.name}」？`, `Delete flow "${flow!.name}"?`)) &&
            update((d) => {
              d.flows.splice(flowIndex, 1);
              d.activeFlowId = d.flows[0]?.id;
            })
          }
        >
          <Trash2 size={14} />
        </IconButton>
      </div>

      {/* 循环与无人值守设置随步骤一起滚动：展开后可能很高，放在滚动区外会溢出到下方日志区底下 */}
      <div className="min-h-0 flex-1 space-y-2 overflow-y-auto px-4 pb-3">
        {pack && (
          <p className="flex items-center gap-1.5 rounded bg-blue-500/10 px-2 py-1 text-[11.5px] text-blue-300">
            <PackBadge label={pack} />
            {t('包里的流程：只读，可以试运行；要改就复制为方案的流程，或去编辑包。', 'Pack flow: read-only, but you can test-run it. To change it, copy it as a scheme flow or edit the pack.')}
          </p>
        )}
        {flow && (
          <ReadOnly on={!!pack}>
            <div className="pb-0.5">
              <RepeatEditor flow={flow} onChange={(f) => setFlow((x) => void (x.repeat = f.repeat))} />
              <UnattendedEditor flow={flow} onChange={(f) => setFlow((x) => void (x.unattended = f.unattended))} />
            </div>
          </ReadOnly>
        )}
        {!flow && (
          <Button className="w-full" onClick={addFlow}>
            <Plus size={14} />
            {t('新建流程', 'New flow')}
          </Button>
        )}
        {flow?.steps.length === 0 && <p className="py-4 text-center text-[12px] text-slate-500">{t('点击右上角“添加步骤”开始编排', 'Click "Add step" at the top right to start building')}</p>}
        {flow?.steps.map((step, i) => {
          const status = statuses[runtimeId(step.id)];
          const isRunning = runner.status !== 'idle' && runner.stack.some((f) => f.currentStepId === runtimeId(step.id));
          const open = expanded === step.id;
          return (
            <div
              key={step.id}
              onDragOver={(e) => {
                if (dragFrom === null) return;
                e.preventDefault();
                setDragOver(i);
              }}
              onDrop={() => {
                if (dragFrom !== null && dragFrom !== i) move(dragFrom, i);
                setDragFrom(null);
                setDragOver(null);
              }}
              className={cx(
                'rounded-md border bg-panel-2 transition-colors',
                isRunning ? 'border-amber-500/60' : open ? 'border-blue-500/50' : 'border-line',
                dragOver === i && dragFrom !== i && 'border-t-2 border-t-blue-400',
                !step.enabled && 'opacity-50',
              )}
            >
              <div className="flex min-h-12 items-center gap-1.5 py-1.5 pr-2 pl-1">
                <span
                  draggable={idle && !pack}
                  onDragStart={() => setDragFrom(i)}
                  onDragEnd={() => {
                    setDragFrom(null);
                    setDragOver(null);
                  }}
                  className="cursor-grab p-1 text-slate-500 active:cursor-grabbing"
                  title={t('拖动调整顺序', 'Drag to reorder')}
                >
                  <GripVertical size={15} />
                </span>
                <button type="button" className="min-w-0 flex-1 text-left" onClick={() => setExpanded(open ? null : step.id)}>
                  <div className="truncate text-[13px] text-slate-100">
                    {i + 1}. {step.name || stepTypeLabel()[step.type]}
                  </div>
                  <div className="truncate text-[11px] text-slate-500">
                    {describeStep(view, step)}
                    {step.runIf && t(' · 有执行条件', ' · has run condition')}
                    {step.observed && t(' · 受观察模式控制', ' · observe mode')}
                    {step.onceKey.trim() && t(' · 每键一次', ' · once per key')}
                    {step.autoClosePopup === 'off' && t(' · 不关弹窗', ' · popups left open')}
                  </div>
                </button>
                {status && (
                  <Badge tone={stepBadge()[status].tone}>
                    {status === 'running' && <Hourglass size={11} />}
                    {stepBadge()[status].text}
                  </Badge>
                )}
                <Toggle checked={step.enabled} disabled={!!pack} label={t('启用步骤', 'Enable step')} onChange={(v) => setFlow((f) => void (f.steps[i]!.enabled = v))} />
                <IconButton title={pack ? t('查看', 'View') : t('编辑', 'Edit')} onClick={() => setExpanded(open ? null : step.id)}>
                  <Pencil size={14} />
                </IconButton>
                <IconButton title={t('删除', 'Delete')} disabled={!idle || !!pack} onClick={() => setFlow((f) => void f.steps.splice(i, 1))}>
                  <Trash2 size={14} />
                </IconButton>
              </div>
              {open && (
                <div className="border-t border-line px-3 py-2.5">
                  <ReadOnly on={!!pack}>
                    <StepEditor step={step} onChange={(s) => setFlow((f) => void (f.steps[i] = s))} />
                  </ReadOnly>
                </div>
              )}
            </div>
          );
        })}
      </div>
    </section>
  );
}
