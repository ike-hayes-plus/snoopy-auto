/** 流程步骤的编辑表单 */
import { stepTypeLabel } from '../../../shared/describe';
import { t } from '../../../shared/i18n';
import { packOf } from '../../../shared/packs';
import type { Step } from '../../../shared/types';
import { api } from '../../lib/api';
import { newCondition, newScript, uid } from '../../lib/factory';
import { useStore } from '../../store';
import { ConditionEditor, DataMatchFields, DomSelect, OcrModeSelect, RegionSelect, TargetSelect } from '../editors';
import { Button, Check, Field, Input, NumberInput, Select, TextArea } from '../ui';

export function StepEditor({ step, onChange }: { step: Step; onChange(s: Step): void }) {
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
