/**
 * 账号：账号、密码这类“每个账号各填各的”变量（perAccount）只在账号里填，其余变量所有账号共用。
 * 流程照常用 {{账号}} 引用，取当前账号的值（见 variables.ts 的 variablesFor）。
 */
import { t } from './i18n';
import type { Account, AppConfig, Variable } from './types';

const USER = /^(登录)?(账号|帐号|账户|用户名)$|^(login[ _-]?)?(user ?name|account)$/i;
const PASSWORD = /^(登录)?密码$|^(login[ _-]?)?password$/i;

/** 从没有账号的方案转来的第一个账号；id 固定，同一份文件每次转换结果一样 */
const FIRST_ID = 'main';

const isLogin = (v: Variable) => USER.test(v.name.trim()) || PASSWORD.test(v.name.trim());

/** 账号的显示名：备注名，没填就用它的账号（第一个非密码的各账号变量） */
export function accountLabel(account: Account | null | undefined, variables: readonly Variable[]): string {
  if (!account) return '';
  const own = variables.find((v) => v.perAccount && v.kind !== 'secret' && account.values[v.id]);
  return account.name.trim() || (own && account.values[own.id]) || t('未命名账号', 'Unnamed account');
}

/**
 * 把几个变量改成各账号各填各的：变量里的值挪进账号（已有的账号没单独填的补上，取值不变）；
 * 还没有账号时，变量里填过值就转成第一个账号，并沿用方案原来的登录状态
 */
export function toPerAccount(config: AppConfig, ids: readonly string[]): AppConfig {
  const moved = config.variables.filter((v) => ids.includes(v.id));
  const filled = moved.filter((v) => v.value);
  const fill = (values: Record<string, string>) => ({ ...values, ...Object.fromEntries(filled.filter((v) => !values[v.id]).map((v) => [v.id, v.value])) });
  const accounts: Account[] = config.accounts.length
    ? config.accounts.map((a) => ({ ...a, values: fill(a.values) }))
    : filled.length
      ? [{ id: FIRST_ID, name: '', enabled: true, values: fill({}), schemeLogin: true }]
      : [];
  return { ...config, accounts, variables: config.variables.map((v) => (ids.includes(v.id) ? { ...v, perAccount: true, value: '' } : v)) };
}

/** 改回所有账号共用：取 account（当前账号）的值 */
export function toShared(config: AppConfig, id: string, account: Account | null): AppConfig {
  return {
    ...config,
    variables: config.variables.map((v) => (v.id === id ? { ...v, perAccount: false, value: account?.values[id] ?? v.value } : v)),
    accounts: config.accounts.map((a) => ({ ...a, values: Object.fromEntries(Object.entries(a.values).filter(([k]) => k !== id)) })),
  };
}

/**
 * 已经有账号的旧方案，变量里填的那个号不在其中：也留成一个账号（排在最后、沿用方案原来的登录状态），不能随变量清空而丢掉。
 * 以前有账号时不会用到它，所以不参与自动换号
 */
function keepDefaultLogin(before: AppConfig, after: AppConfig, ids: readonly string[]): AppConfig {
  const login = before.variables.filter((v) => ids.includes(v.id) && v.value);
  const user = login.find((v) => USER.test(v.name.trim()));
  if (!user || after.accounts.some((a) => a.values[user.id] === user.value)) return after;
  const id = after.accounts.some((a) => a.id === FIRST_ID) ? `${FIRST_ID}-login` : FIRST_ID;
  const values = Object.fromEntries(login.map((v) => [v.id, v.value]));
  return { ...after, accounts: [...after.accounts, { id, name: '', enabled: false, values, schemeLogin: true }] };
}

/**
 * 旧方案（账号、密码填在变量里）读入时转一次；perAccount 已经定过的（true / false）不动。
 * 以前停用的账号不会被选中：选中的是停用的，就换成当时实际在用的那个
 */
export function adoptLogins(config: AppConfig): AppConfig {
  const names = new Set<string>();
  const ids: string[] = [];
  for (const v of config.variables) {
    const name = v.name.trim();
    if (names.has(name)) continue; // 重名的只有第一个有效
    names.add(name);
    if (v.perAccount === undefined && isLogin(v)) ids.push(v.id);
  }
  if (!ids.length) return config;
  const next = keepDefaultLogin(config, toPerAccount(config, ids), ids);
  const active = config.accounts.find((a) => a.id === config.activeAccountId);
  return active && !active.enabled ? { ...next, activeAccountId: config.accounts.find((a) => a.enabled)?.id } : next;
}

/** 加一个账号；方案里还没有各账号各填的变量时，先备好账号、密码 */
export function withNewAccount(config: AppConfig, newId: () => string): { config: AppConfig; id: string } {
  let next = config;
  if (!next.variables.some((v) => v.perAccount)) {
    const wanted: [RegExp, Variable][] = [
      [USER, { id: newId(), name: t('账号', 'username'), value: '', kind: 'text' }],
      [PASSWORD, { id: newId(), name: t('密码', 'password'), value: '', kind: 'secret' }],
    ];
    const ids: string[] = [];
    for (const [pattern, fresh] of wanted) {
      const found = next.variables.find((v) => pattern.test(v.name.trim()));
      if (!found) next = { ...next, variables: [...next.variables, fresh] };
      ids.push((found ?? fresh).id);
    }
    next = toPerAccount(next, ids);
  }
  const id = newId();
  return { id, config: { ...next, accounts: [...next.accounts, { id, name: '', enabled: true, values: {} }] } };
}

/**
 * 运行前检查：流程（启用的步骤）引用了各账号各填的变量，但当前账号没填。
 * config 为按当前账号取值后的配置；没问题返回 undefined
 */
export function loginProblem(config: AppConfig, account: Account | null, flowIds: readonly string[]): string | undefined {
  const steps = JSON.stringify(config.flows.filter((f) => flowIds.includes(f.id)).flatMap((f) => f.steps.filter((s) => s.enabled)));
  const used = new Set([...steps.matchAll(/\{\{\s*([^{}]+?)\s*\}\}/g)].map((m) => m[1]!));
  const blank = config.variables.filter((v) => v.perAccount && !v.value && used.has(v.name.trim())).map((v) => v.name.trim());
  if (!blank.length) return undefined;
  const what = blank.join(t('、', ', '));
  return account
    ? t(`账号「${accountLabel(account, config.variables)}」还没有填${what}，请在配置页“账号”里填写`, `Account "${accountLabel(account, config.variables)}" has no ${what}; fill it in under "Accounts" on the Setup page`)
    : config.accounts.length
      ? t('没有正在用的账号，请在配置页“账号”里打开一个', 'No account is in use; turn one on under "Accounts" on the Setup page')
      : t(`还没有账号：流程要用到${what}，请先在配置页“账号”里添加`, `No account yet: the flow uses ${what}; add one under "Accounts" on the Setup page first`);
}
