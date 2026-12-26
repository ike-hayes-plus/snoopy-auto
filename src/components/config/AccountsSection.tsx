/** 配置页「账号」：每个账号各填的变量，用哪个账号 */
import { Eye, EyeOff, Plus, Trash2, Undo2, UserRound } from 'lucide-react';
import { type ReactNode, useState } from 'react';
import { accountLabel, toShared, withNewAccount } from '../../../shared/accounts';
import { t } from '../../../shared/i18n';
import type { Variable } from '../../../shared/types';
import { uid } from '../../lib/factory';
import { useCurrentAccount } from '../../lib/use-account';
import { useStore } from '../../store';
import { Button, Card, Check, cx, Field, IconButton, Input, Section, Toggle } from '../ui';
import { useExpanded, useFold } from './fold';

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

export function AccountsSection() {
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
