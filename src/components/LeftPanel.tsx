/**
 * 左侧栏：环境与变量、账号、DOM 组件、Canvas 组件、弹窗关闭、会话保持与通知。
 */
import { ChevronDown, Eye, EyeOff, UserRound, Pencil, Pipette, Plus, Crosshair, SquareDashedMousePointer, Trash2, Undo2, MousePointerClick, ShieldX, Image as ImageIcon } from 'lucide-react';
import { useEffect, useState, type CSSProperties, type ReactNode } from 'react';
import { KEEP_ALIVE_DATA_KEY, type CanvasRegion, type CloseAction, type Variable } from '../../shared/types';
import { t } from '../../shared/i18n';
import { api } from '../lib/api';
import { newDom, newPopupRule, newRegion, newVariable, uid } from '../lib/factory';
import { useCurrentAccount } from '../lib/use-account';
import { useStore } from '../store';
import { BindingEditor, ConditionEditor, FramePathEditor, TargetSelect } from './editors';
import { accountLabel, toPerAccount, toShared, withNewAccount } from '../../shared/accounts';
import { variableNameIssue } from '../../shared/variables';
import { Badge, Button, Card, Check, cx, Field, IconButton, Input, NumberInput, Section, Select, StatusBadge, Toggle } from './ui';
import { LibraryNote, PackBadge, ReadOnly, setPackVariable, VariableValue } from './packs-ui';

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

/** 整块折叠，initial 为默认展不展开（组件、弹窗这些流程固定后很少动，默认折叠）；改过就记在本机（key）。新加了一项、从别处定位到其中一项时自动展开 */
function useFold(key: string, ids: string[], name: string, initial = false) {
  const { focusId } = useStore();
  const [open, setOpen] = useState(() => (localStorage.getItem(key) ?? (initial ? '1' : '0')) === '1');
  const [seen, setSeen] = useState(ids.length);
  if (seen !== ids.length) {
    setSeen(ids.length);
    if (ids.length > seen) setOpen(true);
  }
  const focused = !!focusId && ids.includes(focusId);
  useEffect(() => {
    if (focused) setOpen(true);
  }, [focused, focusId]);
  useEffect(() => localStorage.setItem(key, open ? '1' : '0'), [key, open]);
  return { open, name, setOpen, onToggle: () => setOpen(!open) };
}

const Count = ({ n }: { n: number }) => <span className="ml-2 text-[12px] font-normal text-slate-500">{t(`${n} 个`, `${n}`)}</span>;

const bindingSummary = (pattern: string) => (pattern ? t(`绑定到：${pattern}`, `Bound to: ${pattern}`) : t('未绑定（任意页面）', 'Unbound (any page)'));

// ───────────────────────── 环境与变量 ─────────────────────────

const kinds = (): { value: Variable['kind']; label: string }[] => [
  { value: 'text', label: t('文本', 'Text') },
  { value: 'url', label: t('网址', 'URL') },
  { value: 'secret', label: t('密码', 'Secret') },
  { value: 'number', label: t('数值', 'Number') },
  { value: 'select', label: t('下拉', 'Select') },
  { value: 'library', label: t('选库', 'Library') },
];

/** 数值的范围、下拉的选项、选库的名称前缀 */
function KindOptions({ v, set }: { v: Variable; set(mut: (x: Variable) => void): void }) {
  if (v.kind === 'number') {
    return (
      <div className="flex items-center gap-1.5 pl-[82px] text-[11px] text-slate-500">
        {t('最小', 'Min')}
        <NumberInput className="h-6 w-20" value={v.min ?? Number.NaN} onValue={(n) => set((x) => void (x.min = n))} />
        {t('最大', 'Max')}
        <NumberInput className="h-6 w-20" value={v.max ?? Number.NaN} onValue={(n) => set((x) => void (x.max = n))} />
      </div>
    );
  }
  if (v.kind === 'select') {
    return (
      <div className="flex items-center gap-2 pl-[82px]">
        <Input
          className="h-6 text-[12px]"
          aria-label={t('下拉选项', 'Select options')}
          placeholder={t('选项，用逗号分隔：快速, 完整', 'Options, comma-separated: fast, full')}
          value={(v.options ?? []).join(', ')}
          onChange={(e) => set((x) => void (x.options = e.target.value.split(/[,，]/).map((o) => o.trim()).filter(Boolean)))}
        />
        <Check label={t('多选', 'Multiple')} checked={!!v.multiple} onChange={(on) => set((x) => void (x.multiple = on || undefined))} />
      </div>
    );
  }
  if (v.kind === 'library') {
    return (
      <div className="pl-[82px]">
        <Input className="h-6 text-[12px]" aria-label={t('库名前缀', 'Library name prefix')} placeholder={t('库名前缀，如 策略·', 'Library name prefix, e.g. Strategy·')} value={v.prefix ?? ''} onChange={(e) => set((x) => void (x.prefix = e.target.value))} />
      </div>
    );
  }
  return null;
}

function VariablesSection() {
  const { config, view, composition, update, editingPack } = useStore();
  const fold = useFold('variablesOpen', config.variables.filter((v) => !v.perAccount).map((v) => v.id), t('环境与变量配置', 'Environment and variables'), true);
  const [shown, setShown] = useState<Record<string, boolean>>({});
  const [opened, setOpened] = useState<Record<string, boolean>>({});
  // 包声明的变量按包分组显示；方案里与它同名的变量只存值，不在上面单列。包有操作面板时默认收起：面板里改的是同一份
  const groups = composition.packs
    .map((u) => ({ id: u.pack.id, open: opened[u.pack.id] ?? !u.pack.panel, label: u.pack.name || u.pack.id, vars: view.variables.filter((v) => v.id.startsWith(`${u.pack.id}:`)) }))
    .filter((g) => g.vars.length);
  const declared = new Set(groups.flatMap((g) => g.vars.map((v) => v.name.trim())));
  const reveal = (id: string) =>
    (
      <IconButton title={shown[id] ? t('隐藏', 'Hide') : t('显示', 'Show')} onClick={() => setShown((s) => ({ ...s, [id]: !s[id] }))}>
        {shown[id] ? <EyeOff size={14} /> : <Eye size={14} />}
      </IconButton>
    );
  return (
    <Section
      fold={fold}
      title={t('环境与变量配置', 'Environment and variables')}
      actions={
        <Button className="h-7 px-2" onClick={() => update((d) => void d.variables.push(newVariable(d)))}>
          <Plus size={14} />
          {t('添加变量', 'Add variable')}
        </Button>
      }
    >
      <div className="space-y-1.5">
        {config.variables.every((v) => v.perAccount && !editingPack) && !groups.length && <p className="text-[12px] text-slate-500">{t('在网址、绑定网址、输入内容中用 {{变量名}} 引用。', 'Reference with {{name}} in URLs, bound URLs and input text.')}</p>}
        {config.variables.map((v, i) => {
          // 各账号各填的在“账号”里填
          if (declared.has(v.name.trim()) || (v.perAccount && !editingPack)) return null;
          const issue = variableNameIssue(config.variables, i);
          const set = (mut: (x: Variable) => void) => update((d) => mut(d.variables[i]!));
          return (
            <div key={v.id} className="space-y-1">
              <div className="flex items-center gap-1.5">
                <Input
                  className={cx(
                    'w-[38%] max-w-[144px] shrink-0 truncate px-1 text-slate-400 focus:bg-field',
                    issue ? 'border-red-500/70 bg-field' : 'border-transparent bg-transparent hover:border-line',
                  )}
                  value={v.name}
                  placeholder={t('变量名', 'Name')}
                  aria-label={t('变量名', 'Variable name')}
                  aria-invalid={!!issue}
                  title={issue ?? `${v.name}\n${t('变量名，引用方式 {{变量名}}', 'Variable name, referenced as {{name}}')}`.trim()}
                  onChange={(e) => set((x) => void (x.name = e.target.value))}
                />
                <VariableValue variable={v} view={view} value={v.value} masked={v.kind === 'secret' && !shown[v.id]} onChange={(value) => set((x) => void (x.value = value))} />
                <Select className="w-[58px] shrink-0 px-1 text-[12px]" value={v.kind} title={t('变量类型', 'Variable type')} onChange={(e) => set((x) => void (x.kind = e.target.value as Variable['kind']))}>
                  {kinds().map((k) => (
                    <option key={k.value} value={k.value}>
                      {k.label}
                    </option>
                  ))}
                </Select>
                {v.kind === 'secret' ? reveal(v.id) : null}
                {!editingPack && (
                  <IconButton title={t(`「${v.name}」改为每个账号各填各的（移到“账号”里）`, `Set "${v.name}" per account (moves to "Accounts")`)} onClick={() => update((d) => void Object.assign(d, toPerAccount(d, [v.id])))}>
                    <UserRound size={14} />
                  </IconButton>
                )}
                <IconButton title={t('删除变量', 'Delete variable')} onClick={() => update((d) => void d.variables.splice(i, 1))}>
                  <Trash2 size={14} />
                </IconButton>
              </div>
              <KindOptions v={v} set={set} />
              <LibraryNote variable={v} view={view} />
              {issue && <p className="mt-0.5 px-1 text-[11px] text-red-400">{issue}</p>}
            </div>
          );
        })}
        {groups.map((g) => (
          <div key={g.id} className="space-y-1.5 rounded-md border border-line/70 bg-black/15 p-2">
            <button type="button" aria-expanded={g.open} className="flex w-full cursor-pointer items-center gap-1.5 text-left text-[12px] text-slate-400" onClick={() => setOpened((o) => ({ ...o, [g.id]: !g.open }))}>
              <PackBadge label={g.label} />
              <span className="min-w-0 flex-1">{t(`声明的 ${g.vars.length} 个变量（值存在方案里）`, `${g.vars.length} declared variable${g.vars.length === 1 ? '' : 's'} (values stored in the scheme)`)}</span>
              <ChevronDown size={14} className={cx('shrink-0 text-slate-500', g.open && 'rotate-180')} />
            </button>
            {g.open && g.vars.map((v) => (
              <div key={v.id} className="space-y-1">
                <div className="flex items-center gap-1.5" title={(v.kind !== 'library' && v.description) || undefined}>
                  <span className="w-[38%] max-w-[144px] shrink-0 truncate px-1 text-[12.5px] text-slate-400" title={v.description ? `${v.name}\n${v.description}` : v.name}>
                    {v.name}
                  </span>
                  <VariableValue
                    variable={v}
                    view={view}
                    label={t(`包变量 ${v.name}`, `Pack variable ${v.name}`)}
                    value={v.value}
                    masked={v.kind === 'secret' && !shown[v.id]}
                    onChange={(value) => update((d) => setPackVariable(d, v, value))}
                  />
                  {v.kind === 'secret' ? reveal(v.id) : null}
                </div>
                <LibraryNote variable={v} view={view} />
              </div>
            ))}
          </div>
        ))}
      </div>
    </Section>
  );
}

// ───────────────────────── 账号 ─────────────────────────

/** 账号里的一项取值；密码默认掩码 */
function AccountValue({ variable: v, value, onChange, children }: { variable: Variable; value: string; onChange(value: string): void; children?: ReactNode }) {
  const [shown, setShown] = useState(false);
  const secret = v.kind === 'secret';
  return (
    <div className="flex items-center gap-1.5">
      <span className="w-[30%] max-w-[120px] shrink-0 truncate px-1 text-[12.5px] text-slate-400" title={v.name}>
        {v.name || t('（未命名）', '(untitled)')}
      </span>
      <Input aria-label={t(`账号变量 ${v.name}`, `Account variable ${v.name}`)} type={secret && !shown ? 'password' : 'text'} value={value} placeholder={t('没填', 'Not set')} onChange={(e) => onChange(e.target.value)} />
      {secret && (
        <IconButton title={shown ? t('隐藏', 'Hide') : t('显示', 'Show')} onClick={() => setShown(!shown)}>
          {shown ? <EyeOff size={14} /> : <Eye size={14} />}
        </IconButton>
      )}
      {children}
    </div>
  );
}

function AccountsSection() {
  const { config, view, update } = useStore();
  const current = useCurrentAccount();
  const [expanded, toggle, setExpanded] = useExpanded(config.accounts.map((a) => a.id));
  const fold = useFold('accountsOpen', config.accounts.map((a) => a.id), t('账号', 'Accounts'), true);
  const fields = config.variables.filter((v) => v.perAccount);
  const autoSwitch = config.flows.some((f) => f.unattended.autoSwitchAccount);
  const inUse = config.accounts.find((a) => a.id === current.id) ?? null;
  return (
    <Section
      fold={fold}
      title={
        <>
          {t('账号', 'Accounts')}
          {!fold.open && inUse && <span className="ml-2 text-[12px] font-normal text-slate-400">{t(`正在用 ${accountLabel(inUse, config.variables)}`, `Using ${accountLabel(inUse, config.variables)}`)}</span>}
        </>
      }
      actions={
        <Button
          className="h-7 px-2"
          onClick={() =>
            update((d) => {
              const r = withNewAccount(d, uid);
              Object.assign(d, r.config);
              setExpanded(r.id);
            })
          }
        >
          <Plus size={14} />
          {t('添加账号', 'Add account')}
        </Button>
      }
    >
      {config.accounts.length === 0 && (
        <p className="text-[12px] leading-snug text-slate-500">
          {t(
            '账号、密码在这里填，流程里用 {{账号}}、{{密码}} 引用。可以加多个，每次用一个；登录状态按账号分开保存，其他变量所有账号共用。',
            'Fill in usernames and passwords here and reference them in flows with {{username}} and {{password}}. Add several and use one at a time; each keeps its own login state, and all other variables are shared.',
          )}
        </p>
      )}
      <div className="space-y-2">
        {config.accounts.map((a, i) => {
          const set = (mut: (x: typeof a) => void) => update((d) => mut(d.accounts[i]!));
          const setValue = (id: string, value: string) =>
            set((x) => {
              if (value) x.values[id] = value;
              else delete x.values[id];
            });
          const label = accountLabel(a, config.variables);
          const missing = fields.filter((v) => !a.values[v.id]).map((v) => v.name);
          // 以前按账号单独设过的共用变量：列出来，免得改了共用的值却不知道这个账号没跟着变
          const special = view.variables.filter((v) => !v.perAccount && a.values[v.id]);
          const on = a.id === current.id;
          return (
            <Card
              key={a.id}
              expanded={expanded === a.id}
              onToggle={() => toggle(a.id)}
              accent={on}
              header={
                <>
                  <UserRound size={15} className={cx('shrink-0', on ? 'text-blue-400' : 'text-slate-600')} />
                  <button type="button" className="min-w-0 flex-1 text-left" onClick={() => toggle(a.id)}>
                    <span className="block truncate text-[13px] text-slate-100">{label}</span>
                    {missing.length > 0 && <span className="block truncate text-[11px] text-amber-400">{t(`没填：${missing.join('、')}`, `Not set: ${missing.join(', ')}`)}</span>}
                  </button>
                  <Toggle
                    color="blue"
                    checked={on}
                    disabled={!current.idle}
                    label={
                      !current.idle
                        ? t('流程运行中，不能切换账号', "A flow is running; can't switch accounts")
                        : on
                          ? t(`正在用「${label}」，打开别的账号就会换过去`, `"${label}" is in use; turn on another account to switch`)
                          : t(`使用账号「${label}」`, `Use account "${label}"`)
                    }
                    onChange={(v) => v && void current.choose(a.id)}
                  />
                  <IconButton title={t('删除账号', 'Delete account')} onClick={() => confirm(t(`删除账号「${label}」？`, `Delete account "${label}"?`)) && update((d) => void d.accounts.splice(i, 1))}>
                    <Trash2 size={14} />
                  </IconButton>
                </>
              }
            >
              <div className="space-y-1.5">
                {fields.map((v) => (
                  <AccountValue key={v.id} variable={v} value={a.values[v.id] ?? ''} onChange={(value) => setValue(v.id, value)}>
                    <IconButton
                      title={t(`「${v.name}」改为所有账号共用（移回变量，用正在用的账号的值）`, `Share "${v.name}" across all accounts (moves back to variables with the value of the account in use)`)}
                      onClick={() =>
                        (config.accounts.length < 2 || confirm(t(`「${v.name}」改为所有账号共用？只保留正在用的账号的值，其他账号填的会去掉。`, `Share "${v.name}" across all accounts? Only the value of the account in use is kept; the others are removed.`))) &&
                        update((d) => void Object.assign(d, toShared(d, v.id, inUse)))
                      }
                    >
                      <Undo2 size={14} />
                    </IconButton>
                  </AccountValue>
                ))}
              </div>
              {special.length > 0 && (
                <div className="space-y-1.5">
                  <p className="text-[12px] text-slate-400">{t('这个账号单独设置的变量（不跟共用的值）：', 'Variables set just for this account (not following the shared value):')}</p>
                  {special.map((v) => (
                    <AccountValue key={v.id} variable={v} value={a.values[v.id] ?? ''} onChange={(value) => setValue(v.id, value)}>
                      <IconButton title={t(`「${v.name}」恢复共用的值`, `Use the shared value for "${v.name}"`)} onClick={() => setValue(v.id, '')}>
                        <Undo2 size={14} />
                      </IconButton>
                    </AccountValue>
                  ))}
                </div>
              )}
              <Field label={t('备注名（可不填，默认显示账号）', 'Label (optional; shows the username by default)')}>
                <Input aria-label={t('账号备注名', 'Account label')} value={a.name} onChange={(e) => set((x) => void (x.name = e.target.value))} />
              </Field>
              {autoSwitch && <Check label={t('参与自动换号', 'Include in automatic account switching')} checked={a.enabled} onChange={(v) => set((x) => void (x.enabled = v))} />}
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

// ───────────────────────── Canvas 组件 ─────────────────────────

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

function CanvasSection() {
  const { view, update, statuses, startPick, pick, runner, setEditingRegion, browser, packLabel, runtimeId } = useStore();
  const [expanded, toggle] = useExpanded(view.canvasRegions.map((r) => r.id));
  const fold = useFold('canvasOpen', view.canvasRegions.map((r) => r.id), t('Canvas 组件', 'Canvas components'));
  const busy = runner.status !== 'idle';

  // 展开的区域即为页面上可拖动/缩放的区域；整块折叠起来就不在编辑了
  const editing = fold.open ? expanded : null;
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

// ───────────────────────── 弹窗关闭 ─────────────────────────

function PopupSection() {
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

// ───────────────────────── 会话保持与通知 ─────────────────────────

function KeepAliveSection() {
  const { config, view, update } = useStore();
  const k = config.keepAlive;
  const fold = useFold('keepAliveOpen', [], t('会话保持与通知', 'Keep-alive and notifications'));
  const set = (mut: (x: typeof k) => void) => update((d) => mut(d.keepAlive));
  const enable = (v: boolean) => {
    set((x) => void (x.enabled = v));
    if (v) fold.setOpen(true); // 打开后要填网址等
  };
  return (
    <Section fold={fold} title={t('会话保持与通知', 'Keep-alive and notifications')} actions={<Toggle checked={k.enabled} label={t('会话保持', 'Keep-alive')} onChange={enable} />}>
      <div className="space-y-2">
        <p className="text-[11.5px] leading-snug text-slate-500">
          {t(
            '浏览器打开期间定时访问一次，防止长时间无操作导致登录过期。结果写入运行数据 ',
            'While the browser is open, make a request periodically so the login does not expire from inactivity. The result is written to runtime data ',
          )}
          <code className="font-mono text-slate-400">{KEEP_ALIVE_DATA_KEY}</code>
          {t('（ok / status / error），可在失效规则中引用，如 ', ' (ok / status / error) and can be used in recovery rules, e.g. ')}
          <code className="font-mono text-slate-400">
            {KEEP_ALIVE_DATA_KEY}.ok {t('等于', 'equals')} false
          </code>
          {t('。', '.')}
        </p>
        <div className="grid grid-cols-2 gap-2">
          <Field label={t('间隔（分钟）', 'Interval (minutes)')}>
            <NumberInput min={1} step={1} value={Math.round((k.intervalMs / 60_000) * 10) / 10} onValue={(v) => set((x) => void (x.intervalMs = Math.max(10_000, Math.round(v * 60_000))))} />
          </Field>
          <Field label={t('方式', 'Method')}>
            <Select aria-label={t('会话保持方式', 'Keep-alive method')} value={k.action} onChange={(e) => set((x) => void (x.action = e.target.value as typeof k.action))}>
              <option value="request">{t('请求网址', 'Request URL')}</option>
              <option value="script">{t('执行脚本', 'Run script')}</option>
            </Select>
          </Field>
        </div>
        {k.action === 'request' ? (
          <>
            <Field
              label={t('网址', 'URL')}
              hint={t('在当前页面中带 Cookie 请求；可写相对地址，支持 {{变量}}；非 2xx 视为失败', 'Requested from the current page with cookies; relative URLs and {{variables}} allowed; non-2xx counts as failure')}
            >
              <Input aria-label={t('会话保持网址', 'Keep-alive URL')} className="font-mono text-[12px]" value={k.url} placeholder="/api/user/info" onChange={(e) => set((x) => void (x.url = e.target.value))} />
            </Field>
            <Check checked={k.failOnRedirect} onChange={(v) => set((x) => void (x.failOnRedirect = v))} label={t('被重定向也视为失败（常见于过期跳转登录页）', 'Treat redirects as failure too (common when an expired session redirects to login)')} />
          </>
        ) : (
          <Field label={t('脚本', 'Script')} hint={t('按“立即执行”运行；抛错或 return false 视为失败', 'Runs as "Run now"; throwing or returning false counts as failure')}>
            <Select aria-label={t('会话保持脚本', 'Keep-alive script')} value={k.scriptId} onChange={(e) => set((x) => void (x.scriptId = e.target.value))}>
              <option value="">{t('（请选择脚本）', '(Select a script)')}</option>
              {view.scripts.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name || t('未命名脚本', 'Untitled script')}
                </option>
              ))}
            </Select>
          </Field>
        )}
        <Check checked={config.notifications} onChange={(v) => update((d) => void (d.notifications = v))} label={t('系统通知：流程中止、检测到失效、长时间未完成', 'System notifications: flow aborted, failure detected, taking too long')} />
      </div>
    </Section>
  );
}

export function LeftPanel({ style }: { style?: CSSProperties }) {
  // 编辑包时只显示包有的部分（账号、会话保持、对话框处理是方案的设置）
  const { editingPack } = useStore();
  return (
    <aside style={style} className="flex max-w-[760px] min-w-[360px] grow-[1000] basis-[360px] flex-col overflow-y-auto border-r border-line bg-panel">
      <VariablesSection />
      {!editingPack && <AccountsSection />}
      <DomSection />
      <CanvasSection />
      <PopupSection />
      {!editingPack && <KeepAliveSection />}
    </aside>
  );
}
