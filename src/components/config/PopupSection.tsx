/** 配置页「弹窗关闭」：原生对话框和页面弹窗的规则 */
import { Pencil, Plus, ShieldX, Trash2 } from 'lucide-react';
import { t } from '../../../shared/i18n';
import type { CloseAction } from '../../../shared/types';
import { newPopupRule } from '../../lib/factory';
import { useStore } from '../../store';
import { ConditionEditor, TargetSelect } from '../editors';
import { PackBadge, ReadOnly } from '../packs-ui';
import { Badge, Button, Card, cx, Field, IconButton, Input, Section, Select, Toggle } from '../ui';
import { Count, useExpanded, useFold } from './fold';

export function PopupSection() {
  const { config, view, update, packLabel, editingPack } = useStore();
  const [expanded, toggle, setExpanded] = useExpanded(view.popup.rules.map((r) => r.id));
  const fold = useFold('popupOpen', view.popup.rules.map((r) => r.id), t('弹窗关闭', 'Popup closing'));
  return (
    <Section
      fold={fold}
      title={
        <>
          {t('弹窗关闭', 'Popup closing')}
          <Count n={view.popup.rules.length} />
        </>
      }
      actions={
        <>
          {!config.popup.autoClose && <Badge tone="amber">{t('总开关已关', 'Master switch off')}</Badge>}
          <Button
            className="h-7 px-2"
            onClick={() =>
              update((d) => {
                const rule = newPopupRule(d);
                d.popup.rules.push(rule);
                setExpanded(rule.id);
              })
            }
          >
            <Plus size={14} />
            {t('添加规则', 'Add rule')}
          </Button>
        </>
      }
    >
      {!editingPack && (
      <div className="mb-2 space-y-1.5 rounded-md border border-line/70 bg-black/15 p-2">
        <div className="flex items-center gap-2">
          <span className="shrink-0 text-[12.5px] text-slate-300">{t('原生对话框', 'Native dialogs')}</span>
          <Select
            className="flex-1"
            aria-label={t('原生对话框处理方式', 'Native dialog handling')}
            value={config.dialogs.policy}
            onChange={(e) => update((d) => void (d.dialogs.policy = e.target.value as typeof d.dialogs.policy))}
          >
            <option value="accept">{t('自动点确定', 'Accept automatically')}</option>
            <option value="dismiss">{t('自动点取消', 'Dismiss automatically')}</option>
            <option value="fail">{t('取消并视为步骤失败', 'Dismiss and fail the step')}</option>
          </Select>
        </div>
        {config.dialogs.policy === 'accept' && (
          <Input
            value={config.dialogs.promptText}
            placeholder={t('输入框（prompt）填入的内容，可留空', 'Text to enter in prompt dialogs (optional)')}
            onChange={(e) => update((d) => void (d.dialogs.promptText = e.target.value))}
          />
        )}
        <p className="text-[11.5px] leading-snug text-slate-500">{t(
            'alert / confirm / prompt 会阻塞页面，总是立即处理并写入日志；“视为失败”时按步骤的失败策略重试或中止。',
            'alert / confirm / prompt block the page, so they are always handled right away and logged; with "fail the step", the step\'s failure policy decides whether to retry or abort.',
          )}
        </p>
      </div>
      )}
      {view.popup.rules.length === 0 && <p className="text-[12px] text-slate-500">
          {t(
            '识别到规则中的弹窗即自动关闭（受顶部“遮挡自动关弹窗”开关与步骤设置控制）。',
            'Popups matching a rule are closed automatically (subject to the "Auto-close blocking popups" switch at the top and step settings).',
          )}
        </p>}
      <div className="space-y-2">
        {view.popup.rules.map((rule, i) => {
          const set = (mut: (x: typeof rule) => void) => update((d) => mut(d.popup.rules[i]!));
          const pack = packLabel(rule.id);
          const close = rule.close;
          return (
            <Card
              key={rule.id}
              expanded={expanded === rule.id}
              onToggle={() => toggle(rule.id)}
              accent={expanded === rule.id}
              header={
                <>
                  <ShieldX size={15} className={cx('shrink-0', rule.enabled ? 'text-blue-400' : 'text-slate-600')} />
                  <button type="button" className="min-w-0 flex-1 truncate text-left text-[13px] text-slate-100" onClick={() => toggle(rule.id)}>
                    {rule.name || t('未命名规则', 'Untitled rule')}
                  </button>
                  {pack && <PackBadge label={pack} />}
                  <Toggle color="blue" checked={rule.enabled} disabled={!!pack} label={t('启用规则', 'Enable rule')} onChange={(v) => set((x) => void (x.enabled = v))} />
                  <IconButton title={pack ? t('查看', 'View') : t('编辑', 'Edit')} onClick={() => toggle(rule.id)}>
                    <Pencil size={14} />
                  </IconButton>
                  {!pack && (
                    <IconButton title={t('删除', 'Delete')} onClick={() => update((d) => void d.popup.rules.splice(i, 1))}>
                      <Trash2 size={14} />
                    </IconButton>
                  )}
                </>
              }
            >
              <ReadOnly on={!!pack}>
              <Field label={t('名称', 'Name')}>
                <Input value={rule.name} onChange={(e) => set((x) => void (x.name = e.target.value))} />
              </Field>
              <Field label={t('识别条件（满足即视为弹窗出现）', 'Detection condition (popup is present when met)')}>
                <ConditionEditor value={rule.detect} onChange={(v) => set((x) => void (x.detect = v))} />
              </Field>
              <Field label={t('关闭动作', 'Close action')}>
                <div className="space-y-1.5">
                  <Select
                    value={close.kind}
                    onChange={(e) =>
                      set(
                        (x) =>
                          void (x.close = (e.target.value === 'key' ? { kind: 'key', key: 'Escape' } : { kind: 'click', target: { kind: 'dom', componentId: '' } }) as CloseAction),
                      )
                    }
                  >
                    <option value="click">{t('点击', 'Click')}</option>
                    <option value="key">{t('按键', 'Key press')}</option>
                  </Select>
                  {close.kind === 'click' ? (
                    <TargetSelect value={close.target} onChange={(target) => set((x) => void (x.close = { kind: 'click', target }))} />
                  ) : (
                    <Input value={close.key} placeholder="Escape" onChange={(e) => set((x) => void (x.close = { kind: 'key', key: e.target.value }))} />
                  )}
                </div>
              </Field>
              </ReadOnly>
            </Card>
          );
        })}
      </div>
    </Section>
  );
}
