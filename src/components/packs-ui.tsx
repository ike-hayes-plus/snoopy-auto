/**
 * 包相关的界面小件：包名标记、只读包裹、按变量类型输入取值、给包变量设值。
 */
import { AlertTriangle, Archive, ChevronDown, Copy, Download, FileArchive, FolderOpen, Package, Plus, Trash2, X } from 'lucide-react';
import { useRef, useState, type ReactNode } from 'react';
import { t } from '../../shared/i18n';
import type { PackIssue } from '../../shared/packs';
import { PACK_ID, type AppConfig, type PackInfo, type Variable } from '../../shared/types';
import { api } from '../lib/api';
import { newVariable } from '../lib/factory';
import { useStore } from '../store';
import { Popover } from './Layer';
import { Badge, Button, Check, cx, Field, IconButton, Input, NumberInput, Select, TextArea } from './ui';

/** 条目来自包：带包名的标记 */
export function PackBadge({ label }: { label: string }) {
  return (
    <Badge tone="blue">
      <Package size={11} />
      <span className="max-w-[90px] truncate">{label}</span>
    </Badge>
  );
}

/** 包的条目只读：里面的输入控件一律禁用 */
export function ReadOnly({ on, children }: { on: boolean; children: ReactNode }) {
  return (
    <fieldset disabled={on} className="contents">
      {children}
    </fieldset>
  );
}

/** 从脚本库选择：名称以 prefix 开头的库 */
export const libraryChoices = (config: AppConfig, prefix: string) =>
  [...new Set(config.scripts.filter((s) => s.timing === 'library' && s.name.trim().startsWith(prefix)).map((s) => s.name.trim()))].filter(Boolean);

/**
 * 库的说明，逐行：代码开头的注释，去掉“库「名称」：”，到空行、代码或“参数”为止。
 * 里面的 {名字} 换成现在填的值：先找参数变量（库名去掉前缀 + · + 名字），再找同名变量；都没有时原样留着
 */
export function libraryNote(config: AppConfig, name: string, prefix = ''): string[] {
  const code = config.scripts.find((s) => s.timing === 'library' && s.name.trim() === name.trim())?.code ?? '';
  const short = name.trim().slice(name.trim().startsWith(prefix) ? prefix.length : 0);
  const value = (key: string) => [`${short}·${key}`, key].map((n) => config.variables.find((v) => v.name.trim() === n)?.value).find((x) => x !== undefined);
  const lines: string[] = [];
  for (const line of code.split('\n')) {
    const text = /^\/\/\s*(.+)$/.exec(line.trim())?.[1];
    if (!text || /^(参数|Parameters)/.test(text)) break;
    lines.push(text.replace(/^(库「[^」]*」：|Library "[^"]*":)\s*/, '').replace(/\{([^{}]+)\}/g, (all, key: string) => value(key.trim()) ?? all));
  }
  return lines;
}

/** 选项去掉共同的前缀，如「模式·快速」显示成“快速” */
const shortChoice = (name: string, prefix = '') => (name.startsWith(prefix) ? name.slice(prefix.length) : name);

/** 展开说明的按钮上写什么；不是从库里选的、或都没有写说明时为 null */
export function libraryNoteLabel(v: Variable, view: AppConfig): string | null {
  if (v.kind !== 'library' || !libraryChoices(view, v.prefix ?? '').some((name) => libraryNote(view, name, v.prefix).length)) return null;
  return v.value ? t(`「${shortChoice(v.value, v.prefix)}」的说明`, `About "${shortChoice(v.value, v.prefix)}"`) : t('选项说明', 'About the options');
}

/** 所选的库是什么意思，可以看全部选项的 */
export function LibraryNoteBody({ variable: v, view }: { variable: Variable; view: AppConfig }) {
  const [all, setAll] = useState(false);
  const choices = libraryChoices(view, v.prefix ?? '').map((name) => ({ name, note: libraryNote(view, name, v.prefix)[0] }));
  return (
    <div className="space-y-1 rounded border border-line/70 bg-black/20 px-2 py-1.5 text-[12px] leading-relaxed text-slate-300">
      {v.value && <p aria-label={t(`${v.name}的说明`, `About ${v.name}`)}>{libraryNote(view, v.value, v.prefix).join(' ') || t('没有写说明', 'No description')}</p>}
      <button type="button" className="text-[11.5px] text-blue-300 hover:text-blue-200" aria-expanded={all} onClick={() => setAll(!all)}>
        {all ? t('只看当前的', 'Show current only') : t(`看全部 ${choices.length} 个选项的说明`, `Show all ${choices.length} options`)}
      </button>
      {all && (
        <ul className="space-y-1">
          {choices.map((c) => (
            <li key={c.name} className={cx(c.name === v.value ? 'text-slate-200' : 'text-slate-400')}>
              <b className="font-medium text-slate-200">{shortChoice(c.name, v.prefix)}</b>
              {t('：', ': ')}
              {c.note || t('没有写说明', 'No description')}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** 从库里选的变量：控件下面的一行，点开看说明 */
export function LibraryNote({ variable: v, view }: { variable: Variable; view: AppConfig }) {
  const [open, setOpen] = useState(false);
  const label = libraryNoteLabel(v, view);
  if (!label) return null;
  return (
    <div className="space-y-1">
      <button type="button" className="flex cursor-pointer items-center gap-1 text-[12px] text-slate-400 hover:text-slate-200" aria-expanded={open} onClick={() => setOpen(!open)}>
        {label}
        <ChevronDown size={13} className={cx('text-slate-500', open && 'rotate-180')} />
      </button>
      {open && <LibraryNoteBody variable={v} view={view} />}
    </div>
  );
}

/** 多选：收起时显示选了哪些，点开勾选；选项里没有的可以自己填 */
function MultiSelect({ options, value, onChange, label, placeholder }: { options: string[]; value: string; onChange(v: string): void; label?: string; placeholder?: string }) {
  const [open, setOpen] = useState(false);
  const [extra, setExtra] = useState('');
  const split = (s: string) => [...new Set(s.split(/[,，]/).map((x) => x.trim()).filter(Boolean))];
  const picked = split(value);
  const save = (list: string[]) => onChange(list.join(', '));
  const add = () => {
    save([...new Set([...picked, ...split(extra)])]);
    setExtra('');
  };
  return (
    <div className="min-w-0 flex-1 space-y-1">
      <button
        type="button"
        aria-label={label}
        aria-expanded={open}
        title={picked.join('\n') || undefined}
        className="flex h-7 w-full cursor-pointer items-center gap-1 rounded-md border border-line bg-black/20 px-2 text-left text-[12.5px]"
        onClick={() => setOpen((o) => !o)}
      >
        <span className={cx('min-w-0 flex-1 truncate', !picked.length && 'text-slate-500')}>{picked.join(t('、', ', ')) || placeholder || t('（没选）', '(None)')}</span>
        {picked.length > 1 && <span className="shrink-0 text-[11px] text-slate-500">{picked.length}</span>}
        <ChevronDown size={13} className={cx('shrink-0 text-slate-500', open && 'rotate-180')} />
      </button>
      {open && (
        <div className="space-y-1.5 rounded-md border border-line/70 bg-black/20 p-2">
          <div className="flex max-h-44 flex-col gap-1 overflow-y-auto">
            {[...new Set([...options, ...picked])].map((o) => (
              <Check key={o} label={o} checked={picked.includes(o)} onChange={(on) => save(on ? [...picked, o] : picked.filter((x) => x !== o))} />
            ))}
          </div>
          <div className="flex gap-1.5">
            <Input
              className="h-6 text-[12px]"
              aria-label={t('添加其他选项', 'Add another option')}
              placeholder={t('其他，填名称', 'Other: type a name')}
              value={extra}
              onChange={(e) => setExtra(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.nativeEvent.isComposing) add();
              }}
            />
            <Button className="h-6 shrink-0 px-2" disabled={!split(extra).length} onClick={add}>
              {t('添加', 'Add')}
            </Button>
            <Button className="h-6 shrink-0 px-2" disabled={!picked.length} onClick={() => save([])}>
              {t('清空', 'Clear')}
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}

/** 数值旁边的百分比：改哪边另一边都跟着变，存的是数值。没有基数时不能填 */
function PercentInput({ base, value, onChange, label }: { base: number; value: string; onChange(v: string): void; label?: string }) {
  const round = (n: number) => Math.round(n * 100) / 100;
  const ok = base > 0;
  return (
    <span className="flex w-[92px] shrink-0 items-center gap-1 text-[12px] text-slate-500">
      <NumberInput
        aria-label={label}
        min={0}
        step="any"
        disabled={!ok}
        value={ok && value !== '' ? round((Number(value) / base) * 100) : Number.NaN}
        onValue={(n) => onChange(String(round((base * n) / 100)))}
      />
      %
    </span>
  );
}

/** 按变量类型输入取值（值一律是字符串） */
export function VariableValue({
  variable: v,
  value,
  onChange,
  view,
  masked,
  placeholder,
  label,
}: {
  variable: Variable;
  value: string;
  onChange(v: string): void;
  view: AppConfig;
  masked?: boolean;
  placeholder?: string;
  label?: string;
}) {
  if (v.kind === 'number') {
    const number = (
      <NumberInput
        aria-label={label}
        min={v.min}
        max={v.max}
        value={value === '' ? Number.NaN : Number(value)}
        placeholder={placeholder}
        onValue={(n) => onChange(Number.isFinite(n) ? String(n) : '')}
      />
    );
    if (!v.percentOf) return number;
    const base = view.variables.find((x) => x.name.trim() === v.percentOf!.trim());
    return (
      <div className="flex min-w-0 flex-1 items-center gap-1.5">
        {number}
        <PercentInput base={Number(base?.value)} value={value} onChange={onChange} label={t(`${label ?? v.name}，占${v.percentOf}的百分比`, `${label ?? v.name}, % of ${v.percentOf}`)} />
      </div>
    );
  }
  if (v.kind === 'select' && v.multiple) return <MultiSelect options={v.options ?? []} value={value} onChange={onChange} label={label} placeholder={placeholder} />;
  if (v.kind === 'select' || v.kind === 'library') {
    const choices = v.kind === 'select' ? (v.options ?? []) : libraryChoices(view, v.prefix ?? '');
    return (
      <Select aria-label={label} value={value} onChange={(e) => onChange(e.target.value)}>
        <option value="">{placeholder || t('（请选择）', '(Select)')}</option>
        {value && !choices.includes(value) && <option value={value}>{t(`${value}（不在可选项里）`, `${value} (not among the options)`)}</option>}
        {choices.map((c) => (
          <option key={c} value={c}>
            {v.kind === 'library' ? shortChoice(c, v.prefix) : c}
          </option>
        ))}
      </Select>
    );
  }
  return <Input aria-label={label} type={masked ? 'password' : 'text'} value={value} placeholder={placeholder} onChange={(e) => onChange(e.target.value)} />;
}

/**
 * 给包变量设值：值存在方案里的同名变量上（没有就新建一个，类型照包里的声明）。
 * @param declared 合成结果里的包变量
 */
export function setPackVariable(draft: AppConfig, declared: Variable, value: string): void {
  const name = declared.name.trim();
  const own = draft.variables.find((v) => v.name.trim() === name);
  if (own) own.value = value;
  else draft.variables.push({ ...newVariable(draft), name, kind: declared.kind, value });
}

/** 合成问题清单：方案名旁边的标记，点开看详情 */
export function IssuesButton({ issues }: { issues: readonly PackIssue[] }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLSpanElement>(null);
  if (!issues.length) return null;
  const errors = issues.filter((i) => i.level === 'error').length;
  return (
    <span ref={ref}>
      <button type="button" aria-label={t('包的问题', 'Pack issues')} onClick={() => setOpen((o) => !o)}>
        <Badge tone={errors ? 'red' : 'amber'}>
          <AlertTriangle size={11} />
          {t(`${issues.length} 个问题`, `${issues.length} issue${issues.length === 1 ? '' : 's'}`)}
        </Badge>
      </button>
      {open && (
        <Popover anchor={ref} width={420} label={t('包的问题', 'Pack issues')} onClose={() => setOpen(false)} className="space-y-1 p-2">
          {issues.map((i, k) => (
            <p key={k} className={cx('text-[12px] leading-snug', i.level === 'error' ? 'text-red-300' : 'text-amber-300')}>
              {i.level === 'error' ? t('错误', 'Error') : t('提示', 'Note')}
              {t('：', ': ')}
              {i.message}
            </p>
          ))}
          <p className="pt-1 text-[11px] text-slate-500">{t('错误会在运行到相关流程前拦下；提示不影响运行。', 'Errors stop the run before the affected flow starts; notes do not affect running.')}</p>
        </Popover>
      )}
    </span>
  );
}

/** 不重复的副本 id：在原 id 后加 -copy、-copy-2… */
const freeId = (base: string, taken: Set<string>) => {
  const stem = base.slice(0, 32);
  for (let n = 1; ; n++) {
    const id = n === 1 ? `${stem}-copy` : `${stem}-copy-${n}`;
    if (!taken.has(id)) return id;
  }
};

/** 方案管理里的包：当前方案引用的包（入口框架）、全部包（新建、编辑、删除、复制） */
export function PacksManager({ onEdit }: { onEdit(): void }) {
  const { config, packs, update, editPack, flush, applyScheme, run, runner, editingPack } = useStore();
  const [newId, setNewId] = useState('');
  const [newName, setNewName] = useState('');
  const [gitSpec, setGitSpec] = useState('');
  const busy = runner.status !== 'idle';
  const byId = new Map(packs.map((p) => [p.pack.id, p]));
  const name = (id: string) => byId.get(id)?.pack.name || id;
  const unreferenced = packs.filter((p) => !config.packs.some((r) => r.id === p.pack.id));
  const idIssue =
    newId && !PACK_ID.test(newId)
      ? t('只能用小写字母、数字和 -，以字母或数字开头', 'Only lowercase letters, digits and -, starting with a letter or digit')
      : byId.has(newId)
        ? t('已有这个 id', 'This id already exists')
        : null;

  const copy = async (from: PackInfo) => {
    await flush();
    const id = freeId(from.pack.id, new Set(packs.map((p) => p.pack.id)));
    const changed = await run(() => api().copyPack(from.pack.id, id, t(`${from.pack.name || from.pack.id}（副本）`, `${from.pack.name || from.pack.id} (copy)`)));
    // 当前方案引用着原包时，主进程已改为引用副本并保存：重新载入方案
    if (changed) await applyScheme(() => api().loadConfig());
  };

  if (editingPack)
    return (
      <p className="text-[12px] text-slate-500">
        {t(`正在编辑包「${editingPack.pack.name}」，返回方案后再管理包。`, `Editing pack "${editingPack.pack.name}"; go back to the scheme to manage packs.`)}
      </p>
    );
  return (
    <div className="space-y-3">
      <div className="space-y-1.5">
        <h3 className="text-[13px] font-semibold text-slate-200">{t('当前方案引用的包', 'Packs used by this scheme')}</h3>
        {config.packs.length === 0 && (
          <p className="text-[12px] text-slate-500">
            {t(
              '还没有引用包。引用后，包里的脚本、组件、流程等会出现在各列表里（只读），流程可以用“调用子流程”调用它们。',
              'No packs used yet. Once added, the pack\'s scripts, components, flows etc. appear in the lists (read-only), and flows can run them with "Call sub-flow".',
            )}
          </p>
        )}
        {config.packs.map((ref, i) => (
          <div key={ref.id} className="space-y-1 rounded-md border border-line/70 bg-black/15 p-2">
            <div className="flex items-center gap-2">
              <PackBadge label={name(ref.id)} />
              <span className="font-mono text-[11px] text-slate-500">{ref.id}</span>
              {!byId.has(ref.id) && <Badge tone="red">{t('不存在', 'Missing')}</Badge>}
              <IconButton className="ml-auto" title={t('移除引用', 'Remove')} disabled={busy} onClick={() => update((d) => void d.packs.splice(i, 1))}>
                <X size={14} />
              </IconButton>
            </div>
            <Field
              label={t('入口框架', 'Entry frame')}
              hint={t(
                '包里的东西在哪个 iframe 里：每行一层选择器，从外到内；留空为顶层页面（平台直接是游戏页面时）。',
                "The iframe the pack's content lives in: one selector per line, outermost first; empty means the top-level page (when the platform is the game page itself).",
              )}
            >
              <TextArea
                aria-label={t(`包 ${ref.id} 的入口框架`, `Entry frame of pack ${ref.id}`)}
                defaultValue={ref.framePath.join('\n')}
                onBlur={(e) => update((d) => void (d.packs[i]!.framePath = e.target.value.split('\n').map((x) => x.trim()).filter(Boolean)))}
              />
            </Field>
          </div>
        ))}
        {unreferenced.length > 0 && (
          <Select aria-label={t('引用包', 'Add pack')} value="" disabled={busy} onChange={(e) => e.target.value && update((d) => void d.packs.push({ id: e.target.value, framePath: [] }))}>
            <option value="">{t('＋ 引用包…', '+ Add pack…')}</option>
            {unreferenced.map((p) => (
              <option key={p.pack.id} value={p.pack.id}>
                {p.pack.name || p.pack.id}
              </option>
            ))}
          </Select>
        )}
      </div>

      <div className="space-y-1.5">
        <div className="flex items-center gap-2">
          <h3 className="text-[13px] font-semibold text-slate-200">{t('全部包', 'All packs')}</h3>
          <div className="ml-auto flex gap-3">
            {packs.some((p) => p.source) && (
              <button type="button" className="text-[11px] text-slate-400 hover:text-slate-200" title={t('看从 git 安装的包有没有新提交，只检查不安装；启动后和每 6 小时也会自动检查', 'See whether packs installed from git have new commits; checks only, installs nothing. Also runs after startup and every 6 hours')} onClick={() => void run(() => api().checkPackUpdates())}>
                {t('检查更新', 'Check for updates')}
              </button>
            )}
            <button
              type="button"
              className="text-[11px] text-slate-400 hover:text-slate-200"
              title={t(
                '每个包是 packs 目录下的一个文件夹（pack.json + scripts/ 里的脚本文件），可以直接改文件、放进 git；把包文件夹放进来（如 git clone）或改了文件，应用会自动重新读入',
                'Each pack is a folder in the packs directory (pack.json plus script files in scripts/). Edit the files directly or put them in git; the app reloads automatically when a pack folder is added (e.g. by git clone) or a file changes',
              )}
              onClick={() => void run(() => api().openPackFolder())}
            >
              {t('打开 packs 目录', 'Open packs folder')}
            </button>
          </div>
        </div>
        {packs.map((p) => (
          <div key={p.pack.id} className="flex items-center gap-2 rounded-md border border-line/70 bg-black/15 px-2 py-1.5">
            <div className="min-w-0 flex-1">
              <div className="truncate text-[13px] text-slate-100">{p.pack.name || p.pack.id}</div>
              <div className="truncate text-[11px] text-slate-500">
                <span className="font-mono">{p.pack.id}</span>
                {p.pack.description && ` · ${p.pack.description}`}
              </div>
              {p.source && (
                <div className="truncate font-mono text-[11px] text-slate-500" title={p.source}>
                  {p.source}
                </div>
              )}
              {p.updates && (
                <div className="mt-1 text-[11px] leading-snug text-amber-300">
                  {t(`有更新，${p.updates.length} 项改动：`, `Update available, ${p.updates.length} change${p.updates.length === 1 ? '' : 's'}:`)}
                  <ul className="list-disc pl-4 text-slate-400">
                    {p.updates.slice(0, 5).map((c, i) => (
                      <li key={i}>{c}</li>
                    ))}
                    {p.updates.length > 5 && <li>{t(`……还有 ${p.updates.length - 5} 项`, `… ${p.updates.length - 5} more`)}</li>}
                  </ul>
                </div>
              )}
            </div>
            <Badge tone="green">{p.pack.version}</Badge>
            {p.source && (
              <Button tone={p.updates ? 'primary' : undefined} className="h-7 px-2" disabled={busy} title={busy ? t('流程运行中，先停止再更新', 'A flow is running; stop it before updating') : t('从仓库拉取当前分支的新提交', 'Pull new commits on the current branch from the repository')} onClick={() => void run(() => api().updatePack(p.pack.id))}>
                {t('更新', 'Update')}
              </Button>
            )}
            <Button
              className="h-7 px-2"
              disabled={busy}
              onClick={() => {
                void editPack(p.pack.id);
                onEdit();
              }}
            >
              {t('编辑', 'Edit')}
            </Button>
            <IconButton title={t('打开包的文件夹（直接改文件，保存后自动重新读入）', 'Open the pack folder (edit files directly; reloaded automatically on save)')} onClick={() => void run(() => api().openPackFolder(p.pack.id))}>
              <FolderOpen size={14} />
            </IconButton>
            <IconButton title={t('导出为 zip（连同它需要的包），发给别人在“从 zip 导入”里导入', 'Export as zip (with the packs it requires) to share; others import it with "Import from zip"')} disabled={busy} onClick={() => void run(() => api().exportPack(p.pack.id))}>
              <Archive size={14} />
            </IconButton>
            <IconButton title={t('复制（当前方案引用着它时改为引用副本）', 'Duplicate (if this scheme uses it, it switches to the copy)')} disabled={busy} onClick={() => void copy(p)}>
              <Copy size={14} />
            </IconButton>
            <IconButton
              title={t('删除', 'Delete')}
              disabled={busy}
              onClick={() =>
                confirm(
                  t(
                    `删除包「${p.pack.name}」？\n引用它的方案会提示“包不存在”。文件夹会改名保留在 packs 目录中，可手动找回。`,
                    `Delete pack "${p.pack.name}"?\nSchemes that use it will report "pack missing". The folder is renamed and kept in the packs directory, so it can be recovered by hand.`,
                  ),
                ) && void run(() => api().deletePack(p.pack.id))
              }
            >
              <Trash2 size={14} />
            </IconButton>
          </div>
        ))}
        <div className="flex items-start gap-2">
          <Field label={t('新包 id', 'New pack id')} error={idIssue}>
            <Input aria-label={t('新包 id', 'New pack id')} className="w-36 font-mono" placeholder="shop-login" value={newId} onChange={(e) => setNewId(e.target.value.trim())} />
          </Field>
          <Field label={t('名称', 'Name')}>
            <Input aria-label={t('新包名称', 'New pack name')} placeholder={t('如：商城登录', 'e.g. Shop login')} value={newName} onChange={(e) => setNewName(e.target.value)} />
          </Field>
          <Button
            className="mt-5 shrink-0"
            disabled={!newId || !!idIssue || !newName.trim()}
            onClick={async () => {
              if (await run(() => api().createPack(newId, newName.trim()))) {
                setNewId('');
                setNewName('');
              }
            }}
          >
            <Plus size={14} />
            {t('新建包', 'New pack')}
          </Button>
        </div>
        <div className="flex items-start gap-2">
          <Field
            label={t('从 git 安装', 'Install from git')}
            hint={t(
              '仓库根目录有 pack.json 是一个包；一个仓库放多个包时，每个包一个一级子文件夹，一起安装、一起更新。可在地址后加 #标签 固定版本（固定后不能“更新”，换版本要重新安装）；私有仓库要先在系统里配好 git 凭据（如 SSH 地址 git@github.com:…）。',
              'A repository with pack.json at its root is one pack; to keep several packs in one repository, put each in a top-level folder: they install and update together. Append #tag to pin a version (pinned packs can\'t "Update"; reinstall to change versions); private repositories need git credentials set up on the system first (e.g. an SSH URL git@github.com:…).',
            )}
          >
            <Input aria-label={t('包的 git 仓库地址', 'Pack git repository URL')} className="font-mono" placeholder="https://github.com/someone/pack.git#v1.0.0" value={gitSpec} onChange={(e) => setGitSpec(e.target.value)} />
          </Field>
          <Button
            className="mt-5 shrink-0"
            disabled={!gitSpec.trim() || busy}
            onClick={async () => {
              if (await run(() => api().installPackFromGit(gitSpec.trim()))) setGitSpec('');
            }}
          >
            <Download size={14} />
            {t('安装', 'Install')}
          </Button>
        </div>
        <div className="flex items-center gap-2">
          <Button className="shrink-0" disabled={busy} onClick={() => void run(() => api().importPacksFromZip())}>
            <FileArchive size={14} />
            {t('从 zip 导入', 'Import from zip')}
          </Button>
          <span className="text-[11px] text-slate-500">
            {t(
              '不用装 git：导出的包、GitHub 上的 Download ZIP 都可以。没有“更新”，要换新版本就导入新的 zip（覆盖前会列出版本变化）。',
              'No git needed: exported packs and GitHub\'s Download ZIP both work. There\'s no "Update"; import a newer zip to replace it (version changes are listed before replacing).',
            )}
          </span>
        </div>
      </div>
    </div>
  );
}
