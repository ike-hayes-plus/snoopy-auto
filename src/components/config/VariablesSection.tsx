/** 配置页「环境与变量配置」：方案的变量，以及引用的包声明的变量 */
import { ChevronDown, Eye, EyeOff, Plus, Trash2, UserRound } from 'lucide-react';
import { useState } from 'react';
import { toPerAccount } from '../../../shared/accounts';
import { t } from '../../../shared/i18n';
import type { Variable } from '../../../shared/types';
import { variableNameIssue } from '../../../shared/variables';
import { newVariable } from '../../lib/factory';
import { useStore } from '../../store';
import { LibraryNote, PackBadge, setPackVariable, VariableValue } from '../packs-ui';
import { Button, Check, cx, IconButton, Input, NumberInput, Section, Select } from '../ui';
import { useFold } from './fold';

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

export function VariablesSection() {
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
