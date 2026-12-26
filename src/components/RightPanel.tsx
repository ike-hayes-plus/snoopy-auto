/**
 * 右侧栏：流程编排（多流程、循环设置、步骤增删改排）与执行日志。
 */
import { Copy, GripVertical, Hourglass, Pencil, Plus, Repeat, ShieldCheck, Trash2 } from 'lucide-react';
import { memo, useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from 'react';
import { describeStep, stepTypeLabel } from '../../shared/describe';
import { lang, t } from '../../shared/i18n';
import { packOf } from '../../shared/packs';
import type { StepStatus } from '../../shared/ipc';
import type { Flow, Step, StepType } from '../../shared/types';
import { api } from '../lib/api';
import { newCondition, newFlow, newRecoveryRule, newScript, newStep, uid } from '../lib/factory';
import { useStore, type UiLog } from '../store';
import { ConditionEditor, DataMatchFields, DomSelect, OcrModeSelect, RegionSelect, TargetSelect } from './editors';
import { Badge, Button, Check, cx, Field, IconButton, Input, NumberInput, Select, TextArea, Toggle } from './ui';
import { PackBadge, ReadOnly } from './packs-ui';
import { PackPanels } from './PackPanel';

function stepBadge(): Record<StepStatus, { tone: 'green' | 'amber' | 'red' | 'gray'; text: string }> {
  return {
    done: { tone: 'green', text: t('已完成', 'Done') },
    running: { tone: 'amber', text: t('执行中', 'Running') },
    failed: { tone: 'red', text: t('失败', 'Failed') },
    skipped: { tone: 'gray', text: t('已跳过', 'Skipped') },
    pending: { tone: 'gray', text: t('待执行', 'Pending') },
  };
}

// ───────────────────────── 步骤编辑 ─────────────────────────

function StepEditor({ step, onChange }: { step: Step; onChange(s: Step): void }) {
  const { run } = useStore();
  const set = <K extends keyof Step>(k: K, v: Step[K]) => onChange({ ...step, [k]: v } as Step);
  return (
    <div className="space-y-2.5">
      <Field label={t('名称（可选，留空自动描述）', 'Name (optional; leave blank to describe automatically)')}>
        <Input value={step.name} placeholder={stepTypeLabel()[step.type]} onChange={(e) => set('name', e.target.value)} />
      </Field>

      {step.type === 'navigate' && (
        <Field label={t('网址', 'URL')} hint={t('支持 {{变量}}、{{data.数据名.字段}}', 'Supports {{variable}} and {{data.name.field}}')}>
          <Input className="font-mono text-[12px]" value={step.url} onChange={(e) => onChange({ ...step, url: e.target.value })} />
        </Field>
      )}
      {step.type === 'click' && (
        <Field label={t('点击目标', 'Click target')} hint={t('H5 模式发送触摸点按，Web 模式发送鼠标点击', 'H5 mode sends a touch tap; Web mode sends a mouse click')}>
          <TargetSelect value={step.target} onChange={(target) => onChange({ ...step, target })} />
        </Field>
      )}
      {step.type === 'input' && (
        <>
          <Field label={t('输入框', 'Input box')}>
            <DomSelect value={step.componentId} onChange={(componentId) => onChange({ ...step, componentId })} />
          </Field>
          <Field label={t('内容', 'Text')} hint={t('支持 {{变量}}（如 {{测试账号}}）与 {{data.数据名.字段}}', 'Supports {{variable}} (e.g. {{test account}}) and {{data.name.field}}')}>
            <Input value={step.value} onChange={(e) => onChange({ ...step, value: e.target.value })} />
          </Field>
          <Check checked={step.clear} onChange={(clear) => onChange({ ...step, clear })} label={t('先清空再输入', 'Clear before typing')} />
        </>
      )}
      {step.type === 'select' && (
        <>
          <Field label={t('下拉框', 'Dropdown')} hint={t('只用于网页自带的下拉框；网页自己画的，用点击步骤先点开再点选项', 'Native dropdowns only; for custom-drawn ones, use click steps to open it and click the option')}>
            <DomSelect value={step.componentId} onChange={(componentId) => onChange({ ...step, componentId })} />
          </Field>
          <Field label={t('选项', 'Option')} hint={t('填选项的文字或值；支持 {{变量}} 与 {{data.数据名.字段}}', "The option's text or value; supports {{variable}} and {{data.name.field}}")}>
            <Input value={step.option} onChange={(e) => onChange({ ...step, option: e.target.value })} />
          </Field>
        </>
      )}
      {step.type === 'upload' && (
        <>
          <Field label={t('文件框或上传按钮', 'File field or upload button')}>
            <DomSelect value={step.componentId} onChange={(componentId) => onChange({ ...step, componentId })} />
          </Field>
          <Field label={t('文件（一行一个路径）', 'Files (one path per line)')} hint={t('支持 {{变量}}，换电脑时只改变量即可', 'Supports {{variable}}, so on another computer you only change the variable')}>
            <TextArea value={step.files} onChange={(e) => onChange({ ...step, files: e.target.value })} />
          </Field>
          <Button className="h-7 px-2" onClick={async () => {
            const files = await run(() => api().pickFiles());
            if (files?.length) onChange({ ...step, files: files.join('\n') });
          }}>
            {t('选择文件…', 'Choose files…')}
          </Button>
        </>
      )}
      {(step.type === 'wait' || step.type === 'assert') && (
        <Field label={step.type === 'wait' ? t('等待直到', 'Wait until') : t('断言条件', 'Assertion condition')}>
          <ConditionEditor value={step.condition} onChange={(condition) => onChange({ ...step, condition })} />
        </Field>
      )}
      {step.type === 'wait' && (
        <Field label={t('轮询间隔（毫秒）', 'Poll interval (ms)')}>
          <NumberInput min={50} value={step.pollIntervalMs} onValue={(v) => onChange({ ...step, pollIntervalMs: Math.max(50, Math.round(v)) })} />
        </Field>
      )}
      {step.type === 'sleep' && (
        <Field label={t('时长（毫秒）', 'Duration (ms)')} hint={t('填写上限即在两者之间随机，如 1000 ~ 5000；上限为 0 时固定时长', 'Set a maximum to pick a random time in between, e.g. 1000 ~ 5000; a maximum of 0 means a fixed duration')}>
          <div className="flex items-center gap-1.5">
            <NumberInput aria-label={t('最短时长', 'Minimum duration')} min={0} value={step.durationMs} onValue={(v) => onChange({ ...step, durationMs: Math.max(0, Math.round(v)) })} />
            <span className="text-[12px] text-slate-500">~</span>
            <NumberInput aria-label={t('最长时长', 'Maximum duration')} min={0} value={step.maxDurationMs} onValue={(v) => onChange({ ...step, maxDurationMs: Math.max(0, Math.round(v)) })} />
          </div>
        </Field>
      )}
      {step.type === 'scroll' && (
        <>
          <div className="grid grid-cols-2 gap-2">
            <Field label={t('滚动对象', 'Scroll target')}>
              <DomSelect value={step.containerId} emptyLabel={t('（整个页面）', '(Whole page)')} onChange={(containerId) => onChange({ ...step, containerId })} />
            </Field>
            <Field label={t('每次距离（像素）', 'Distance per scroll (px)')} hint={t('负数向上', 'Negative scrolls up')}>
              <NumberInput value={step.distance} onValue={(v) => onChange({ ...step, distance: Math.round(v) })} />
            </Field>
          </div>
          <Check checked={!!step.until} onChange={(v) => onChange({ ...step, until: v ? newCondition('domVisible') : undefined })} label={t('一直滚动，直到条件成立', 'Keep scrolling until a condition holds')} />
          {step.until && (
            <>
              <ConditionEditor value={step.until} onChange={(until) => onChange({ ...step, until })} />
              <div className="grid grid-cols-2 gap-2">
                <Field label={t('最多滚动次数', 'Max scrolls')}>
                  <NumberInput min={1} value={step.maxTimes} onValue={(v) => onChange({ ...step, maxTimes: Math.max(1, Math.round(v)) })} />
                </Field>
                <Field label={t('每次间隔（毫秒）', 'Interval (ms)')}>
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
          <Field label={t('Canvas 区域', 'Canvas region')} hint={t('区域只框住要读的文字，识别更准；首次使用会下载识别模型', 'Frame only the text to read for better accuracy; the OCR model downloads on first use')}>
            <div className="flex gap-1.5">
              <RegionSelect value={step.regionId} onChange={(regionId) => onChange({ ...step, regionId })} />
              <OcrModeSelect value={step.mode} onChange={(mode) => onChange({ ...step, mode })} />
            </div>
          </Field>
          <Field label={t('存入运行数据', 'Save to runtime data')} hint={t('“数字”方式能解析成数字时存数字（去掉千分位逗号），否则存文字', 'In "Number" mode, saves a number when the text parses as one (thousands separators removed); otherwise saves the text')}>
            <Input aria-label={t('存入的数据名', 'Data name to save as')} className="font-mono" value={step.saveAs} onChange={(e) => onChange({ ...step, saveAs: e.target.value.replace(/[\s.{}]/g, '') })} />
          </Field>
        </>
      )}
      {step.type === 'clickPlan' && (
        <>
          <div className="grid grid-cols-2 gap-2">
            <Field label={t('运行数据名', 'Runtime data name')}>
              <Input aria-label={t('点击计划数据名', 'Click plan data name')} className="font-mono" value={step.key} onChange={(e) => onChange({ ...step, key: e.target.value.replace(/[\s.{}]/g, '') })} />
            </Field>
            <Field label={t('字段（可空）', 'Field (optional)')}>
              <Input aria-label={t('点击计划字段', 'Click plan field')} className="font-mono" value={step.path} placeholder="plan" onChange={(e) => onChange({ ...step, path: e.target.value.trim() })} />
            </Field>
          </div>
          <p className="text-[11.5px] leading-snug text-slate-500">
            {t('计划格式：', 'Plan format: ')}
            <code className="text-slate-400">{t("[{ click: '组件名', times: 2, delayMs: 0 }, …]", "[{ click: 'component name', times: 2, delayMs: 0 }, …]")}</code>
            {t('，组件名为 DOM 组件或 Canvas 区域的名称；数据为 ', ', where the name is a DOM component or Canvas region. Nothing is clicked when the data is ')}
            <code className="text-slate-400">{'{'} act: false {'}'}</code>
            {t('（skip 的结果）或计划为空时不点击。整份计划先校验再点击。', ' (the result of skip) or the plan is empty. The whole plan is validated before any click.')}
          </p>
          <Field label={t('两次点击间隔（毫秒）', 'Interval between clicks (ms)')}>
            <NumberInput min={0} value={step.intervalMs} onValue={(v) => onChange({ ...step, intervalMs: Math.max(0, Math.round(v)) })} />
          </Field>
        </>
      )}
      {step.type === 'waitData' && (
        <>
          <Field label={t('等待这条数据在本步骤开始后更新', 'Wait for this data to update after the step starts')} hint={t('可再加比较：只有满足的更新才算，例如 status 等于 open', 'Optionally add a comparison so only matching updates count, e.g. status equals open')}>
            <DataMatchFields value={step} onChange={(v) => onChange(v)} />
          </Field>
          <Check checked={step.consume} onChange={(consume) => onChange({ ...step, consume })} label={t('取用后删除（同一份数据只处理一次）', 'Delete after use (handle each value only once)')} />
        </>
      )}
      {step.type === 'clearData' && (
        <Field label={t('数据名', 'Data name')} hint={t('留空清空全部运行数据', 'Leave blank to clear all runtime data')}>
          <Input className="font-mono" value={step.key} placeholder={t('（全部）', '(All)')} onChange={(e) => onChange({ ...step, key: e.target.value.trim() })} />
        </Field>
      )}
      {step.type === 'pressKey' && (
        <Field label={t('按键', 'Key')} hint={t('如 Enter、Escape、Control+A', 'e.g. Enter, Escape, Control+A')}>
          <Input value={step.key} onChange={(e) => onChange({ ...step, key: e.target.value })} />
        </Field>
      )}

      <div className="space-y-2 rounded-md border border-line/70 bg-black/15 p-2">
        <Check checked={!!step.runIf} onChange={(v) => set('runIf', v ? newCondition('data') : undefined)} label={t('执行条件：不成立时跳过本步骤', 'Run condition: skip this step when it does not hold')} />
        {step.runIf && <ConditionEditor value={step.runIf} onChange={(runIf) => set('runIf', runIf)} />}
        <Check checked={step.observed} onChange={(v) => set('observed', v)} label={t('受观察模式控制（观察模式下只记日志、不执行）', 'Controlled by observe mode (only logged, not performed, in observe mode)')} />
        <Field label={t('每个键只执行一次（可空）', 'Run once per key (optional)')} hint={t('如 {{data.round.id}}：同一局已执行过就跳过，失效恢复、重跑后也不会重复操作', 'e.g. {{data.round.id}}: skipped if already run for that round, so recovery or reruns never repeat the action')}>
          <Input aria-label={t('每个键只执行一次', 'Run once per key')} className="font-mono text-[12px]" value={step.onceKey} placeholder="{{data.round.id}}" onChange={(e) => set('onceKey', e.target.value)} />
        </Field>
      </div>

      <div className="grid grid-cols-2 gap-2">
        {step.type !== 'sleep' && (
          <Field label={t('超时（毫秒，0 = 不限时）', 'Timeout (ms, 0 = none)')}>
            <NumberInput min={0} value={step.timeoutMs} onValue={(v) => set('timeoutMs', Math.max(0, Math.round(v)))} />
          </Field>
        )}
        <Field label={t('自动关弹窗', 'Auto-close popups')}>
          <Select value={step.autoClosePopup} onChange={(e) => set('autoClosePopup', e.target.value as Step['autoClosePopup'])}>
            <option value="inherit">{t('跟随全局', 'Use global setting')}</option>
            <option value="on">{t('开启', 'On')}</option>
            <option value="off">{t('关闭（测弹窗时用）', 'Off (for testing popups)')}</option>
          </Select>
        </Field>
      </div>
      <Field label={t('失败策略', 'On failure')}>
        <div className="flex items-center gap-1.5">
          <Select
            className="flex-1"
            value={step.onFailure.policy}
            onChange={(e) => set('onFailure', { ...step.onFailure, policy: e.target.value as Step['onFailure']['policy'] })}
          >
            <option value="abort">{t('中止流程', 'Abort flow')}</option>
            <option value="skip">{t('跳过继续', 'Skip and continue')}</option>
            <option value="retry">{t('重试', 'Retry')}</option>
            <option value="pause">{t('暂停，等人工处理', 'Pause for a human')}</option>
          </Select>
          {step.onFailure.policy === 'retry' && (
            <>
              <NumberInput className="w-14" min={1} value={step.onFailure.retries} onValue={(v) => set('onFailure', { ...step.onFailure, retries: Math.max(1, Math.round(v)) })} />
              <span className="text-[12px] whitespace-nowrap text-slate-500">{t('次，间隔', 'times, every')}</span>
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
    <Field label={t('子流程', 'Sub-flow')} hint={t('子流程按自己的循环设置跑完后，本步骤完成；子流程运行期间，外层流程的失效规则照样检测。调用最多嵌套 3 层', "The step finishes once the sub-flow completes per its own loop settings; the outer flow's recovery rules keep being checked meanwhile. Calls nest at most 3 levels deep")}>
      <div className="flex gap-1.5">
      <Select aria-label={t('子流程', 'Sub-flow')} value={step.flowId} onChange={(e) => onChange({ ...step, flowId: e.target.value })}>
        <option value="">{t('（请选择流程）', '(Select a flow)')}</option>
        {step.flowId && !flows.some((f) => f.id === step.flowId) && <option value={step.flowId}>{t('（流程不存在）', '(Flow not found)')}</option>}
        {flows.map((f) => {
          const pack = packLabel(f.id);
          return (
            <option key={f.id} value={f.id}>
              {f.name || t('未命名流程', 'Untitled flow')}
              {pack ? t(`（包「${pack}」）`, ` (pack "${pack}")`) : ''}
            </option>
          );
        })}
      </Select>
      {target && (
        <Button
          className="px-2"
          disabled={!idle}
          title={!idle ? t('流程运行中不能切换', 'Cannot switch while a flow is running') : pack ? t(`进入编辑包「${packLabel(target.id)}」并打开这个流程`, `Edit pack "${packLabel(target.id)}" and open this flow`) : t('切到这个流程', 'Switch to this flow')}
          onClick={open}
        >
          {t('编辑', 'Edit')}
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
      <Field label={t('计算脚本', 'Compute script')} hint={t('在隔离的后台进程中运行，可读运行数据和数据集、用 lib() 引用库；在顶部“脚本”中编写', 'Runs in an isolated background process; can read runtime data and datasets and use lib() to load libraries. Write it under "Scripts" at the top')}>
        <div className="flex gap-1.5">
          <Select aria-label={t('计算脚本', 'Compute script')} value={script ? step.scriptId : ''} onChange={(e) => onChange({ ...step, scriptId: e.target.value })}>
            <option value="">{t('（请选择计算脚本）', '(Select a compute script)')}</option>
            {scripts.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name || t('未命名脚本', 'Untitled script')}
              </option>
            ))}
          </Select>
          {script ? (
            <Button className="px-2" onClick={() => openScripts(script.id)}>
              {t('编辑', 'Edit')}
            </Button>
          ) : (
            <Button
              className="px-2"
              onClick={() => {
                const id = uid();
                update((d) => void d.scripts.push(newScript(d, { id, name: t(`计算 ${d.scripts.length + 1}`, `Compute ${d.scripts.length + 1}`), timing: 'compute' })));
                onChange({ ...step, scriptId: id });
                openScripts(id);
              }}
            >
              {t('新建', 'New')}
            </Button>
          )}
        </div>
      </Field>
      <Field label={t('返回值存为运行数据（可空）', 'Save return value as runtime data (optional)')} hint={t('交给“执行点击计划”或条件使用，如 decision', 'For use by "Run click plan" or conditions, e.g. decision')}>
        <Input aria-label={t('计算结果数据名', 'Compute result data name')} className="font-mono" value={step.saveAs} onChange={(e) => onChange({ ...step, saveAs: e.target.value.replace(/[\s.{}]/g, '') })} />
      </Field>
    </>
  );
}

function ScriptStepFields({ step, onChange }: { step: Extract<Step, { type: 'injectScript' }>; onChange(s: Step): void }) {
  const { view: config, update, openScripts } = useStore();
  const script = config.scripts.find((s) => s.id === step.scriptId);
  return (
    <Field
      label={t('脚本', 'Script')}
      hint={
        script
          ? script.timing === 'beforeLoad'
            ? t('页面加载前注入：之后打开的页面都会先执行它；拦截 WebSocket 请放在“打开网页”之前', 'Inject before page load: every page opened afterwards runs it first. To intercept WebSockets, put it before "Open URL"')
            : t('立即在当前页执行一次，return 的值写入日志', 'Runs once on the current page right away; the return value goes to the log')
          : t('在顶部“脚本”中编写', 'Write it under "Scripts" at the top')
      }
    >
      <div className="flex gap-1.5">
        <Select value={step.scriptId} onChange={(e) => onChange({ ...step, scriptId: e.target.value })}>
          <option value="">{t('（请选择脚本）', '(Select a script)')}</option>
          {config.scripts
            .filter((s) => s.timing === 'beforeLoad' || s.timing === 'now')
            .map((s) => (
              <option key={s.id} value={s.id}>
                {s.name || t('未命名脚本', 'Untitled script')}
                {s.timing === 'beforeLoad' ? t('（加载前）', ' (before load)') : t('（立即）', ' (run now)')}
              </option>
            ))}
        </Select>
        {script ? (
          <Button className="px-2" onClick={() => openScripts(script.id)}>
            {t('编辑', 'Edit')}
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
            {t('新建', 'New')}
          </Button>
        )}
      </div>
      {script?.timing === 'now' && (
        <Input
          className="mt-1.5 font-mono"
          aria-label={t('返回值存为运行数据', 'Save return value as runtime data')}
          placeholder={t('返回值存为运行数据（数据名，可空）', 'Save return value as runtime data (data name, optional)')}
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
          <option value="once">{t('执行一次', 'Run once')}</option>
          <option value="times">{t('指定次数', 'Fixed count')}</option>
          <option value="forever">{t('无限循环', 'Loop forever')}</option>
        </Select>
        {r.mode === 'times' && (
          <>
            <NumberInput className="w-16" min={1} value={r.times} onValue={(v) => set({ times: Math.max(1, Math.round(v)) })} />
            <span className="text-[12px] text-slate-500">{t('次', 'times')}</span>
          </>
        )}
        {r.mode !== 'once' && (
          <>
            <span className="ml-auto text-[12px] whitespace-nowrap text-slate-500">{t('间隔', 'Interval')}</span>
            <NumberInput className="w-20" min={0} value={r.intervalMs} onValue={(v) => set({ intervalMs: Math.max(0, Math.round(v)) })} />
            <span className="text-[12px] text-slate-500">ms</span>
          </>
        )}
      </div>
      {r.mode !== 'once' && (
        <>
          <Field label={t('循环起点', 'Loop start')} hint={t('第一轮执行全部步骤，之后各轮从这一步开始（登录、进入页面等只执行一次）', 'The first round runs every step; later rounds start from this step (so login, opening pages, etc. run only once)')}>
            <Select aria-label={t('循环起点', 'Loop start')} value={flow.steps.some((s) => s.id === r.fromStepId) ? r.fromStepId : ''} onChange={(e) => set({ fromStepId: e.target.value })}>
              <option value="">{t('每轮从第 1 步开始', 'Start every round from step 1')}</option>
              {flow.steps.map((s, i) => (
                <option key={s.id} value={s.id}>
                  {t(`从步骤 ${i + 1} 开始`, `From step ${i + 1}`)} · {s.name || stepTypeLabel()[s.type]}
                </option>
              ))}
            </Select>
          </Field>
          <Check checked={!!r.stopWhen} onChange={(v) => set({ stopWhen: v ? newCondition('domVisible') : undefined })} label={t('满足条件时停止循环（每轮开始前检查）', 'Stop looping when a condition holds (checked before each round)')} />
          {r.stopWhen && <ConditionEditor value={r.stopWhen} onChange={(stopWhen) => set({ stopWhen })} />}
        </>
      )}
    </div>
  );
}

const minutes = (ms: number) => Math.round((ms / 60_000) * 10) / 10;

function UnattendedEditor({ flow, onChange }: { flow: Flow; onChange(f: Flow): void }) {
  const { view } = useStore();
  const u = flow.unattended;
  const [open, setOpen] = useState(false);
  const set = (patch: Partial<Flow['unattended']>) => onChange({ ...flow, unattended: { ...u, ...patch } });
  const setRule = (i: number, patch: Partial<Flow['unattended']['rules'][number]>) => set({ rules: u.rules.map((r, k) => (k === i ? { ...r, ...patch } : r)) });
  const loopStart = flow.steps.findIndex((s) => s.id === flow.repeat.fromStepId);
  const activeRules = u.rules.filter((r) => r.enabled).length;
  const stepOptions = flow.steps.map((s, i) => (
    <option key={s.id} value={s.id}>
      {t(`步骤 ${i + 1}`, `Step ${i + 1}`)} · {s.name || stepTypeLabel()[s.type]}
    </option>
  ));
  return (
    <div className="mt-2 rounded-md border border-line bg-panel-2">
      <div className="flex items-center gap-1.5 px-2.5 py-1.5">
        <ShieldCheck size={14} className={cx('shrink-0', u.enabled ? 'text-green-400' : 'text-slate-500')} />
        <button type="button" className="min-w-0 flex-1 truncate text-left text-[12.5px] text-slate-200" onClick={() => setOpen(!open)}>
          {t('无人值守', 'Unattended')}
          {u.enabled && t(`（${activeRules} 条失效规则）`, ` (${activeRules} recovery rule${activeRules === 1 ? '' : 's'})`)}
        </button>
        <Toggle checked={u.enabled} label={t('无人值守', 'Unattended')} onChange={(enabled) => set({ enabled })} />
        <IconButton title={open ? t('收起', 'Collapse') : t('展开', 'Expand')} onClick={() => setOpen(!open)}>
          <Pencil size={14} />
        </IconButton>
      </div>
      {open && (
        <div className="space-y-2.5 border-t border-line px-2.5 py-2.5">
          <p className="text-[11.5px] leading-snug text-slate-500">
            {t(
              `失效规则在执行到${loopStart > 0 ? `循环起点（步骤 ${loopStart + 1}）及之后` : '任意'}步骤时于后台检测，条件成立即中断当前步骤，等待后从指定步骤重新执行。`,
              `Recovery rules are checked in the background while ${loopStart > 0 ? `the loop start (step ${loopStart + 1}) or a later step` : 'any step'} runs. When a condition holds, the current step is interrupted and, after a wait, the run restarts from the chosen step.`,
            )}
            {loopStart <= 0 && t(' 建议先设置循环起点，避免登录过程中误判。', ' Set a loop start first to avoid false triggers during login.')}
            {t(
              '“等人工处理”的规则（如登录时的滑块验证码）在任意步骤都检测：暂停并通知，处理完（条件不再成立）后自动从被中断的步骤继续。',
              ' "Wait for a human" rules (e.g. a slider CAPTCHA at login) are checked at every step: the run pauses and notifies you, then resumes from the interrupted step once it is handled (the condition no longer holds).',
            )}
          </p>
          {u.rules.map((rule, i) => (
            <div key={rule.id} className="space-y-1.5 rounded-md border border-line/70 bg-black/15 p-2">
              <div className="flex items-center gap-1.5">
                <Input aria-label={t('规则名称', 'Rule name')} value={rule.name} placeholder={t('规则名称（如 会话过期 / 游戏断线）', 'Rule name (e.g. Session expired / Game disconnected)')} onChange={(e) => setRule(i, { name: e.target.value })} />
                <Toggle checked={rule.enabled} label={t('启用失效规则', 'Enable recovery rule')} onChange={(enabled) => setRule(i, { enabled })} />
                <IconButton title={t('删除规则', 'Delete rule')} onClick={() => set({ rules: u.rules.filter((_, k) => k !== i) })}>
                  <Trash2 size={14} />
                </IconButton>
              </div>
              <Field label={t('条件成立视为失效', 'Treat as failed when')}>
                <ConditionEditor value={rule.condition} onChange={(condition) => setRule(i, { condition })} />
              </Field>
              <div className="grid grid-cols-2 gap-2">
                <Field label={t('恢复动作', 'Recovery action')}>
                  <Select aria-label={t('恢复动作', 'Recovery action')} value={rule.action} onChange={(e) => setRule(i, { action: e.target.value as typeof rule.action })}>
                    <option value="restart">{t('重新执行', 'Restart')}</option>
                    <option value="nextAccount">{t('换下一个账号', 'Switch to next account')}</option>
                    <option value="human">{t('等人工处理', 'Wait for a human')}</option>
                    <option value="escalate">{t('交给上层（子流程用）', 'Escalate to caller (for sub-flows)')}</option>
                  </Select>
                </Field>
                {rule.action === 'human' && (
                  <Field label={t('最长等待（分钟，0 一直等）', 'Max wait (minutes, 0 = forever)')}>
                    <NumberInput aria-label={t('最长等待', 'Max wait')} min={0} step={1} value={minutes(rule.humanWaitMs)} onValue={(v) => setRule(i, { humanWaitMs: Math.max(0, Math.round(v * 60_000)) })} />
                  </Field>
                )}
                {rule.action === 'human' && (
                  <Field label={t('点「继续」时运行', 'Run on "Resume"')}>
                    <Select aria-label={t('点「继续」时运行', 'Run on "Resume"')} value={rule.resumeScriptId} onChange={(e) => setRule(i, { resumeScriptId: e.target.value })}>
                      <option value="">{t('不运行', 'Nothing')}</option>
                      {view.scripts.filter((s) => s.timing === 'compute').map((s) => (
                        <option key={s.id} value={s.id}>{s.name}</option>
                      ))}
                    </Select>
                  </Field>
                )}
                {rule.action === 'human' && (
                  <Field label={t('显示的原因（运行数据）', 'Reason shown (runtime data)')}>
                    <Input aria-label={t('显示的原因', 'Reason shown')} value={rule.reasonData} placeholder={t('键.路径', 'key.path')} onChange={(e) => setRule(i, { reasonData: e.target.value })} />
                  </Field>
                )}
                {rule.action === 'human' && rule.humanWaitMs > 0 && (
                  <Field label={t('超时后', 'On timeout')}>
                    <Select aria-label={t('超时后', 'On timeout')} value={rule.onHumanTimeout} onChange={(e) => setRule(i, { onHumanTimeout: e.target.value as typeof rule.onHumanTimeout })}>
                      <option value="abort">{t('中止运行', 'Abort run')}</option>
                      <option value="restart">{t('重新执行', 'Restart')}</option>
                      <option value="nextAccount">{t('换下一个账号', 'Switch to next account')}</option>
                    </Select>
                  </Field>
                )}
                {rule.action === 'escalate' && <p className="self-end text-[11px] text-slate-500">{t('本流程就此结束，调用它的步骤按失败处理；作为最外层运行时中止。', 'This flow ends here and the calling step fails; when run as the outermost flow, the run aborts.')}</p>}
                {(rule.action === 'restart' || rule.action === 'nextAccount' || (rule.action === 'human' && rule.humanWaitMs > 0 && rule.onHumanTimeout !== 'abort')) && (
                  <Field label={t('从此步骤开始', 'Restart from step')}>
                    <Select aria-label={t('恢复起点', 'Recovery start')} value={flow.steps.some((s) => s.id === rule.restartFromStepId) ? rule.restartFromStepId : ''} onChange={(e) => setRule(i, { restartFromStepId: e.target.value })}>
                      <option value="">{t('步骤 1（从头执行）', 'Step 1 (from the beginning)')}</option>
                      {stepOptions}
                    </Select>
                  </Field>
                )}
              </div>
              {(rule.action === 'nextAccount' || (rule.action === 'human' && rule.humanWaitMs > 0 && rule.onHumanTimeout === 'nextAccount')) && !u.autoSwitchAccount && (
                <p className="text-[11.5px] text-amber-300">{t(
                    `未开启下方“允许自动换号”，${rule.action === 'human' ? '超时' : '命中'}时按重新执行处理。`,
                    `"Allow automatic account switching" below is off, so ${rule.action === 'human' ? 'a timeout' : 'a match'} is handled as Restart.`,
                  )}</p>
              )}
            </div>
          ))}
          <Button className="w-full" onClick={() => set({ rules: [...u.rules, newRecoveryRule()] })}>
            <Plus size={14} />
            {t('添加失效规则', 'Add recovery rule')}
          </Button>
          <div className="grid grid-cols-2 gap-2">
            <Field label={t('检测间隔（秒）', 'Check interval (s)')}>
              <NumberInput min={0.2} step={0.5} value={u.checkIntervalMs / 1000} onValue={(v) => set({ checkIntervalMs: Math.max(200, Math.round(v * 1000)) })} />
            </Field>
            <Field label={t('连续恢复上限（次）', 'Max consecutive recoveries')}>
              <NumberInput min={1} value={u.maxAttempts} onValue={(v) => set({ maxAttempts: Math.max(1, Math.round(v)) })} />
            </Field>
          </div>
          <Check
            checked={u.autoSwitchAccount}
            onChange={(autoSwitchAccount) => set({ autoSwitchAccount })}
            label={t('允许自动换号：“换下一个账号”的规则命中时，当前账号标记为用尽，换到下一个启用的账号（在左栏“账号”中配置）', 'Allow automatic account switching: when a "Switch to next account" rule matches, mark the current account as used up and switch to the next enabled one (set up under "Accounts" in the left panel)')}
          />
          <Field label={t('恢复前等待（秒）', 'Wait before recovery (s)')} hint={t('第 n 次连续恢复等待 该值 × 3^(n-1)，最长 30 分钟；超过上限中止并通知，避免频繁重登被风控', 'The nth consecutive recovery waits this value × 3^(n-1), up to 30 minutes; past the limit the run aborts and notifies you, so frequent re-logins do not trip risk controls')}>
            <NumberInput min={0} value={u.retryDelayMs / 1000} onValue={(v) => set({ retryDelayMs: Math.max(0, Math.round(v * 1000)) })} />
          </Field>
          <div className="grid grid-cols-2 gap-2">
            <Field label={t('空闲告警（分钟，0 关闭）', 'Idle alert (minutes, 0 = off)')} hint={t('一轮超过该时长未结束则告警一次', 'Alerts once when a round runs longer than this')}>
              <NumberInput min={0} step={0.5} value={minutes(u.idleAlertMs)} onValue={(v) => set({ idleAlertMs: Math.max(0, Math.round(v * 60_000)) })} />
            </Field>
            <Field label={t('告警附带运行数据', 'Runtime data to include in alert')} hint={t('如最近一条消息', 'e.g. the latest message')}>
              <Input className="font-mono" value={u.idleAlertDataKey} placeholder={t('数据名（可空）', 'Data name (optional)')} onChange={(e) => set({ idleAlertDataKey: e.target.value.replace(/[\s.{}]/g, '') })} />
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
              title={idle ? t('选中后，「运行流程」跑的就是它', 'Run starts the selected flow') : t('流程运行中，不能切换', "Can't switch while a flow is running")}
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

// ───────────────────────── 日志 ─────────────────────────

const locale = () => (lang() === 'en' ? 'en-US' : 'zh-CN');
const time = (ms: number) => new Date(ms).toLocaleTimeString(locale(), { hour12: false });

function remaining(expiresAt: number | null, now: number): string {
  if (expiresAt === null) return t('不失效', 'No expiry');
  const s = Math.max(0, Math.ceil((expiresAt - now) / 1000));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const m2 = Math.floor(s / 60);
  return s >= 3600 ? t(`${h} 时 ${m} 分`, `${h}h ${m}m`) : s >= 60 ? t(`${m2} 分 ${s % 60} 秒`, `${m2}m ${s % 60}s`) : t(`${s} 秒`, `${s}s`);
}

function DataList() {
  const { runtimeData, browser, run } = useStore();
  const [now, setNow] = useState(Date.now());
  const ticking = runtimeData.some((d) => d.expiresAt !== null);
  useEffect(() => {
    if (!ticking) return;
    const timer = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(timer);
  }, [ticking]);
  if (!browser.open) return <p className="px-4 text-[12px] text-slate-600">{t('运行数据随浏览器存在，打开浏览器后脚本可用 auto.set 写入。', 'Runtime data lives with the browser; once it is open, scripts can write it with auto.set.')}</p>;
  if (!runtimeData.length) return <p className="px-4 text-[12px] text-slate-600">{t("暂无数据。在脚本中用 auto.set('round', 值, { ttl: 毫秒 }) 写入。", "No data yet. Write it from a script with auto.set('round', value, { ttl: ms }).")}</p>;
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
            <IconButton title={t('删除', 'Delete')} className="size-6 opacity-0 group-hover:opacity-100" onClick={() => void run(() => api().deleteRuntimeData(d.key))}>
              <Trash2 size={12} />
            </IconButton>
          </div>
          <div className="mt-0.5 line-clamp-6 font-mono text-[11.5px] break-all text-slate-300 select-text" title={d.preview}>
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
    return <p className="px-4 text-[12px] text-slate-600">{t("暂无数据集。在脚本中用 auto.dataset('bets').add({ ... }) 写入，按方案保存到磁盘，重启后仍在。", "No datasets yet. Write one from a script with auto.dataset('bets').add({ ... }); it is saved to disk per scheme and survives restarts.")}</p>;
  return (
    <div className="space-y-1 px-3 pb-3">
      {datasets.map((d) => (
        <button
          key={`${d.name}:${d.shadowedBy ?? d.pack?.id ?? ''}`}
          type="button"
          disabled={!!d.shadowedBy}
          title={
            d.shadowedBy
              ? t(`方案里的这份数据集已由包「${d.shadowedBy}」接管，读写都去包里；文件仍保留在方案目录`, `Pack "${d.shadowedBy}" has taken over this scheme dataset, so reads and writes go to the pack; the file stays in the scheme folder`)
              : d.pack
                ? t('所有引用这个包的方案共用这份数据', 'Every scheme that uses this pack shares this data')
                : undefined
          }
          onClick={() => setDatasetDialog(d.name)}
          className="flex w-full items-center gap-2 rounded-md border border-line/60 bg-black/15 px-2.5 py-1.5 text-left text-[12px] hover:border-blue-500/50 disabled:opacity-50 disabled:hover:border-line/60"
        >
          <span className="truncate font-mono font-medium text-slate-100">{d.name}</span>
          {d.pack && <PackBadge label={d.pack.name} />}
          {d.shadowedBy && <Badge tone="amber">{t('已由包接管', 'Taken over by pack')}</Badge>}
          <span className="text-slate-400">{t(`${d.rows} 条`, `${d.rows} record${d.rows === 1 ? '' : 's'}`)}</span>
          <span className="ml-auto text-slate-500">{new Date(d.updatedAt).toLocaleString(locale(), { hour12: false })}</span>
        </button>
      ))}
    </div>
  );
}

function LogSection() {
  const { logs, clearLogs, runtimeData, datasets, run } = useStore();
  const [tab, setTab] = useState<'logs' | 'data' | 'datasets'>('logs');
  const box = useRef<HTMLDivElement>(null);
  // 停在最新：往上翻时关掉，翻回底部或点「回到最新」再打开
  const [follow, setFollow] = useState(true);
  // 必须在绘制前滚好：晚一步的话，上一次滚动的 scroll 事件会看到新日志已经加上、还没滚到底，误当成用户往上翻
  useLayoutEffect(() => {
    const el = box.current;
    if (!el || !follow) return;
    const toEnd = () => {
      el.scrollTop = el.scrollHeight;
    };
    toEnd();
    const resize = new ResizeObserver(toEnd); // 面板变宽变窄，日志重新折行
    resize.observe(el);
    return () => resize.disconnect();
  }, [logs, tab, follow]);
  return (
    <section className="flex h-[34%] min-h-[120px] shrink-0 flex-col">
      <div className="flex items-center justify-between px-4 pt-3 pb-2">
        <div className="flex gap-3" role="tablist">
          {(
            [
              ['logs', t('执行日志', 'Run log')],
              ['data', t(`运行数据${runtimeData.length ? `（${runtimeData.length}）` : ''}`, `Runtime data${runtimeData.length ? ` (${runtimeData.length})` : ''}`)],
              ['datasets', t(`数据集${datasets.length ? `（${datasets.length}）` : ''}`, `Datasets${datasets.length ? ` (${datasets.length})` : ''}`)],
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
            <Button className="h-6 px-2 text-[12px]" tone="ghost" title={t('打开日志目录（按天保存，保留 14 天）', 'Open the log folder (one file per day, kept for 14 days)')} onClick={() => void run(() => api().openLogDir())}>
              {t('日志文件', 'Log files')}
            </Button>
          )}
          {tab !== 'datasets' && (
            <Button
              className="h-6 px-2 text-[12px]"
              tone="ghost"
              onClick={() => {
                if (tab !== 'logs') return void run(() => api().clearRuntimeData());
                clearLogs();
                setFollow(true);
              }}
            >
              {t('清空', 'Clear')}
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
        <div className="relative min-h-0 flex-1">
          <div
            ref={box}
            role="log"
            onScroll={(e) => {
              const el = e.currentTarget;
              setFollow(el.scrollHeight - el.scrollTop - el.clientHeight < 24);
            }}
            // 停在最新时不要浏览器的滚动锚定：旧日志到上限被删掉时它会往回滚；往上翻着看时留着，内容不跳
            style={{ overflowAnchor: follow ? 'none' : 'auto' }}
            className="h-full overflow-y-auto px-4 pb-3 font-mono text-[12px] leading-[1.7] select-text"
          >
            {logs.length === 0 && <p className="text-slate-600">{t('暂无日志', 'No logs yet')}</p>}
            {logs.map((l) => (
              <LogRow key={l.id} log={l} />
            ))}
          </div>
          {!follow && (
            <Button className="absolute right-4 bottom-2 h-6 px-2 text-[12px] shadow-lg" onClick={() => setFollow(true)}>
              {t('回到最新 ↓', 'Jump to latest ↓')}
            </Button>
          )}
        </div>
      )}
    </section>
  );
}

/** 单条日志；memo 后新日志到来时旧条目不重渲染 */
const LogRow = memo(function LogRow({ log: l }: { log: UiLog }) {
  return (
    <div className={cx('break-all whitespace-pre-wrap', { debug: 'text-slate-500', info: 'text-slate-300', warn: 'text-amber-300', error: 'text-red-400' }[l.level])}>
      <span className="text-slate-500">[{time(l.time)}]</span> {l.message}
      {l.file && (
        <button type="button" className="ml-1.5 text-blue-400 hover:underline" onClick={() => void api().showFile(l.file!).catch(() => undefined)}>
          {t('查看', 'View')}
        </button>
      )}
    </div>
  );
});

export function RightPanel({ style }: { style?: CSSProperties }) {
  // 引用的包声明了操作面板时，流程编排旁多一个“面板”标签页，默认显示它：平时看面板，出了问题才看流程。编辑包时要改的是流程，默认显示流程
  const { composition, editingPack } = useStore();
  const hasPanel = composition.packs.some((u) => u.pack.panel);
  const [tab, setTab] = useState<'flow' | 'panel' | null>(null);
  const current = hasPanel ? (tab ?? (editingPack ? 'flow' : 'panel')) : 'flow';
  return (
    <aside style={style} className="flex max-w-[800px] min-w-[380px] grow-[1000] basis-[380px] flex-col border-l border-line bg-panel">
      {hasPanel && (
        <div className="flex gap-3 border-b border-line px-4 pt-2.5 pb-2" role="tablist">
          {(
            [
              ['panel', t('面板', 'Panel')],
              ['flow', t('流程', 'Flow')],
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

