/**
 * 左侧栏：环境与变量、账号、DOM 组件、Canvas 组件、弹窗关闭、会话保持与通知。
 */
import { Eye, EyeOff, UserRound, Pencil, Pipette, Plus, Crosshair, SquareDashedMousePointer, Trash2, MousePointerClick, ShieldX, Image as ImageIcon } from 'lucide-react';
import { useEffect, useState } from 'react';
import { KEEP_ALIVE_DATA_KEY, type CanvasRegion, type CloseAction, type Variable } from '../../shared/types';
import { api } from '../lib/api';
import { newAccount, newDom, newPopupRule, newRegion, newVariable } from '../lib/factory';
import { useStore } from '../store';
import { BindingEditor, ConditionEditor, FramePathEditor, TargetSelect } from './editors';
import { resolveAccount, variableNameIssue } from '../../shared/variables';
import { Badge, Button, Card, Check, cx, Field, IconButton, Input, NumberInput, Section, Select, StatusBadge, Toggle } from './ui';
import { PackBadge, ReadOnly, setPackVariable, VariableValue } from './packs-ui';

/** 展开状态：新采集/新建的条目自动展开 */
function useExpanded(ids: string[]) {
  const { focusId } = useStore();
  const [expanded, setExpanded] = useState<string | null>(null);
  useEffect(() => {
    if (focusId && ids.includes(focusId)) setExpanded(focusId);
    // 只在 focusId 变化时响应
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focusId]);
  const toggle = (id: string) => setExpanded((cur) => (cur === id ? null : id));
  return [expanded, toggle, setExpanded] as const;
}

const bindingSummary = (pattern: string) => (pattern ? `绑定到：${pattern}` : '未绑定（任意页面）');

// ───────────────────────── 环境与变量 ─────────────────────────

const KINDS: { value: Variable['kind']; label: string }[] = [
  { value: 'text', label: '文本' },
  { value: 'url', label: '网址' },
  { value: 'secret', label: '密码' },
  { value: 'number', label: '数值' },
  { value: 'select', label: '下拉' },
  { value: 'library', label: '选库' },
];

/** 数值的范围、下拉的选项、选库的名称前缀 */
function KindOptions({ v, set }: { v: Variable; set(mut: (x: Variable) => void): void }) {
  if (v.kind === 'number') {
    return (
      <div className="flex items-center gap-1.5 pl-[82px] text-[11px] text-slate-500">
        最小
        <NumberInput className="h-6 w-20" value={v.min ?? Number.NaN} onValue={(n) => set((x) => void (x.min = n))} />
        最大
        <NumberInput className="h-6 w-20" value={v.max ?? Number.NaN} onValue={(n) => set((x) => void (x.max = n))} />
      </div>
    );
  }
  if (v.kind === 'select') {
    return (
      <div className="pl-[82px]">
        <Input
          className="h-6 text-[12px]"
          aria-label="下拉选项"
          placeholder="选项，用逗号分隔：快速, 完整"
          value={(v.options ?? []).join(', ')}
          onChange={(e) => set((x) => void (x.options = e.target.value.split(/[,，]/).map((o) => o.trim()).filter(Boolean)))}
        />
      </div>
    );
  }
  if (v.kind === 'library') {
    return (
      <div className="pl-[82px]">
        <Input className="h-6 text-[12px]" aria-label="库名前缀" placeholder="库名前缀，如 策略·" value={v.prefix ?? ''} onChange={(e) => set((x) => void (x.prefix = e.target.value))} />
      </div>
    );
  }
  return null;
}

function VariablesSection() {
  const { config, view, composition, update } = useStore();
  const [shown, setShown] = useState<Record<string, boolean>>({});
  // 包声明的变量按包分组显示；方案里与它同名的变量只存值，不在上面单列
  const groups = composition.packs
    .map((u) => ({ label: u.pack.name || u.pack.id, vars: view.variables.filter((v) => v.id.startsWith(`${u.pack.id}:`)) }))
    .filter((g) => g.vars.length);
  const declared = new Set(groups.flatMap((g) => g.vars.map((v) => v.name.trim())));
  const reveal = (id: string) =>
    (
      <IconButton title={shown[id] ? '隐藏' : '显示'} onClick={() => setShown((s) => ({ ...s, [id]: !s[id] }))}>
        {shown[id] ? <EyeOff size={14} /> : <Eye size={14} />}
      </IconButton>
    );
  return (
    <Section
      title="环境与变量配置"
      actions={
        <Button className="h-7 px-2" onClick={() => update((d) => void d.variables.push(newVariable(d)))}>
          <Plus size={14} />
          添加变量
        </Button>
      }
    >
      <div className="space-y-1.5">
        {config.variables.length === 0 && !groups.length && <p className="text-[12px] text-slate-500">在网址、绑定网址、输入内容中用 {'{{变量名}}'} 引用。</p>}
        {config.variables.map((v, i) => {
          if (declared.has(v.name.trim())) return null;
          const issue = variableNameIssue(config.variables, i);
          const set = (mut: (x: Variable) => void) => update((d) => mut(d.variables[i]!));
          return (
            <div key={v.id} className="space-y-1">
              <div className="flex items-center gap-1.5">
                <Input
                  className={cx(
                    'w-[76px] shrink-0 px-1 text-slate-400 focus:bg-field',
                    issue ? 'border-red-500/70 bg-field' : 'border-transparent bg-transparent hover:border-line',
                  )}
                  value={v.name}
                  placeholder="变量名"
                  aria-label="变量名"
                  aria-invalid={!!issue}
                  title={issue ?? '变量名，引用方式 {{变量名}}'}
                  onChange={(e) => set((x) => void (x.name = e.target.value))}
                />
                <VariableValue variable={v} view={view} value={v.value} masked={v.kind === 'secret' && !shown[v.id]} onChange={(value) => set((x) => void (x.value = value))} />
                <Select className="w-[58px] shrink-0 px-1 text-[12px]" value={v.kind} title="变量类型" onChange={(e) => set((x) => void (x.kind = e.target.value as Variable['kind']))}>
                  {KINDS.map((k) => (
                    <option key={k.value} value={k.value}>
                      {k.label}
                    </option>
                  ))}
                </Select>
                {v.kind === 'secret' ? reveal(v.id) : null}
                <IconButton title="删除变量" onClick={() => update((d) => void d.variables.splice(i, 1))}>
                  <Trash2 size={14} />
                </IconButton>
              </div>
              <KindOptions v={v} set={set} />
              {issue && <p className="mt-0.5 px-1 text-[11px] text-red-400">{issue}</p>}
            </div>
          );
        })}
        {groups.map((g) => (
          <div key={g.label} className="space-y-1.5 rounded-md border border-line/70 bg-black/15 p-2">
            <div className="flex items-center gap-1.5 text-[12px] text-slate-400">
              <PackBadge label={g.label} />
              声明的变量（值存在方案里）
            </div>
            {g.vars.map((v) => (
              <div key={v.id} className="flex items-center gap-1.5" title={v.description || undefined}>
                <span className="w-[76px] shrink-0 truncate px-1 text-[12.5px] text-slate-400" title={v.description || v.name}>
                  {v.name}
                </span>
                <VariableValue
                  variable={v}
                  view={view}
                  label={`包变量 ${v.name}`}
                  value={v.value}
                  masked={v.kind === 'secret' && !shown[v.id]}
                  onChange={(value) => update((d) => setPackVariable(d, v, value))}
                />
                {v.kind === 'secret' ? reveal(v.id) : null}
              </div>
            ))}
          </div>
        ))}
      </div>
    </Section>
  );
}

// ───────────────────────── 账号 ─────────────────────────

function AccountsSection() {
  const { config, view, update, browser } = useStore();
  const [expanded, toggle, setExpanded] = useExpanded(config.accounts.map((a) => a.id));
  const [shown, setShown] = useState<Record<string, boolean>>({});
  const current = browser.open ? browser.accountId : resolveAccount(config.accounts, config.activeAccountId)?.id;
  return (
    <Section
      title="账号"
      actions={
        <Button
          className="h-7 px-2"
          onClick={() =>
            update((d) => {
              const a = newAccount(d);
              d.accounts.push(a);
              setExpanded(a.id);
            })
          }
        >
          <Plus size={14} />
          添加账号
        </Button>
      }
    >
      {config.accounts.length === 0 && (
        <p className="text-[12px] leading-snug text-slate-500">
          同一方案要换着用多个账号时添加。每个账号可覆盖上面变量的值（如账号、密码），内置浏览器的登录状态按账号分开保存；顶部可切换，流程中也可按失效规则自动换号。
        </p>
      )}
      <div className="space-y-2">
        {config.accounts.map((a, i) => {
          const set = (mut: (x: typeof a) => void) => update((d) => mut(d.accounts[i]!));
          return (
            <Card
              key={a.id}
              expanded={expanded === a.id}
              accent={expanded === a.id}
              header={
                <>
                  <UserRound size={15} className={cx('shrink-0', a.enabled ? 'text-blue-400' : 'text-slate-600')} />
                  <button type="button" className="min-w-0 flex-1 truncate text-left text-[13px] text-slate-100" onClick={() => toggle(a.id)}>
                    {a.name || '未命名账号'}
                  </button>
                  {a.id === current && <Badge tone="blue">当前</Badge>}
                  <Toggle color="blue" checked={a.enabled} label="启用账号" onChange={(v) => set((x) => void (x.enabled = v))} />
                  <IconButton title="编辑" onClick={() => toggle(a.id)}>
                    <Pencil size={14} />
                  </IconButton>
                  <IconButton title="删除账号" onClick={() => confirm(`删除账号「${a.name}」？`) && update((d) => void d.accounts.splice(i, 1))}>
                    <Trash2 size={14} />
                  </IconButton>
                </>
              }
            >
              <Field label="名称">
                <Input aria-label="账号名称" value={a.name} onChange={(e) => set((x) => void (x.name = e.target.value))} />
              </Field>
              <Field label="变量取值（留空沿用上面的默认值）">
                <div className="space-y-1.5">
                  {view.variables.length === 0 && <p className="text-[12px] text-slate-500">先在“环境与变量配置”中添加变量（如 账号、密码）。</p>}
                  {view.variables.map((v) => {
                    const key = `${a.id}:${v.id}`;
                    const masked = v.kind === 'secret' && !shown[key];
                    return (
                      <div key={v.id} className="flex items-center gap-1.5">
                        <span className="w-[76px] shrink-0 truncate px-1 text-[12.5px] text-slate-400" title={v.name}>
                          {v.name || '（未命名）'}
                        </span>
                        <Input
                          aria-label={`账号变量 ${v.name}`}
                          type={masked ? 'password' : 'text'}
                          value={a.values[v.id] ?? ''}
                          placeholder={masked ? '沿用默认' : v.value || '沿用默认'}
                          onChange={(e) =>
                            set((x) => {
                              if (e.target.value) x.values[v.id] = e.target.value;
                              else delete x.values[v.id];
                            })
                          }
                        />
                        {v.kind === 'secret' && (
                          <IconButton title={shown[key] ? '隐藏' : '显示'} onClick={() => setShown((s) => ({ ...s, [key]: !s[key] }))}>
                            {shown[key] ? <EyeOff size={14} /> : <Eye size={14} />}
                          </IconButton>
                        )}
                      </div>
                    );
                  })}
                </div>
              </Field>
            </Card>
          );
        })}
      </div>
    </Section>
  );
}

// ───────────────────────── DOM 组件 ─────────────────────────

function DomSection() {
  const { view, update, statuses, startPick, pick, runner, packLabel, runtimeId } = useStore();
  const [expanded, toggle] = useExpanded(view.domComponents.map((c) => c.id));
  const busy = runner.status !== 'idle';
  return (
    <Section title="DOM 组件（绑定网址）">
      <div className="mb-2.5 grid grid-cols-2 gap-2">
        <Button disabled={busy} tone={pick?.kind === 'newDom' ? 'primary' : 'default'} onClick={() => void startPick({ kind: 'newDom' })}>
          <Pipette size={14} />
          取色器采集
        </Button>
        <Button
          onClick={() =>
            update((d) => {
              d.domComponents.push(newDom(d));
            })
          }
        >
          <Plus size={14} />
          新增 DOM
        </Button>
      </div>
      <div className="space-y-2">
        {view.domComponents.map((c, i) => {
          const pack = packLabel(c.id);
          return (
          <Card
            key={c.id}
            expanded={expanded === c.id}
            accent={expanded === c.id}
            header={
              <>
                <MousePointerClick size={15} className="shrink-0 text-slate-500" />
                <button type="button" className="min-w-0 flex-1 text-left" onClick={() => toggle(c.id)}>
                  <div className="truncate text-[13px] text-slate-100">{c.name || '未命名'}</div>
                  <div className="truncate text-[11px] text-slate-500">
                    {bindingSummary(c.binding.pattern)}
                    {c.framePath.length > 0 && ` · iframe ×${c.framePath.length}`}
                  </div>
                </button>
                {pack && <PackBadge label={pack} />}
                <StatusBadge status={statuses[runtimeId(c.id)]} />
                <IconButton title={pack ? '查看' : '编辑'} onClick={() => toggle(c.id)}>
                  <Pencil size={14} />
                </IconButton>
                {!pack && (
                  <IconButton title="删除" onClick={() => update((d) => void d.domComponents.splice(i, 1))}>
                    <Trash2 size={14} />
                  </IconButton>
                )}
              </>
            }
          >
            <ReadOnly on={!!pack}>
            <Field label="名称">
              <Input value={c.name} onChange={(e) => update((d) => void (d.domComponents[i]!.name = e.target.value))} />
            </Field>
            <Field label="选择器" hint="CSS 选择器；也支持 Playwright 选择器语法">
              <div className="flex gap-1.5">
                <Input
                  className="font-mono text-[12px]"
                  value={c.selector}
                  placeholder="#submit"
                  onChange={(e) => update((d) => void (d.domComponents[i]!.selector = e.target.value))}
                />
                <Button className="px-2" disabled={busy} onClick={() => void startPick({ kind: 'dom', id: c.id })}>
                  <Pipette size={13} />
                  重新取色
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

// ───────────────────────── Canvas 组件 ─────────────────────────

const pct = (v: number) => Math.round(v * 1000) / 10;

/** 区域的图像模板：截取当前画面、搜索范围、相似度门槛 */
function RegionTemplate({ region, onChange }: { region: CanvasRegion; onChange(t: CanvasRegion['template']): void }) {
  const { browser, run, flush, log, runner } = useStore();
  const t = region.template;
  const capture = () =>
    run(async () => {
      await flush();
      const shot = await api().captureRegionTemplate(region.id);
      onChange({ search: 'near', threshold: 0.85, ...t, ...shot });
      log('info', `已截取「${region.name || '未命名区域'}」的图像模板`);
    });
  return (
    <Field label="图像模板" hint={t ? '点击此区域时先在画面里找这张图，点在找到的位置' : '截取区域当前画面：之后点击按图像定位，也可用“Canvas 区域图像”条件等它出现'}>
      {t && (
        <div className="mb-1.5 flex items-start gap-2">
          <img alt="模板" src={`data:image/png;base64,${t.png}`} className="max-h-20 max-w-32 rounded border border-line bg-black/30 object-contain" />
          <div className="min-w-0 flex-1 space-y-1.5">
            <Select aria-label="搜索范围" value={t.search} onChange={(e) => onChange({ ...t, search: e.target.value as typeof t.search })}>
              <option value="near">在区域附近找</option>
              <option value="canvas">在整个画布找</option>
            </Select>
            <label className="flex items-center gap-1.5 text-[12px] text-slate-400">
              <span className="shrink-0">相似度 ≥</span>
              <NumberInput aria-label="相似度门槛" className="w-16" min={50} max={100} value={Math.round(t.threshold * 100)} onValue={(p) => onChange({ ...t, threshold: Math.min(100, Math.max(50, p)) / 100 })} />
              <span>%</span>
            </label>
          </div>
        </div>
      )}
      <div className="flex gap-1.5">
        <Button className="flex-1 px-2" disabled={!browser.open || runner.status !== 'idle'} title={browser.open ? '对区域截图作为模板' : '请先打开浏览器'} onClick={() => void capture()}>
          <ImageIcon size={13} />
          {t ? '重新截取' : '截取模板'}
        </Button>
        {t && (
          <Button className="px-2" onClick={() => onChange(undefined)}>
            <Trash2 size={13} />
            去掉模板
          </Button>
        )}
      </div>
    </Field>
  );
}

function CanvasSection() {
  const { view, update, statuses, startPick, pick, runner, setEditingRegion, browser, packLabel, runtimeId } = useStore();
  const [expanded, toggle] = useExpanded(view.canvasRegions.map((r) => r.id));
  const busy = runner.status !== 'idle';

  // 展开的区域即为页面上可拖动/缩放的区域
  useEffect(() => {
    setEditingRegion(expanded && !packLabel(expanded) ? runtimeId(expanded) : null);
  }, [expanded, setEditingRegion, browser.open, packLabel, runtimeId]);

  const hosts = [...new Set(view.canvasRegions.map((r) => r.canvasSelector))];
  return (
    <Section title={<>Canvas 组件{hosts.length === 1 && <span className="font-normal text-slate-400">（绑定 {hosts[0]}）</span>}</>}>
      <div className="mb-2.5 grid grid-cols-2 gap-2">
        <Button disabled={busy} tone={pick?.kind === 'newRegion' ? 'primary' : 'default'} onClick={() => void startPick({ kind: 'newRegion' })}>
          <SquareDashedMousePointer size={14} />
          画框采集
        </Button>
        <Button onClick={() => update((d) => void d.canvasRegions.push(newRegion(d)))}>
          <Plus size={14} />
          新增区域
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
              accent={expanded === r.id}
              header={
                <>
                  <span className="size-2.5 shrink-0 rounded-full" style={{ background: r.color }} />
                  <button type="button" className="min-w-0 flex-1 text-left" onClick={() => toggle(r.id)}>
                    <div className="truncate text-[13px] text-slate-100">{r.name || '未命名区域'}</div>
                    <div className="truncate text-[11px] text-slate-500">
                      {pct(r.rect.w)}% × {pct(r.rect.h)}% 相对坐标 · {bindingSummary(r.binding.pattern)}
                    </div>
                  </button>
                  {pack ? <PackBadge label={pack} /> : <Toggle checked={r.showMarker} label="显示标记框" onChange={(v) => set((x) => void (x.showMarker = v))} />}
                  <StatusBadge status={statuses[runtimeId(r.id)]} />
                  <IconButton title={pack ? '查看' : '编辑'} onClick={() => toggle(r.id)}>
                    <Pencil size={14} />
                  </IconButton>
                  {!pack && (
                    <IconButton title="删除" onClick={() => update((d) => void d.canvasRegions.splice(i, 1))}>
                      <Trash2 size={14} />
                    </IconButton>
                  )}
                </>
              }
            >
              <ReadOnly on={!!pack}>
              {!pack && <p className="rounded bg-blue-500/10 px-2 py-1 text-[11px] text-blue-300">展开时可在页面上拖动标记框、拖拽八个手柄调整大小。</p>}
              <div className="flex gap-2">
                <Field label="名称">
                  <Input value={r.name} onChange={(e) => set((x) => void (x.name = e.target.value))} />
                </Field>
                <Field label="颜色">
                  <input
                    type="color"
                    value={r.color}
                    onChange={(e) => set((x) => void (x.color = e.target.value))}
                    className="h-8 w-10 cursor-pointer rounded-md border border-line bg-field p-0.5"
                  />
                </Field>
              </div>
              <Field label="宿主 canvas 选择器">
                <div className="flex gap-1.5">
                  <Input className="font-mono text-[12px]" value={r.canvasSelector} onChange={(e) => set((x) => void (x.canvasSelector = e.target.value))} />
                  <Button className="px-2" disabled={busy} onClick={() => void startPick({ kind: 'canvasHost', regionId: r.id })}>
                    <Crosshair size={13} />
                    点选
                  </Button>
                </div>
              </Field>
              <FramePathEditor value={r.framePath} onChange={(v) => set((x) => void (x.framePath = v))} />
              <BindingEditor value={r.binding} onChange={(v) => set((x) => void (x.binding = v))} />
              <Field label="区域（相对 canvas 的百分比）" hint={r.captureSize && `采集时 canvas 显示尺寸 ${Math.round(r.captureSize.width)}×${Math.round(r.captureSize.height)}`}>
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
              <Field label="点击点（相对区域的百分比，默认中心）">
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
                onChange={(t) =>
                  set((x) => {
                    if (t) x.template = t;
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

// ───────────────────────── 弹窗关闭 ─────────────────────────

function PopupSection() {
  const { config, view, update, packLabel, editingPack } = useStore();
  const [expanded, toggle, setExpanded] = useExpanded(view.popup.rules.map((r) => r.id));
  return (
    <Section
      title="弹窗关闭"
      actions={
        <>
          {!config.popup.autoClose && <Badge tone="amber">总开关已关</Badge>}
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
            添加规则
          </Button>
        </>
      }
    >
      {!editingPack && (
      <div className="mb-2 space-y-1.5 rounded-md border border-line/70 bg-black/15 p-2">
        <div className="flex items-center gap-2">
          <span className="shrink-0 text-[12.5px] text-slate-300">原生对话框</span>
          <Select
            className="flex-1"
            aria-label="原生对话框处理方式"
            value={config.dialogs.policy}
            onChange={(e) => update((d) => void (d.dialogs.policy = e.target.value as typeof d.dialogs.policy))}
          >
            <option value="accept">自动点确定</option>
            <option value="dismiss">自动点取消</option>
            <option value="fail">取消并视为步骤失败</option>
          </Select>
        </div>
        {config.dialogs.policy === 'accept' && (
          <Input
            value={config.dialogs.promptText}
            placeholder="输入框（prompt）填入的内容，可留空"
            onChange={(e) => update((d) => void (d.dialogs.promptText = e.target.value))}
          />
        )}
        <p className="text-[11.5px] leading-snug text-slate-500">alert / confirm / prompt 会阻塞页面，总是立即处理并写入日志；“视为失败”时按步骤的失败策略重试或中止。</p>
      </div>
      )}
      {view.popup.rules.length === 0 && <p className="text-[12px] text-slate-500">识别到规则中的弹窗即自动关闭（受顶部“遮挡自动关弹窗”开关与步骤设置控制）。</p>}
      <div className="space-y-2">
        {view.popup.rules.map((rule, i) => {
          const set = (mut: (x: typeof rule) => void) => update((d) => mut(d.popup.rules[i]!));
          const pack = packLabel(rule.id);
          const close = rule.close;
          return (
            <Card
              key={rule.id}
              expanded={expanded === rule.id}
              accent={expanded === rule.id}
              header={
                <>
                  <ShieldX size={15} className={cx('shrink-0', rule.enabled ? 'text-blue-400' : 'text-slate-600')} />
                  <button type="button" className="min-w-0 flex-1 truncate text-left text-[13px] text-slate-100" onClick={() => toggle(rule.id)}>
                    {rule.name || '未命名规则'}
                  </button>
                  {pack && <PackBadge label={pack} />}
                  <Toggle color="blue" checked={rule.enabled} disabled={!!pack} label="启用规则" onChange={(v) => set((x) => void (x.enabled = v))} />
                  <IconButton title={pack ? '查看' : '编辑'} onClick={() => toggle(rule.id)}>
                    <Pencil size={14} />
                  </IconButton>
                  {!pack && (
                    <IconButton title="删除" onClick={() => update((d) => void d.popup.rules.splice(i, 1))}>
                      <Trash2 size={14} />
                    </IconButton>
                  )}
                </>
              }
            >
              <ReadOnly on={!!pack}>
              <Field label="名称">
                <Input value={rule.name} onChange={(e) => set((x) => void (x.name = e.target.value))} />
              </Field>
              <Field label="识别条件（满足即视为弹窗出现）">
                <ConditionEditor value={rule.detect} onChange={(v) => set((x) => void (x.detect = v))} />
              </Field>
              <Field label="关闭动作">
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
                    <option value="click">点击</option>
                    <option value="key">按键</option>
                  </Select>
                  {close.kind === 'click' ? (
                    <TargetSelect value={close.target} onChange={(t) => set((x) => void (x.close = { kind: 'click', target: t }))} />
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

// ───────────────────────── 会话保持与通知 ─────────────────────────

function KeepAliveSection() {
  const { config, view, update } = useStore();
  const k = config.keepAlive;
  const set = (mut: (x: typeof k) => void) => update((d) => mut(d.keepAlive));
  return (
    <Section title="会话保持与通知" actions={<Toggle checked={k.enabled} label="会话保持" onChange={(v) => set((x) => void (x.enabled = v))} />}>
      <div className="space-y-2">
        <p className="text-[11.5px] leading-snug text-slate-500">
          浏览器打开期间定时访问一次，防止长时间无操作导致登录过期。结果写入运行数据 <code className="font-mono text-slate-400">{KEEP_ALIVE_DATA_KEY}</code>
          （ok / status / error），可在失效规则中引用，如 <code className="font-mono text-slate-400">{KEEP_ALIVE_DATA_KEY}.ok 等于 false</code>。
        </p>
        <div className="grid grid-cols-2 gap-2">
          <Field label="间隔（分钟）">
            <NumberInput min={1} step={1} value={Math.round((k.intervalMs / 60_000) * 10) / 10} onValue={(v) => set((x) => void (x.intervalMs = Math.max(10_000, Math.round(v * 60_000))))} />
          </Field>
          <Field label="方式">
            <Select aria-label="会话保持方式" value={k.action} onChange={(e) => set((x) => void (x.action = e.target.value as typeof k.action))}>
              <option value="request">请求网址</option>
              <option value="script">执行脚本</option>
            </Select>
          </Field>
        </div>
        {k.action === 'request' ? (
          <>
            <Field label="网址" hint="在当前页面中带 Cookie 请求；可写相对地址，支持 {{变量}}；非 2xx 视为失败">
              <Input aria-label="会话保持网址" className="font-mono text-[12px]" value={k.url} placeholder="/api/user/info" onChange={(e) => set((x) => void (x.url = e.target.value))} />
            </Field>
            <Check checked={k.failOnRedirect} onChange={(v) => set((x) => void (x.failOnRedirect = v))} label="被重定向也视为失败（常见于过期跳转登录页）" />
          </>
        ) : (
          <Field label="脚本" hint="按“立即执行”运行；抛错或 return false 视为失败">
            <Select aria-label="会话保持脚本" value={k.scriptId} onChange={(e) => set((x) => void (x.scriptId = e.target.value))}>
              <option value="">（请选择脚本）</option>
              {view.scripts.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name || '未命名脚本'}
                </option>
              ))}
            </Select>
          </Field>
        )}
        <Check checked={config.notifications} onChange={(v) => update((d) => void (d.notifications = v))} label="系统通知：流程中止、检测到失效、长时间未完成" />
      </div>
    </Section>
  );
}

export function LeftPanel() {
  // 编辑包时只显示包有的部分（账号、会话保持、对话框处理是方案的设置）
  const { editingPack } = useStore();
  return (
    <aside className="flex w-[360px] shrink-0 flex-col overflow-y-auto border-r border-line bg-panel">
      <VariablesSection />
      {!editingPack && <AccountsSection />}
      <DomSection />
      <CanvasSection />
      <PopupSection />
      {!editingPack && <KeepAliveSection />}
    </aside>
  );
}
