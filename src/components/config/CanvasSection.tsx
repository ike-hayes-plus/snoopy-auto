/** 配置页「Canvas 组件」：画布上的区域和它的图像模板 */
import { Crosshair, Image as ImageIcon, Pencil, Plus, SquareDashedMousePointer, Trash2 } from 'lucide-react';
import { useEffect } from 'react';
import { t } from '../../../shared/i18n';
import type { CanvasRegion } from '../../../shared/types';
import { api } from '../../lib/api';
import { newRegion } from '../../lib/factory';
import { useStore } from '../../store';
import { BindingEditor, FramePathEditor } from '../editors';
import { PackBadge, ReadOnly } from '../packs-ui';
import { Button, Card, Field, IconButton, Input, NumberInput, Section, Select, StatusBadge, Toggle } from '../ui';
import { bindingSummary, Count, useExpanded, useFold } from './fold';

const pct = (v: number) => Math.round(v * 1000) / 10;

/** 区域的图像模板：截取当前画面、搜索范围、相似度门槛 */
function RegionTemplate({ region, onChange }: { region: CanvasRegion; onChange(template: CanvasRegion['template']): void }) {
  const { browser, run, flush, log, runner } = useStore();
  const tpl = region.template;
  const capture = () =>
    run(async () => {
      await flush();
      const shot = await api().captureRegionTemplate(region.id);
      onChange({ search: 'near', threshold: 0.85, ...tpl, ...shot });
      log('info', t(`已截取「${region.name || '未命名区域'}」的图像模板`, `Captured the image template of "${region.name || 'Untitled region'}"`));
    });
  return (
    <Field
      label={t('图像模板', 'Image template')}
      hint={
        tpl
          ? t('点击此区域时先在画面里找这张图，点在找到的位置', 'When clicking this region, first find this image on screen and click where it is found')
          : t(
              '截取区域当前画面：之后点击按图像定位，也可用“Canvas 区域图像”条件等它出现',
              'Capture what the region shows now: clicks then locate it by image, and the "Canvas region image" condition can wait for it to appear',
            )
      }
    >
      {tpl && (
        <div className="mb-1.5 flex items-start gap-2">
          <img alt={t('模板', 'Template')} src={`data:image/png;base64,${tpl.png}`} className="max-h-20 max-w-32 rounded border border-line bg-black/30 object-contain" />
          <div className="min-w-0 flex-1 space-y-1.5">
            <Select aria-label={t('搜索范围', 'Search area')} value={tpl.search} onChange={(e) => onChange({ ...tpl, search: e.target.value as typeof tpl.search })}>
              <option value="near">{t('在区域附近找', 'Near the region')}</option>
              <option value="canvas">{t('在整个画布找', 'Whole canvas')}</option>
            </Select>
            <label className="flex items-center gap-1.5 text-[12px] text-slate-400">
              <span className="shrink-0">{t('相似度 ≥', 'Similarity ≥')}</span>
              <NumberInput aria-label={t('相似度门槛', 'Similarity threshold')} className="w-16" min={50} max={100} value={Math.round(tpl.threshold * 100)} onValue={(p) => onChange({ ...tpl, threshold: Math.min(100, Math.max(50, p)) / 100 })} />
              <span>%</span>
            </label>
          </div>
        </div>
      )}
      <div className="flex gap-1.5">
        <Button className="flex-1 px-2" disabled={!browser.open || runner.status !== 'idle'} title={browser.open ? t('对区域截图作为模板', 'Screenshot the region as the template') : t('请先打开浏览器', 'Open the browser first')} onClick={() => void capture()}>
          <ImageIcon size={13} />
          {tpl ? t('重新截取', 'Recapture') : t('截取模板', 'Capture template')}
        </Button>
        {tpl && (
          <Button className="px-2" onClick={() => onChange(undefined)}>
            <Trash2 size={13} />
            {t('去掉模板', 'Remove template')}
          </Button>
        )}
      </div>
    </Field>
  );
}

export function CanvasSection() {
  const { view, update, statuses, startPick, pick, runner, setEditingRegion, browser, packLabel, runtimeId, page } = useStore();
  const [expanded, toggle] = useExpanded(view.canvasRegions.map((r) => r.id));
  const fold = useFold('canvasOpen', view.canvasRegions.map((r) => r.id), t('Canvas 组件', 'Canvas components'));
  const busy = runner.status !== 'idle';

  // 展开的区域即为页面上可拖动/缩放的区域；整块折叠起来、切到运行页就不在编辑了
  const editing = fold.open && page === 'config' ? expanded : null;
  useEffect(() => {
    setEditingRegion(editing && !packLabel(editing) ? runtimeId(editing) : null);
  }, [editing, setEditingRegion, browser.open, packLabel, runtimeId]);

  const hosts = [...new Set(view.canvasRegions.map((r) => r.canvasSelector))];
  return (
    <Section
      fold={fold}
      title={
        <>
          {t('Canvas 组件', 'Canvas components')}
          {hosts.length === 1 && <span className="font-normal text-slate-400">{t(`（绑定 ${hosts[0]}）`, ` (bound to ${hosts[0]})`)}</span>}
          <Count n={view.canvasRegions.length} />
        </>
      }
    >
      <div className="mb-2.5 grid grid-cols-2 gap-2">
        <Button disabled={busy} tone={pick?.kind === 'newRegion' ? 'primary' : 'default'} onClick={() => void startPick({ kind: 'newRegion' })}>
          <SquareDashedMousePointer size={14} />
          {t('画框采集', 'Draw to pick')}
        </Button>
        <Button onClick={() => update((d) => void d.canvasRegions.push(newRegion(d)))}>
          <Plus size={14} />
          {t('新增区域', 'New region')}
        </Button>
      </div>
      <div className="space-y-2">
        {view.canvasRegions.map((r, i) => {
          const set = (mut: (x: typeof r) => void) => update((d) => mut(d.canvasRegions[i]!));
          const pack = packLabel(r.id);
          return (
            <Card
              key={r.id}
              expanded={expanded === r.id}
              onToggle={() => toggle(r.id)}
              accent={expanded === r.id}
              header={
                <>
                  <span className="size-2.5 shrink-0 rounded-full" style={{ background: r.color }} />
                  <button type="button" className="min-w-0 flex-1 text-left" onClick={() => toggle(r.id)}>
                    <div className="truncate text-[13px] text-slate-100">{r.name || t('未命名区域', 'Untitled region')}</div>
                    <div className="truncate text-[11px] text-slate-500">
                      {pct(r.rect.w)}% × {pct(r.rect.h)}% {t('相对坐标', 'relative')} · {bindingSummary(r.binding.pattern)}
                    </div>
                  </button>
                  {pack ? <PackBadge label={pack} /> : <Toggle checked={r.showMarker} label={t('显示标记框', 'Show markers')} onChange={(v) => set((x) => void (x.showMarker = v))} />}
                  <StatusBadge status={statuses[runtimeId(r.id)]} />
                  <IconButton title={pack ? t('查看', 'View') : t('编辑', 'Edit')} onClick={() => toggle(r.id)}>
                    <Pencil size={14} />
                  </IconButton>
                  {!pack && (
                    <IconButton title={t('删除', 'Delete')} onClick={() => update((d) => void d.canvasRegions.splice(i, 1))}>
                      <Trash2 size={14} />
                    </IconButton>
                  )}
                </>
              }
            >
              <ReadOnly on={!!pack}>
              {!pack && <p className="rounded bg-blue-500/10 px-2 py-1 text-[11px] text-blue-300">{t('展开时可在页面上拖动标记框、拖拽八个手柄调整大小。', 'While expanded, drag the marker on the page to move it, or drag its eight handles to resize.')}</p>}
              <div className="flex gap-2">
                <Field label={t('名称', 'Name')}>
                  <Input value={r.name} onChange={(e) => set((x) => void (x.name = e.target.value))} />
                </Field>
                <Field label={t('颜色', 'Color')}>
                  <input
                    type="color"
                    value={r.color}
                    onChange={(e) => set((x) => void (x.color = e.target.value))}
                    className="h-8 w-10 cursor-pointer rounded-md border border-line bg-field p-0.5"
                  />
                </Field>
              </div>
              <Field label={t('宿主 canvas 选择器', 'Host canvas selector')}>
                <div className="flex gap-1.5">
                  <Input className="font-mono text-[12px]" value={r.canvasSelector} onChange={(e) => set((x) => void (x.canvasSelector = e.target.value))} />
                  <Button className="px-2" disabled={busy} onClick={() => void startPick({ kind: 'canvasHost', regionId: r.id })}>
                    <Crosshair size={13} />
                    {t('点选', 'Pick')}
                  </Button>
                </div>
              </Field>
              <FramePathEditor value={r.framePath} onChange={(v) => set((x) => void (x.framePath = v))} />
              <BindingEditor value={r.binding} onChange={(v) => set((x) => void (x.binding = v))} />
              <Field
                label={t('区域（相对 canvas 的百分比）', 'Region (percent of canvas)')}
                hint={
                  r.captureSize &&
                  t(
                    `采集时 canvas 显示尺寸 ${Math.round(r.captureSize.width)}×${Math.round(r.captureSize.height)}`,
                    `Canvas display size when picked: ${Math.round(r.captureSize.width)}×${Math.round(r.captureSize.height)}`,
                  )
                }
              >
                <div className="grid grid-cols-4 gap-1.5">
                  {(['x', 'y', 'w', 'h'] as const).map((k) => (
                    <label key={k} className="flex items-center gap-1 text-[11px] text-slate-500">
                      {k.toUpperCase()}
                      <NumberInput
                        step={0.1}
                        min={0}
                        max={100}
                        value={pct(r.rect[k])}
                        onValue={(v) =>
                          set((x) => {
                            const next = { ...x.rect, [k]: Math.min(Math.max(v / 100, k === 'w' || k === 'h' ? 0.001 : 0), 1) };
                            // 保持在画布内
                            next.w = Math.min(next.w, 1 - next.x);
                            next.h = Math.min(next.h, 1 - next.y);
                            x.rect = next;
                          })
                        }
                      />
                    </label>
                  ))}
                </div>
              </Field>
              <Field label={t('点击点（相对区域的百分比，默认中心）', 'Click point (percent of region, center by default)')}>
                <div className="grid grid-cols-2 gap-1.5">
                  {(['x', 'y'] as const).map((k) => (
                    <label key={k} className="flex items-center gap-1 text-[11px] text-slate-500">
                      {k.toUpperCase()}
                      <NumberInput
                        step={1}
                        min={0}
                        max={100}
                        value={pct(r.clickPoint[k])}
                        onValue={(v) => set((x) => void (x.clickPoint = { ...x.clickPoint, [k]: Math.min(Math.max(v / 100, 0), 1) }))}
                      />
                    </label>
                  ))}
                </div>
              </Field>
              <RegionTemplate
                region={r}
                onChange={(template) =>
                  set((x) => {
                    if (template) x.template = template;
                    else delete x.template;
                  })
                }
              />
              </ReadOnly>
            </Card>
          );
        })}
      </div>
    </Section>
  );
}
