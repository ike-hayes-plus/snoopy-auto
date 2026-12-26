/** 流程的循环与无人值守设置 */
import { Pencil, Plus, Repeat, ShieldCheck, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { stepTypeLabel } from '../../../shared/describe';
import { t } from '../../../shared/i18n';
import type { Flow } from '../../../shared/types';
import { newCondition, newRecoveryRule } from '../../lib/factory';
import { useStore } from '../../store';
import { ConditionEditor } from '../editors';
import { Button, Check, cx, Field, IconButton, Input, NumberInput, Select, Toggle } from '../ui';

export function RepeatEditor({ flow, onChange }: { flow: Flow; onChange(f: Flow): void }) {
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

export function UnattendedEditor({ flow, onChange }: { flow: Flow; onChange(f: Flow): void }) {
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
            label={t('允许自动换号：“换下一个账号”的规则命中时，当前账号标记为用尽，换到下一个启用的账号（在配置页“账号”中配置）', 'Allow automatic account switching: when a "Switch to next account" rule matches, mark the current account as used up and switch to the next enabled one (set up under "Accounts" on the Setup page)')}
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
