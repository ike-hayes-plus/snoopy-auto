/** 配置页「DOM 组件」 */
import { MousePointerClick, Pencil, Pipette, Plus, Trash2 } from 'lucide-react';
import { t } from '../../../shared/i18n';
import { newDom } from '../../lib/factory';
import { useStore } from '../../store';
import { BindingEditor, FramePathEditor } from '../editors';
import { PackBadge, ReadOnly } from '../packs-ui';
import { Button, Card, Field, IconButton, Input, Section, StatusBadge } from '../ui';
import { bindingSummary, Count, useExpanded, useFold } from './fold';

export function DomSection() {
  const { view, update, statuses, startPick, pick, runner, packLabel, runtimeId } = useStore();
  const [expanded, toggle] = useExpanded(view.domComponents.map((c) => c.id));
  const busy = runner.status !== 'idle';
  const fold = useFold('domOpen', view.domComponents.map((c) => c.id), t('DOM 组件', 'DOM components'));
  return (
    <Section
      fold={fold}
      title={
        <>
          {t('DOM 组件（绑定网址）', 'DOM components (bound to URL)')}
          <Count n={view.domComponents.length} />
        </>
      }
    >
      <div className="mb-2.5 grid grid-cols-2 gap-2">
        <Button disabled={busy} tone={pick?.kind === 'newDom' ? 'primary' : 'default'} onClick={() => void startPick({ kind: 'newDom' })}>
          <Pipette size={14} />
          {t('取色器采集', 'Pick with picker')}
        </Button>
        <Button
          onClick={() =>
            update((d) => {
              d.domComponents.push(newDom(d));
            })
          }
        >
          <Plus size={14} />
          {t('新增 DOM', 'New DOM')}
        </Button>
      </div>
      <div className="space-y-2">
        {view.domComponents.map((c, i) => {
          const pack = packLabel(c.id);
          return (
          <Card
            key={c.id}
            expanded={expanded === c.id}
            onToggle={() => toggle(c.id)}
            accent={expanded === c.id}
            header={
              <>
                <MousePointerClick size={15} className="shrink-0 text-slate-500" />
                <button type="button" className="min-w-0 flex-1 text-left" onClick={() => toggle(c.id)}>
                  <div className="truncate text-[13px] text-slate-100">{c.name || t('未命名', 'Untitled')}</div>
                  <div className="truncate text-[11px] text-slate-500">
                    {bindingSummary(c.binding.pattern)}
                    {c.framePath.length > 0 && ` · iframe ×${c.framePath.length}`}
                  </div>
                </button>
                {pack && <PackBadge label={pack} />}
                <StatusBadge status={statuses[runtimeId(c.id)]} />
                <IconButton title={pack ? t('查看', 'View') : t('编辑', 'Edit')} onClick={() => toggle(c.id)}>
                  <Pencil size={14} />
                </IconButton>
                {!pack && (
                  <IconButton title={t('删除', 'Delete')} onClick={() => update((d) => void d.domComponents.splice(i, 1))}>
                    <Trash2 size={14} />
                  </IconButton>
                )}
              </>
            }
          >
            <ReadOnly on={!!pack}>
            <Field label={t('名称', 'Name')}>
              <Input value={c.name} onChange={(e) => update((d) => void (d.domComponents[i]!.name = e.target.value))} />
            </Field>
            <Field label={t('选择器', 'Selector')} hint={t('CSS 选择器；也支持 Playwright 选择器语法', 'CSS selector; Playwright selector syntax also works')}>
              <div className="flex gap-1.5">
                <Input
                  className="font-mono text-[12px]"
                  value={c.selector}
                  placeholder="#submit"
                  onChange={(e) => update((d) => void (d.domComponents[i]!.selector = e.target.value))}
                />
                <Button className="px-2" disabled={busy} onClick={() => void startPick({ kind: 'dom', id: c.id })}>
                  <Pipette size={13} />
                  {t('重新取色', 'Re-pick')}
                </Button>
              </div>
            </Field>
            <FramePathEditor value={c.framePath} onChange={(v) => update((d) => void (d.domComponents[i]!.framePath = v))} />
            <BindingEditor value={c.binding} onChange={(v) => update((d) => void (d.domComponents[i]!.binding = v))} />
            </ReadOnly>
          </Card>
          );
        })}
      </div>
    </Section>
  );
}
