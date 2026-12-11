/**
 * 右侧栏：流程编排（多流程、循环设置、步骤增删改排）与执行日志。
 */
import { Copy, GripVertical, Hourglass, Pencil, Plus, Repeat, ShieldCheck, Trash2 } from 'lucide-react';
import { memo, useEffect, useRef, useState } from 'react';
import { describeStep, STEP_TYPE_LABEL } from '../../shared/describe';
import { packOf } from '../../shared/packs';
import type { StepStatus } from '../../shared/ipc';
import type { Flow, Step, StepType } from '../../shared/types';
import { api } from '../lib/api';
import { newCondition, newFlow, newRecoveryRule, newScript, newStep, uid } from '../lib/factory';
import { useStore, type UiLog } from '../store';
import { ConditionEditor, DataMatchFields, DomSelect, OcrModeSelect, RegionSelect, TargetSelect } from './editors';
import { Badge, Button, Check, cx, Field, IconButton, Input, NumberInput, Select, Toggle } from './ui';
import { PackBadge, ReadOnly } from './packs-ui';
import { PackPanels } from './PackPanel';

const STEP_BADGE: Record<StepStatus, { tone: 'green' | 'amber' | 'red' | 'gray'; text: string }> = {
  done: { tone: 'green', text: '已完成' },
  running: { tone: 'amber', text: '执行中' },
  failed: { tone: 'red', text: '失败' },
  skipped: { tone: 'gray', text: '已跳过' },
  pending: { tone: 'gray', text: '待执行' },
};

// ───────────────────────── 步骤编辑 ─────────────────────────

function StepEditor({ step, onChange }: { step: Step; onChange(s: Step): void }) {
  const set = <K extends keyof Step>(k: K, v: Step[K]) => onChange({ ...step, [k]: v } as Step);
  return (
    <div className="space-y-2.5">
      <Field label="名称（可选，留空自动描述）">
        <Input value={step.name} placeholder={STEP_TYPE_LABEL[step.type]} onChange={(e) => set('name', e.target.value)} />
      </Field>

      {step.type === 'navigate' && (
        <Field label="网址" hint="支持 {{变量}}、{{data.数据名.字段}}">
          <Input className="font-mono text-[12px]" value={step.url} onChange={(e) => onChange({ ...step, url: e.target.value })} />
        </Field>
      )}
      {step.type === 'click' && (
        <Field label="点击目标" hint="H5 模式发送触摸点按，Web 模式发送鼠标点击">
          <TargetSelect value={step.target} onChange={(target) => onChange({ ...step, target })} />
        </Field>
      )}
      {step.type === 'input' && (
        <>
          <Field label="输入框">
            <DomSelect value={step.componentId} onChange={(componentId) => onChange({ ...step, componentId })} />
          </Field>
          <Field label="内容" hint="支持 {{变量}}（如 {{测试账号}}）与 {{data.数据名.字段}}">
            <Input value={step.value} onChange={(e) => onChange({ ...step, value: e.target.value })} />
          </Field>
          <Check checked={step.clear} onChange={(clear) => onChange({ ...step, clear })} label="先清空再输入" />
        </>
      )}
      {(step.type === 'wait' || step.type === 'assert') && (
        <Field label={step.type === 'wait' ? '等待直到' : '断言条件'}>
          <ConditionEditor value={step.condition} onChange={(condition) => onChange({ ...step, condition })} />
        </Field>
      )}
      {step.type === 'wait' && (
        <Field label="轮询间隔（毫秒）">
          <NumberInput min={50} value={step.pollIntervalMs} onValue={(v) => onChange({ ...step, pollIntervalMs: Math.max(50, Math.round(v)) })} />
        </Field>
      )}
      {step.type === 'sleep' && (
        <Field label="时长（毫秒）" hint="填写上限即在两者之间随机，如 1000 ~ 5000；上限为 0 时固定时长">
          <div className="flex items-center gap-1.5">
            <NumberInput aria-label="最短时长" min={0} value={step.durationMs} onValue={(v) => onChange({ ...step, durationMs: Math.max(0, Math.round(v)) })} />
            <span className="text-[12px] text-slate-500">~</span>
            <NumberInput aria-label="最长时长" min={0} value={step.maxDurationMs} onValue={(v) => onChange({ ...step, maxDurationMs: Math.max(0, Math.round(v)) })} />
          </div>
        </Field>
      )}
      {step.type === 'scroll' && (
        <>
          <div className="grid grid-cols-2 gap-2">
            <Field label="滚动对象">
              <DomSelect value={step.containerId} emptyLabel="（整个页面）" onChange={(containerId) => onChange({ ...step, containerId })} />
            </Field>
            <Field label="每次距离（像素）" hint="负数向上">
              <NumberInput value={step.distance} onValue={(v) => onChange({ ...step, distance: Math.round(v) })} />
            </Field>
          </div>
          <Check checked={!!step.until} onChange={(v) => onChange({ ...step, until: v ? newCondition('domVisible') : undefined })} label="一直滚动，直到条件成立" />
          {step.until && (
            <>
              <ConditionEditor value={step.until} onChange={(until) => onChange({ ...step, until })} />
              <div className="grid grid-cols-2 gap-2">
                <Field label="最多滚动次数">
                  <NumberInput min={1} value={step.maxTimes} onValue={(v) => onChange({ ...step, maxTimes: Math.max(1, Math.round(v)) })} />
                </Field>
                <Field label="每次间隔（毫秒）">
                  <NumberInput min={0} value={step.intervalMs} onValue={(v) => onChange({ ...step, intervalMs: Math.max(0, Math.round(v)) })} />
                </Field>
              </div>
            </>
          )}
        </>
      )}
      {step.type === 'injectScript' && <ScriptStepFields step={step} onChange={onChange} />}
      {step.type === 'runFlow' && <RunFlowFields step={step} onChange={onChange} />}
      {step.type === 'compute' && <ComputeStepFields step={step} onChange={onChange} />}
      {step.type === 'readText' && (
        <>
          <Field label="Canvas 区域" hint="区域只框住要读的文字，识别更准；首次使用会下载识别模型">
            <div className="flex gap-1.5">
              <RegionSelect value={step.regionId} onChange={(regionId) => onChange({ ...step, regionId })} />
              <OcrModeSelect value={step.mode} onChange={(mode) => onChange({ ...step, mode })} />
            </div>
          </Field>
          <Field label="存入运行数据" hint="“数字”方式能解析成数字时存数字（去掉千分位逗号），否则存文字">
            <Input aria-label="存入的数据名" className="font-mono" value={step.saveAs} onChange={(e) => onChange({ ...step, saveAs: e.target.value.replace(/[\s.{}]/g, '') })} />
          </Field>
        </>
      )}
      {step.type === 'clickPlan' && (
        <>
          <div className="grid grid-cols-2 gap-2">
            <Field label="运行数据名">
              <Input aria-label="点击计划数据名" className="font-mono" value={step.key} onChange={(e) => onChange({ ...step, key: e.target.value.replace(/[\s.{}]/g, '') })} />
            </Field>
            <Field label="字段（可空）">
              <Input aria-label="点击计划字段" className="font-mono" value={step.path} placeholder="plan" onChange={(e) => onChange({ ...step, path: e.target.value.trim() })} />
            </Field>
          </div>
          <p className="text-[11.5px] leading-snug text-slate-500">
            计划格式：<code className="text-slate-400">[{'{'} click: '组件名', times: 2, delayMs: 0 {'}'}, …]</code>，组件名为 DOM 组件或 Canvas 区域的名称；数据为 <code className="text-slate-400">{'{'} act: false {'}'}</code>（skip 的结果）或计划为空时不点击。整份计划先校验再点击。
          </p>
          <Field label="两次点击间隔（毫秒）">
            <NumberInput min={0} value={step.intervalMs} onValue={(v) => onChange({ ...step, intervalMs: Math.max(0, Math.round(v)) })} />
          </Field>
        </>
      )}
      {step.type === 'waitData' && (
        <>
          <Field label="等待这条数据在本步骤开始后更新" hint="可再加比较：只有满足的更新才算，例如 status 等于 open">
            <DataMatchFields value={step} onChange={(v) => onChange(v)} />
          </Field>
          <Check checked={step.consume} onChange={(consume) => onChange({ ...step, consume })} label="取用后删除（同一份数据只处理一次）" />
        </>
      )}
      {step.type === 'clearData' && (
        <Field label="数据名" hint="留空清空全部运行数据">
          <Input className="font-mono" value={step.key} placeholder="（全部）" onChange={(e) => onChange({ ...step, key: e.target.value.trim() })} />
        </Field>
      )}
      {step.type === 'pressKey' && (
        <Field label="按键" hint="如 Enter、Escape、Control+A">
          <Input value={step.key} onChange={(e) => onChange({ ...step, key: e.target.value })} />
        </Field>
      )}

      <div className="space-y-2 rounded-md border border-line/70 bg-black/15 p-2">
        <Check checked={!!step.runIf} onChange={(v) => set('runIf', v ? newCondition('data') : undefined)} label="执行条件：不成立时跳过本步骤" />
        {step.runIf && <ConditionEditor value={step.runIf} onChange={(runIf) => set('runIf', runIf)} />}
        <Check checked={step.observed} onChange={(v) => set('observed', v)} label="受观察模式控制（观察模式下只记日志、不执行）" />
        <Field label="每个键只执行一次（可空）" hint="如 {{data.round.id}}：同一局已执行过就跳过，失效恢复、重跑后也不会重复操作">
          <Input aria-label="每个键只执行一次" className="font-mono text-[12px]" value={step.onceKey} placeholder="{{data.round.id}}" onChange={(e) => set('onceKey', e.target.value)} />
        </Field>
      </div>

      <div className="grid grid-cols-2 gap-2">
        {step.type !== 'sleep' && (
          <Field label="超时（毫秒，0 = 不限时）">
            <NumberInput min={0} value={step.timeoutMs} onValue={(v) => set('timeoutMs', Math.max(0, Math.round(v)))} />
          </Field>
        )}
        <Field label="自动关弹窗">
          <Select value={step.autoClosePopup} onChange={(e) => set('autoClosePopup', e.target.value as Step['autoClosePopup'])}>
            <option value="inherit">跟随全局</option>
            <option value="on">开启</option>
            <option value="off">关闭（测弹窗时用）</option>
          </Select>
        </Field>
      </div>
      <Field label="失败策略">
        <div className="flex items-center gap-1.5">
          <Select
            className="flex-1"
            value={step.onFailure.policy}
            onChange={(e) => set('onFailure', { ...step.onFailure, policy: e.target.value as Step['onFailure']['policy'] })}
          >
            <option value="abort">中止流程</option>
            <option value="skip">跳过继续</option>
            <option value="retry">重试</option>
            <option value="pause">暂停，等人工处理</option>
          </Select>
          {step.onFailure.policy === 'retry' && (
            <>
              <NumberInput className="w-14" min={1} value={step.onFailure.retries} onValue={(v) => set('onFailure', { ...step.onFailure, retries: Math.max(1, Math.round(v)) })} />
              <span className="text-[12px] whitespace-nowrap text-slate-500">次，间隔</span>
              <NumberInput
                className="w-20"
                min={0}
                value={step.onFailure.retryIntervalMs}
                onValue={(v) => set('onFailure', { ...step.onFailure, retryIntervalMs: Math.max(0, Math.round(v)) })}
              />
              <span className="text-[12px] text-slate-500">ms</span>
            </>
          )}
        </div>
      </Field>
    </div>
  );
}

/** 调用子流程：从方案与包的流程里选（不能选自己所在的流程） */
function RunFlowFields({ step, onChange }: { step: Extract<Step, { type: 'runFlow' }>; onChange(s: Step): void }) {
  const { view, packLabel, update, editPack, runner } = useStore();
  const own = view.flows.find((f) => f.steps.some((s) => s.id === step.id));
  const flows = view.flows.filter((f) => f !== own);
  const target = flows.find((f) => f.id === step.flowId);
  // 方案（或正在编辑的包）自己的流程直接切过去；别的包里的流程进入编辑那个包并打开它
  const pack = target ? packOf(target.id) : null;
  const idle = runner.status === 'idle';
  const open = () => {
    if (!target) return;
    if (!pack) update((d) => void (d.activeFlowId = target.id));
    else void editPack(pack, target.id.slice(pack.length + 1));
  };
  return (
    <Field label="子流程" hint="子流程按自己的循环设置跑完后，本步骤完成；子流程运行期间，外层流程的失效规则照样检测。调用最多嵌套 3 层">
      <div className="flex gap-1.5">
      <Select aria-label="子流程" value={step.flowId} onChange={(e) => onChange({ ...step, flowId: e.target.value })}>
        <option value="">（请选择流程）</option>
        {step.flowId && !flows.some((f) => f.id === step.flowId) && <option value={step.flowId}>（流程不存在）</option>}
        {flows.map((f) => {
          const pack = packLabel(f.id);
          return (
            <option key={f.id} value={f.id}>
              {f.name || '未命名流程'}
              {pack ? `（包「${pack}」）` : ''}
            </option>
          );
        })}
      </Select>
      {target && (
        <Button
          className="px-2"
          disabled={!idle}
          title={!idle ? '流程运行中不能切换' : pack ? `进入编辑包「${packLabel(target.id)}」并打开这个流程` : '切到这个流程'}
          onClick={open}
        >
          编辑
        </Button>
      )}
      </div>
    </Field>
  );
}

function ComputeStepFields({ step, onChange }: { step: Extract<Step, { type: 'compute' }>; onChange(s: Step): void }) {
  const { view: config, update, openScripts } = useStore();
  const scripts = config.scripts.filter((s) => s.timing === 'compute');
  const script = scripts.find((s) => s.id === step.scriptId);
  return (
    <>
      <Field label="计算脚本" hint="在隔离的后台进程中运行，可读运行数据和数据集、用 lib() 引用库；在顶部“脚本”中编写">
        <div className="flex gap-1.5">
          <Select aria-label="计算脚本" value={script ? step.scriptId : ''} onChange={(e) => onChange({ ...step, scriptId: e.target.value })}>
            <option value="">（请选择计算脚本）</option>
            {scripts.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name || '未命名脚本'}
              </option>
            ))}
          </Select>
          {script ? (
            <Button className="px-2" onClick={() => openScripts(script.id)}>
              编辑
            </Button>
          ) : (
            <Button
              className="px-2"
              onClick={() => {
                const id = uid();
                update((d) => void d.scripts.push(newScript(d, { id, name: `计算 ${d.scripts.length + 1}`, timing: 'compute' })));
                onChange({ ...step, scriptId: id });
                openScripts(id);
              }}
            >
              新建
            </Button>
          )}
        </div>
      </Field>
      <Field label="返回值存为运行数据（可空）" hint="交给“执行点击计划”或条件使用，如 decision">
        <Input aria-label="计算结果数据名" className="font-mono" value={step.saveAs} onChange={(e) => onChange({ ...step, saveAs: e.target.value.replace(/[\s.{}]/g, '') })} />
      </Field>
    </>
  );
}

function ScriptStepFields({ step, onChange }: { step: Extract<Step, { type: 'injectScript' }>; onChange(s: Step): void }) {
  const { view: config, update, openScripts } = useStore();
  const script = config.scripts.find((s) => s.id === step.scriptId);
  return (
    <Field
      label="脚本"
      hint={
        script
          ? script.timing === 'beforeLoad'
            ? '页面加载前注入：之后打开的页面都会先执行它；拦截 WebSocket 请放在“打开网页”之前'
            : '立即在当前页执行一次，return 的值写入日志'
          : '在顶部“脚本”中编写'
      }
    >
      <div className="flex gap-1.5">
        <Select value={step.scriptId} onChange={(e) => onChange({ ...step, scriptId: e.target.value })}>
          <option value="">（请选择脚本）</option>
          {config.scripts
            .filter((s) => s.timing === 'beforeLoad' || s.timing === 'now')
            .map((s) => (
              <option key={s.id} value={s.id}>
                {s.name || '未命名脚本'}（{s.timing === 'beforeLoad' ? '加载前' : '立即'}）
              </option>
            ))}
        </Select>
        {script ? (
          <Button className="px-2" onClick={() => openScripts(script.id)}>
            编辑
          </Button>
        ) : (
          <Button
            className="px-2"
            onClick={() => {
              const id = uid();
              update((d) => void d.scripts.push(newScript(d, { id })));
              onChange({ ...step, scriptId: id });
              openScripts(id);
            }}
          >
            新建
          </Button>
        )}
      </div>
      {script?.timing === 'now' && (
        <Input
          className="mt-1.5 font-mono"
          aria-label="返回值存为运行数据"
          placeholder="返回值存为运行数据（数据名，可空）"
          value={step.saveAs}
          onChange={(e) => onChange({ ...step, saveAs: e.target.value.replace(/[\s.{}]/g, '') })}
        />
      )}
    </Field>
  );
}

// ───────────────────────── 流程 ─────────────────────────

function RepeatEditor({ flow, onChange }: { flow: Flow; onChange(f: Flow): void }) {
  const r = flow.repeat;
  const set = (patch: Partial<Flow['repeat']>) => onChange({ ...flow, repeat: { ...r, ...patch } });
  return (
    <div className="space-y-2 rounded-md border border-line bg-panel-2 p-2.5">
      <div className="flex items-center gap-1.5">
        <Repeat size={14} className="shrink-0 text-slate-400" />
        <Select className="w-28" value={r.mode} onChange={(e) => set({ mode: e.target.value as Flow['repeat']['mode'] })}>
          <option value="once">执行一次</option>
          <option value="times">指定次数</option>
          <option value="forever">无限循环</option>
        </Select>
        {r.mode === 'times' && (
          <>
            <NumberInput className="w-16" min={1} value={r.times} onValue={(v) => set({ times: Math.max(1, Math.round(v)) })} />
            <span className="text-[12px] text-slate-500">次</span>
          </>
        )}
        {r.mode !== 'once' && (
          <>
            <span className="ml-auto text-[12px] whitespace-nowrap text-slate-500">间隔</span>
            <NumberInput className="w-20" min={0} value={r.intervalMs} onValue={(v) => set({ intervalMs: Math.max(0, Math.round(v)) })} />
            <span className="text-[12px] text-slate-500">ms</span>
          </>
        )}
      </div>
      {r.mode !== 'once' && (
        <>
          <Field label="循环起点" hint="第一轮执行全部步骤，之后各轮从这一步开始（登录、进入页面等只执行一次）">
            <Select aria-label="循环起点" value={flow.steps.some((s) => s.id === r.fromStepId) ? r.fromStepId : ''} onChange={(e) => set({ fromStepId: e.target.value })}>
              <option value="">每轮从第 1 步开始</option>
              {flow.steps.map((s, i) => (
                <option key={s.id} value={s.id}>
                  从步骤 {i + 1} 开始 · {s.name || STEP_TYPE_LABEL[s.type]}
                </option>
              ))}
            </Select>
          </Field>
          <Check checked={!!r.stopWhen} onChange={(v) => set({ stopWhen: v ? newCondition('domVisible') : undefined })} label="满足条件时停止循环（每轮开始前检查）" />
          {r.stopWhen && <ConditionEditor value={r.stopWhen} onChange={(stopWhen) => set({ stopWhen })} />}
        </>
      )}
    </div>
  );
}

const minutes = (ms: number) => Math.round((ms / 60_000) * 10) / 10;

function UnattendedEditor({ flow, onChange }: { flow: Flow; onChange(f: Flow): void }) {
  const u = flow.unattended;
  const [open, setOpen] = useState(false);
  const set = (patch: Partial<Flow['unattended']>) => onChange({ ...flow, unattended: { ...u, ...patch } });
  const setRule = (i: number, patch: Partial<Flow['unattended']['rules'][number]>) => set({ rules: u.rules.map((r, k) => (k === i ? { ...r, ...patch } : r)) });
  const loopStart = flow.steps.findIndex((s) => s.id === flow.repeat.fromStepId);
  const stepOptions = flow.steps.map((s, i) => (
    <option key={s.id} value={s.id}>
      步骤 {i + 1} · {s.name || STEP_TYPE_LABEL[s.type]}
    </option>
  ));
  return (
    <div className="mt-2 rounded-md border border-line bg-panel-2">
      <div className="flex items-center gap-1.5 px-2.5 py-1.5">
        <ShieldCheck size={14} className={cx('shrink-0', u.enabled ? 'text-green-400' : 'text-slate-500')} />
        <button type="button" className="min-w-0 flex-1 truncate text-left text-[12.5px] text-slate-200" onClick={() => setOpen(!open)}>
          无人值守{u.enabled && `（${u.rules.filter((r) => r.enabled).length} 条失效规则）`}
        </button>
        <Toggle checked={u.enabled} label="无人值守" onChange={(enabled) => set({ enabled })} />
        <IconButton title={open ? '收起' : '展开'} onClick={() => setOpen(!open)}>
          <Pencil size={14} />
        </IconButton>
      </div>
      {open && (
        <div className="space-y-2.5 border-t border-line px-2.5 py-2.5">
          <p className="text-[11.5px] leading-snug text-slate-500">
            失效规则在执行到{loopStart > 0 ? `循环起点（步骤 ${loopStart + 1}）及之后` : '任意'}步骤时于后台检测，条件成立即中断当前步骤，等待后从指定步骤重新执行。
            {loopStart <= 0 && ' 建议先设置循环起点，避免登录过程中误判。'}
            “等人工处理”的规则（如登录时的滑块验证码）在任意步骤都检测：暂停并通知，处理完（条件不再成立）后自动从被中断的步骤继续。
          </p>
          {u.rules.map((rule, i) => (
            <div key={rule.id} className="space-y-1.5 rounded-md border border-line/70 bg-black/15 p-2">
              <div className="flex items-center gap-1.5">
                <Input aria-label="规则名称" value={rule.name} placeholder="规则名称（如 会话过期 / 游戏断线）" onChange={(e) => setRule(i, { name: e.target.value })} />
                <Toggle checked={rule.enabled} label="启用失效规则" onChange={(enabled) => setRule(i, { enabled })} />
                <IconButton title="删除规则" onClick={() => set({ rules: u.rules.filter((_, k) => k !== i) })}>
                  <Trash2 size={14} />
                </IconButton>
              </div>
              <Field label="条件成立视为失效">
                <ConditionEditor value={rule.condition} onChange={(condition) => setRule(i, { condition })} />
              </Field>
              <div className="grid grid-cols-2 gap-2">
                <Field label="恢复动作">
                  <Select aria-label="恢复动作" value={rule.action} onChange={(e) => setRule(i, { action: e.target.value as typeof rule.action })}>
                    <option value="restart">重新执行</option>
                    <option value="nextAccount">换下一个账号</option>
                    <option value="human">等人工处理</option>
                    <option value="escalate">交给上层（子流程用）</option>
                  </Select>
                </Field>
                {rule.action === 'human' && (
                  <Field label="最长等待（分钟，0 一直等）">
                    <NumberInput aria-label="最长等待" min={0} step={1} value={minutes(rule.humanWaitMs)} onValue={(v) => setRule(i, { humanWaitMs: Math.max(0, Math.round(v * 60_000)) })} />
                  </Field>
                )}
                {rule.action === 'human' && rule.humanWaitMs > 0 && (
                  <Field label="超时后">
                    <Select aria-label="超时后" value={rule.onHumanTimeout} onChange={(e) => setRule(i, { onHumanTimeout: e.target.value as typeof rule.onHumanTimeout })}>
                      <option value="abort">中止运行</option>
                      <option value="restart">重新执行</option>
                      <option value="nextAccount">换下一个账号</option>
                    </Select>
                  </Field>
                )}
                {rule.action === 'escalate' && <p className="self-end text-[11px] text-slate-500">本流程就此结束，调用它的步骤按失败处理；作为最外层运行时中止。</p>}
                {(rule.action === 'restart' || rule.action === 'nextAccount' || (rule.action === 'human' && rule.humanWaitMs > 0 && rule.onHumanTimeout !== 'abort')) && (
                  <Field label="从此步骤开始">
                    <Select aria-label="恢复起点" value={flow.steps.some((s) => s.id === rule.restartFromStepId) ? rule.restartFromStepId : ''} onChange={(e) => setRule(i, { restartFromStepId: e.target.value })}>
                      <option value="">步骤 1（从头执行）</option>
                      {stepOptions}
                    </Select>
                  </Field>
                )}
              </div>
              {(rule.action === 'nextAccount' || (rule.action === 'human' && rule.humanWaitMs > 0 && rule.onHumanTimeout === 'nextAccount')) && !u.autoSwitchAccount && (
                <p className="text-[11.5px] text-amber-300">未开启下方“允许自动换号”，{rule.action === 'human' ? '超时' : '命中'}时按重新执行处理。</p>
              )}
            </div>
          ))}
          <Button className="w-full" onClick={() => set({ rules: [...u.rules, newRecoveryRule()] })}>
            <Plus size={14} />
            添加失效规则
          </Button>
          <div className="grid grid-cols-2 gap-2">
            <Field label="检测间隔（秒）">
              <NumberInput min={0.2} step={0.5} value={u.checkIntervalMs / 1000} onValue={(v) => set({ checkIntervalMs: Math.max(200, Math.round(v * 1000)) })} />
            </Field>
            <Field label="连续恢复上限（次）">
              <NumberInput min={1} value={u.maxAttempts} onValue={(v) => set({ maxAttempts: Math.max(1, Math.round(v)) })} />
            </Field>
          </div>
          <Check
            checked={u.autoSwitchAccount}
            onChange={(autoSwitchAccount) => set({ autoSwitchAccount })}
            label="允许自动换号：“换下一个账号”的规则命中时，当前账号标记为用尽，换到下一个启用的账号（在左栏“账号”中配置）"
          />
          <Field label="恢复前等待（秒）" hint="第 n 次连续恢复等待 该值 × 3^(n-1)，最长 30 分钟；超过上限中止并通知，避免频繁重登被风控">
            <NumberInput min={0} value={u.retryDelayMs / 1000} onValue={(v) => set({ retryDelayMs: Math.max(0, Math.round(v * 1000)) })} />
          </Field>
          <div className="grid grid-cols-2 gap-2">
            <Field label="空闲告警（分钟，0 关闭）" hint="一轮超过该时长未结束则告警一次">
              <NumberInput min={0} step={0.5} value={minutes(u.idleAlertMs)} onValue={(v) => set({ idleAlertMs: Math.max(0, Math.round(v * 60_000)) })} />
            </Field>
            <Field label="告警附带运行数据" hint="如最近一条消息">
              <Input className="font-mono" value={u.idleAlertDataKey} placeholder="数据名（可空）" onChange={(e) => set({ idleAlertDataKey: e.target.value.replace(/[\s.{}]/g, '') })} />
            </Field>
          </div>
        </div>
      )}
    </div>
  );
}

function FlowSection() {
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
  const idle = runner.status === 'idle';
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
        <h2 className="text-[14px] font-semibold whitespace-nowrap text-slate-100">流程编排</h2>
        <Button
          className={cx('ml-auto mr-2 h-7 px-2', recording && 'border-red-500/60 bg-red-500/15 text-red-200')}
          disabled={!recording && (!!pack || !idle || !browser.open)}
          title={
            recording
              ? '停止录制'
              : pack
                ? '包里的流程只读，不能录制'
                : !browser.open
                  ? '先打开浏览器'
                  : '录制：在页面上操作，点击、输入、回车依次记成当前流程的步骤，组件自动采集'
          }
          onClick={() => void (recording ? cancelPick() : startRecording())}
        >
          <span className={cx('size-2 rounded-full bg-red-500', recording && 'animate-pulse')} />
          {recording ? '停止' : '录制'}
        </Button>
        <Select
          className="h-7 w-[128px] border-blue-500/40 bg-blue-500/10 text-blue-200"
          value=""
          disabled={!!pack}
          onChange={(e) => e.target.value && addStep(e.target.value as StepType)}
        >
          <option value="">＋ 添加步骤</option>
          {Object.entries(STEP_TYPE_LABEL).map(([k, label]) => (
            <option key={k} value={k}>
              {label}
            </option>
          ))}
        </Select>
      </div>

      <div className="flex items-center gap-1.5 px-4 pb-2.5">
        {renaming && flow ? (
          <Input autoFocus value={flow.name} onChange={(e) => setFlow((f) => void (f.name = e.target.value))} onBlur={() => setRenaming(false)} onKeyDown={(e) => e.key === 'Enter' && setRenaming(false)} />
        ) : (
          <Select value={flow?.id ?? ''} disabled={!idle} onChange={(e) => update((d) => void (d.activeFlowId = e.target.value))}>
            {!flow && <option value="">（暂无流程）</option>}
            {view.flows.map((f) => (
              <option key={f.id} value={f.id}>
                {f.name || '未命名流程'}（{f.steps.length} 步）{packLabel(f.id) ? ` · 包「${packLabel(f.id)}」` : ''}
              </option>
            ))}
          </Select>
        )}
        <IconButton title="新建流程" disabled={!idle} onClick={addFlow}>
          <Plus size={15} />
        </IconButton>
        <IconButton title="重命名流程" disabled={!flow || !!pack} onClick={() => setRenaming(true)}>
          <Pencil size={14} />
        </IconButton>
        <IconButton
          title={pack ? '复制为方案的流程' : '复制流程'}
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
                name: `${src.name} 副本`,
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
          title="删除流程"
          disabled={!flow || !idle || !!pack}
          onClick={() =>
            confirm(`删除流程「${flow!.name}」？`) &&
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
            包里的流程：只读，可以试运行；要改就复制为方案的流程，或去编辑包。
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
            新建流程
          </Button>
        )}
        {flow?.steps.length === 0 && <p className="py-4 text-center text-[12px] text-slate-500">点击右上角“添加步骤”开始编排</p>}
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
                  title="拖动调整顺序"
                >
                  <GripVertical size={15} />
                </span>
                <button type="button" className="min-w-0 flex-1 text-left" onClick={() => setExpanded(open ? null : step.id)}>
                  <div className="truncate text-[13px] text-slate-100">
                    {i + 1}. {step.name || STEP_TYPE_LABEL[step.type]}
                  </div>
                  <div className="truncate text-[11px] text-slate-500">
                    {describeStep(view, step)}
                    {step.runIf && ' · 有执行条件'}
                    {step.observed && ' · 受观察模式控制'}
                    {step.onceKey.trim() && ' · 每键一次'}
                    {step.autoClosePopup === 'off' && ' · 不关弹窗'}
                  </div>
                </button>
                {status && (
                  <Badge tone={STEP_BADGE[status].tone}>
                    {status === 'running' && <Hourglass size={11} />}
                    {STEP_BADGE[status].text}
                  </Badge>
                )}
                <Toggle checked={step.enabled} disabled={!!pack} label="启用步骤" onChange={(v) => setFlow((f) => void (f.steps[i]!.enabled = v))} />
                <IconButton title={pack ? '查看' : '编辑'} onClick={() => setExpanded(open ? null : step.id)}>
                  <Pencil size={14} />
                </IconButton>
                <IconButton title="删除" disabled={!idle || !!pack} onClick={() => setFlow((f) => void f.steps.splice(i, 1))}>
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

// ───────────────────────── 日志 ─────────────────────────

const time = (t: number) => new Date(t).toLocaleTimeString('zh-CN', { hour12: false });

function remaining(expiresAt: number | null, now: number): string {
  if (expiresAt === null) return '不失效';
  const s = Math.max(0, Math.ceil((expiresAt - now) / 1000));
  return s >= 3600 ? `${Math.floor(s / 3600)} 时 ${Math.floor((s % 3600) / 60)} 分` : s >= 60 ? `${Math.floor(s / 60)} 分 ${s % 60} 秒` : `${s} 秒`;
}

function DataList() {
  const { runtimeData, browser, run } = useStore();
  const [now, setNow] = useState(Date.now());
  const ticking = runtimeData.some((d) => d.expiresAt !== null);
  useEffect(() => {
    if (!ticking) return;
    const t = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(t);
  }, [ticking]);
  if (!browser.open) return <p className="px-4 text-[12px] text-slate-600">运行数据随浏览器存在，打开浏览器后脚本可用 snoopy.set 写入。</p>;
  if (!runtimeData.length) return <p className="px-4 text-[12px] text-slate-600">暂无数据。在脚本中用 snoopy.set('round', 值, {'{'} ttl: 毫秒 {'}'}) 写入。</p>;
  return (
    <div className="space-y-1 px-3 pb-3">
      {runtimeData.map((d) => (
        <div key={d.key} className="group rounded-md border border-line/60 bg-black/15 px-2.5 py-1.5">
          <div className="flex items-center gap-2 text-[12px]">
            <span className="truncate font-mono font-medium text-slate-100">{d.key}</span>
            <span className="text-slate-500">{time(d.updatedAt)}</span>
            <span className={cx('ml-auto shrink-0', d.expiresAt === null ? 'text-slate-500' : d.expiresAt - now < 3000 ? 'text-amber-300' : 'text-emerald-300')}>
              {remaining(d.expiresAt, now)}
            </span>
            <IconButton title="删除" className="size-6 opacity-0 group-hover:opacity-100" onClick={() => void run(() => api().deleteRuntimeData(d.key))}>
              <Trash2 size={12} />
            </IconButton>
          </div>
          <div className="mt-0.5 font-mono text-[11.5px] break-all text-slate-300 select-text" title={d.preview}>
            {d.preview}
          </div>
        </div>
      ))}
    </div>
  );
}

function DatasetList() {
  const { datasets, setDatasetDialog } = useStore();
  if (!datasets.length)
    return <p className="px-4 text-[12px] text-slate-600">暂无数据集。在脚本中用 snoopy.dataset('bets').add({'{'} ... {'}'}) 写入，按方案保存到磁盘，重启后仍在。</p>;
  return (
    <div className="space-y-1 px-3 pb-3">
      {datasets.map((d) => (
        <button
          key={`${d.name}:${d.shadowedBy ?? d.pack?.id ?? ''}`}
          type="button"
          disabled={!!d.shadowedBy}
          title={d.shadowedBy ? `方案里的这份数据集已由包「${d.shadowedBy}」接管，读写都去包里；文件仍保留在方案目录` : d.pack ? '所有引用这个包的方案共用这份数据' : undefined}
          onClick={() => setDatasetDialog(d.name)}
          className="flex w-full items-center gap-2 rounded-md border border-line/60 bg-black/15 px-2.5 py-1.5 text-left text-[12px] hover:border-blue-500/50 disabled:opacity-50 disabled:hover:border-line/60"
        >
          <span className="truncate font-mono font-medium text-slate-100">{d.name}</span>
          {d.pack && <PackBadge label={d.pack.name} />}
          {d.shadowedBy && <Badge tone="amber">已由包接管</Badge>}
          <span className="text-slate-400">{d.rows} 条</span>
          <span className="ml-auto text-slate-500">{new Date(d.updatedAt).toLocaleString('zh-CN', { hour12: false })}</span>
        </button>
      ))}
    </div>
  );
}

function LogSection() {
  const { logs, clearLogs, runtimeData, datasets, run } = useStore();
  const [tab, setTab] = useState<'logs' | 'data' | 'datasets'>('logs');
  const box = useRef<HTMLDivElement>(null);
  const stick = useRef(true);
  useEffect(() => {
    const el = box.current;
    if (el && stick.current) el.scrollTop = el.scrollHeight;
  }, [logs]);
  return (
    <section className="flex h-[34%] min-h-[180px] shrink-0 flex-col">
      <div className="flex items-center justify-between px-4 pt-3 pb-2">
        <div className="flex gap-3" role="tablist">
          {(
            [
              ['logs', '执行日志'],
              ['data', `运行数据${runtimeData.length ? `（${runtimeData.length}）` : ''}`],
              ['datasets', `数据集${datasets.length ? `（${datasets.length}）` : ''}`],
            ] as const
          ).map(([k, label]) => (
            <button
              key={k}
              type="button"
              role="tab"
              aria-selected={tab === k}
              onClick={() => setTab(k)}
              className={cx('text-[14px] font-semibold', tab === k ? 'text-slate-100' : 'text-slate-500 hover:text-slate-300')}
            >
              {label}
            </button>
          ))}
        </div>
        <div className="flex items-center">
          {tab === 'logs' && (
            <Button className="h-6 px-2 text-[12px]" tone="ghost" title="打开日志目录（按天保存，保留 14 天）" onClick={() => void run(() => api().openLogDir())}>
              日志文件
            </Button>
          )}
          {tab !== 'datasets' && (
            <Button
              className="h-6 px-2 text-[12px]"
              tone="ghost"
              onClick={() => (tab === 'logs' ? clearLogs() : void run(() => api().clearRuntimeData()))}
            >
              清空
            </Button>
          )}
        </div>
      </div>
      {tab === 'datasets' ? (
        <div className="min-h-0 flex-1 overflow-y-auto">
          <DatasetList />
        </div>
      ) : tab === 'data' ? (
        <div className="min-h-0 flex-1 overflow-y-auto">
          <DataList />
        </div>
      ) : (
      <div
        ref={box}
        onScroll={(e) => {
          const el = e.currentTarget;
          stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 24;
        }}
        className="min-h-0 flex-1 overflow-y-auto px-4 pb-3 font-mono text-[12px] leading-[1.7] select-text"
      >
        {logs.length === 0 && <p className="text-slate-600">暂无日志</p>}
        {logs.map((l) => (
          <LogRow key={l.id} log={l} />
        ))}
      </div>
      )}
    </section>
  );
}

/** 单条日志；memo 后新日志到来时旧条目不重渲染 */
const LogRow = memo(function LogRow({ log: l }: { log: UiLog }) {
  return (
    <div className={cx('break-all whitespace-pre-wrap', { info: 'text-slate-300', warn: 'text-amber-300', error: 'text-red-400' }[l.level])}>
      <span className="text-slate-500">[{time(l.time)}]</span> {l.message}
      {l.file && (
        <button type="button" className="ml-1.5 text-blue-400 hover:underline" onClick={() => void api().showFile(l.file!).catch(() => undefined)}>
          查看
        </button>
      )}
    </div>
  );
});

export function RightPanel() {
  // 引用的包声明了操作面板时，流程编排旁多一个“面板”标签页
  const { composition } = useStore();
  const hasPanel = composition.packs.some((u) => u.pack.panel);
  const [tab, setTab] = useState<'flow' | 'panel'>('flow');
  const current = hasPanel ? tab : 'flow';
  return (
    <aside className="flex w-[380px] shrink-0 flex-col border-l border-line bg-panel">
      {hasPanel && (
        <div className="flex gap-3 border-b border-line px-4 pt-2.5 pb-2" role="tablist">
          {(
            [
              ['flow', '流程'],
              ['panel', '面板'],
            ] as const
          ).map(([k, label]) => (
            <button
              key={k}
              type="button"
              role="tab"
              aria-selected={current === k}
              onClick={() => setTab(k)}
              className={cx('text-[13px] font-semibold', current === k ? 'text-slate-100' : 'text-slate-500 hover:text-slate-300')}
            >
              {label}
            </button>
          ))}
        </div>
      )}
      {current === 'flow' ? (
        <FlowSection />
      ) : (
        <section className="flex min-h-0 flex-1 flex-col border-b border-line pt-3">
          <PackPanels />
        </section>
      )}
      <LogSection />
    </aside>
  );
}

