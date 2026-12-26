/**
 * 方案文件（导出 / 导入 / 让 AI 工具生成的格式）：一个方案的配置加上它用到的包。
 * 主进程导入、校验命令、JSON Schema（docs/scheme.schema.json）共用这里的定义。
 */
import { z } from 'zod';
import { uploadFiles } from './describe';
import { t } from './i18n';
import { accountLabel, adoptLogins } from './accounts';
import { interpolate } from './variables';
import { AppConfigSchema, PackSchema, type AppConfig, type Pack } from './types';

export const EXPORT_FORMAT = 'scheme';

export const SchemeFileSchema = z.object({
  format: z.literal(EXPORT_FORMAT),
  version: z.literal(1),
  name: z.string(),
  config: AppConfigSchema,
  /** 方案用到的包 */
  packs: z.array(PackSchema).default([]),
});
export type SchemeFileData = z.infer<typeof SchemeFileSchema>;

/** 解析方案文件内容；格式不符时抛出带逐项说明的错误 */
export function parseSchemeFile(json: unknown): SchemeFileData {
  const parsed = SchemeFileSchema.safeParse(json);
  if (!parsed.success) throw new Error(t(`方案文件格式不符：\n${z.prettifyError(parsed.error)}`, `Invalid scheme file format:\n${z.prettifyError(parsed.error)}`));
  return { ...parsed.data, config: adoptLogins(parsed.data.config) };
}

export interface CodeSummary {
  /** 有代码的脚本名（包里的带「包名 · 」前缀） */
  scripts: string[];
  /** 条件里的页面表达式个数（等待、断言、弹窗规则等的“脚本”条件） */
  expressions: number;
  /** 上传步骤要传的本机文件（变量已代入） */
  uploads: string[];
}

/** 方案文件里会执行的代码、会上传的本机文件：导入前给用户确认来源可信 */
export function codeInScheme(config: AppConfig, packs: readonly Pack[]): CodeSummary {
  const scripts: string[] = [];
  const uploads: string[] = [];
  let expressions = 0;
  const walk = (v: unknown): void => {
    if (Array.isArray(v)) v.forEach(walk);
    else if (v && typeof v === 'object') {
      const o = v as Record<string, unknown>;
      if (o.kind === 'script' && typeof o.expression === 'string' && o.expression.trim()) expressions++;
      Object.values(o).forEach(walk);
    }
  };
  const collect = (prefix: string, list: readonly { name: string; code: string }[], rest: Pick<AppConfig, 'flows' | 'variables'> & object) => {
    for (const s of rest.flows.flatMap((f) => f.steps)) if (s.type === 'upload') uploads.push(...uploadFiles(interpolate(s.files, rest.variables).text).map((f) => prefix + f));
    for (const s of list) if (s.code.trim()) scripts.push(prefix + (s.name || t('未命名脚本', 'Untitled script')));
    walk(rest);
  };
  const { scripts: own, ...rest } = config;
  collect('', own, rest);
  for (const { scripts: list, ...rest } of packs) collect(`${rest.name || rest.id} · `, list, rest);
  return { scripts, expressions, uploads };
}

// ───────────── 覆盖本机方案 ─────────────

type Named = { id: string; name: string };
/** 文件里的条目对应本机哪一条：先按 id，没有再按名称 */
const counterpart = <T extends Named>(list: readonly T[], x: Named): T | undefined => list.find((l) => l.id === x.id) ?? list.find((l) => !!x.name && l.name === x.name);

/** 包里空着的密码类变量沿用本机的（导出不含密码时是空的） */
export function keepPackSecrets(local: Pack, next: Pack): Pack {
  return {
    ...next,
    variables: next.variables.map((v) => {
      const mine = v.kind === 'secret' && !v.value ? counterpart(local.variables, v) : undefined;
      return mine?.kind === 'secret' ? { ...v, value: mine.value } : v;
    }),
  };
}

/**
 * 用文件里的配置覆盖本机方案时的结果：观察模式保留本机的（免得一导入就变成真实执行），
 * 文件里空着的密码沿用本机的；其余以文件为准
 */
export function mergeOverLocal(local: AppConfig, next: AppConfig): AppConfig {
  const secrets = new Map(next.variables.filter((v) => v.kind === 'secret').map((v) => [v.id, counterpart(local.variables, v)]));
  return {
    ...next,
    observeMode: local.observeMode,
    variables: next.variables.map((v) => {
      const mine = v.value ? undefined : secrets.get(v.id);
      return mine?.kind === 'secret' ? { ...v, value: mine.value } : v;
    }),
    accounts: next.accounts.map((a) => {
      const mine = counterpart(local.accounts, a);
      // 登录状态留在本机：归哪个账号以本机的为准
      const schemeLogin = local.accounts.length ? mine?.schemeLogin : a.schemeLogin;
      return { ...a, schemeLogin, values: Object.fromEntries(Object.entries(a.values).map(([k, v]) => [k, v || (secrets.has(k) && mine?.values[secrets.get(k)?.id ?? k]) || v])) };
    }),
    browser: {
      ...next.browser,
      network: {
        ...next.browser.network,
        proxies: next.browser.network.proxies.map((p) => {
          const mine = p.password ? undefined : counterpart(local.browser.network.proxies, p);
          // 地址或账号换了就不是同一个代理，密码不能带过去
          return mine && mine.proxy === p.proxy && mine.username === p.username ? { ...p, password: mine.password } : p;
        }),
      },
    },
  };
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/** 覆盖会改掉的内容，逐项给用户确认；密码只说改了，不显示值。没有变化为空 */
export function describeChanges(local: AppConfig, next: AppConfig): string[] {
  const out: string[] = [];
  const show = (v: string) => (v ? (v.length > 30 ? `${v.slice(0, 30)}…` : v) : t('空', 'empty'));
  const names = (list: readonly Named[]) => list.map((x) => x.name || x.id).join(t('、', ', '));
  for (const v of next.variables) {
    const mine = counterpart(local.variables, v);
    if (!mine) out.push(t(`新增变量「${v.name}」`, `New variable "${v.name}"`));
    else if (mine.value !== v.value) {
      out.push(v.kind === 'secret' || mine.kind === 'secret'
        ? t(`变量「${v.name}」换成文件里的密码`, `Variable "${v.name}" takes the secret from the file`)
        : t(`变量「${v.name}」：${show(mine.value)} → ${show(v.value)}`, `Variable "${v.name}": ${show(mine.value)} → ${show(v.value)}`));
    }
  }
  const gone = local.variables.filter((v) => !counterpart(next.variables, v));
  if (gone.length) out.push(t(`去掉变量：${names(gone)}`, `Variables removed: ${names(gone)}`));
  const accounts = (c: AppConfig) => c.accounts.map((a) => ({ ...a, name: accountLabel(a, c.variables) }));
  const listed: [string, readonly Named[], readonly Named[]][] = [
    [t('账号', 'Accounts'), accounts(local), accounts(next)],
    [t('代理', 'Proxies'), local.browser.network.proxies, next.browser.network.proxies],
    [t('流程', 'Flows'), local.flows, next.flows],
    [t('脚本', 'Scripts'), local.scripts, next.scripts],
  ];
  for (const [label, a, b] of listed) if (!same(a, b)) out.push(t(`${label}：${names(a) || '无'} → ${names(b) || '无'}`, `${label}: ${names(a) || 'none'} → ${names(b) || 'none'}`));
  const proxyName = (c: AppConfig) => c.browser.network.proxies.find((p) => p.id === c.browser.network.activeProxyId)?.name || t('直连', 'direct');
  if (proxyName(local) !== proxyName(next)) out.push(t(`使用的代理：${proxyName(local)} → ${proxyName(next)}`, `Proxy in use: ${proxyName(local)} → ${proxyName(next)}`));
  const browser = (c: AppConfig) => ({ ...c.browser, network: { ...c.browser.network, proxies: [], activeProxyId: '' } });
  if (!same(browser(local), browser(next))) out.push(t('浏览器设置', 'Browser settings'));
  if (!same(local.packs, next.packs)) out.push(t('引用的包', 'Packs used'));
  const rest = (c: AppConfig) => ({ ...c, variables: 0, accounts: 0, flows: 0, scripts: 0, browser: 0, packs: 0, activeFlowId: 0, activeAccountId: 0 });
  if (!same(rest(local), rest(next))) out.push(t('组件、弹窗规则等其他设置', 'Components, popup rules and other settings'));
  return out;
}
