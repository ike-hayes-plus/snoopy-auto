/**
 * 包的合成：方案原始配置 + 引用的包 → 有效配置与问题清单。主进程与界面共用，纯函数，不抛错。
 *
 * - 包里条目的 id 加前缀「包id:」（变量、脚本、组件、区域、弹窗规则、流程、步骤、失效规则）；
 *   包内不带前缀的引用指本包条目，改写为带前缀；带前缀的指其他包，那个包必须列在 requires 里。
 * - 包里的 iframe 路径（组件、区域、脚本条件、页面绑定、立即执行的脚本、滚动）前面加上方案为该包设的入口框架；
 *   入口框架不为空时，包里“仅顶层页面”的加载前脚本改为注入所有 iframe，包里的流程不能用打开网址步骤。
 * - 变量：合并后的变量用包里带前缀的 id；方案里与包变量同名的变量只提供取值。
 * - 按名称查找的东西（库名、组件名、数据集名）跨来源同名时列为问题，用到时仍按原规则报错。
 * - 没有引用包时原样返回方案配置（同一个对象）。
 */
import semver from 'semver';
import { t } from './i18n';
import { ResearchSchema, type Research } from './research';
import { walk } from './schema-walk';
import {
  CanvasRegionSchema,
  DomComponentSchema,
  FlowSchema,
  PopupRuleSchema,
  UserScriptSchema,
  AppConfigSchema,
  type AppConfig,
  type Flow,
  type Pack,
  type PackInfo,
  type RefKind,
  type Variable,
} from './types';

export interface PackIssue {
  /** error：运行时会出错（运行前校验拦下）；warn：提示 */
  level: 'error' | 'warn';
  message: string;
  /** 只与某个流程有关的问题：只在运行这个流程（或它调用的流程）时拦下 */
  flowId?: string;
}

/** 被引用且存在的包，以及方案为它设的入口框架 */
export interface UsedPack extends PackInfo {
  framePath: string[];
}

export interface Composition {
  config: AppConfig;
  issues: PackIssue[];
  packs: UsedPack[];
}

/** 最多嵌套的流程层数（含最外层） */
export const MAX_FLOW_DEPTH = 3;

/** 条目 id 所属的包；方案自己的条目为 null */
export function packOf(id: string): string | null {
  const i = id.indexOf(':');
  return i > 0 ? id.slice(0, i) : null;
}

export const prefixed = (packId: string, id: string) => `${packId}:${id}`;
/** 包里写的 id：不带前缀的指本包的 */
export const refIn = (packId: string, id: string) => (packOf(id) ? id : prefixed(packId, id));

const packName = (p: Pack) => p.name || p.id;

export function composeConfig(scheme: AppConfig, available: readonly PackInfo[]): Composition {
  if (!scheme.packs.length) return { config: scheme, issues: [], packs: [] };
  const issues: PackIssue[] = [];
  const byId = new Map(available.map((p) => [p.pack.id, p]));
  const used: UsedPack[] = [];
  for (const ref of scheme.packs) {
    const info = byId.get(ref.id);
    if (!info) issues.push({ level: 'error', message: t(`引用的包「${ref.id}」不存在`, `Referenced pack "${ref.id}" does not exist`) });
    else if (used.some((u) => u.pack.id === ref.id)) issues.push({ level: 'warn', message: t(`包「${packName(info.pack)}」重复引用，只算一次`, `Pack "${packName(info.pack)}" is referenced more than once; counted once`) });
    else used.push({ ...info, framePath: ref.framePath });
  }
  const referenced = new Set(used.map((u) => u.pack.id));
  for (const { pack } of used) {
    for (const [r, range] of Object.entries(pack.requires)) {
      const dep = byId.get(r)?.pack;
      if (!referenced.has(r)) issues.push({ level: 'error', message: t(`包「${packName(pack)}」需要包「${dep ? packName(dep) : r}」，方案没有引用它`, `Pack "${packName(pack)}" requires pack "${dep ? packName(dep) : r}", which the scheme doesn't reference`) });
      else if (dep && !semver.satisfies(dep.version, range)) {
        issues.push({ level: 'error', message: t(`包「${packName(pack)}」需要包「${packName(dep)}」${range}，本机的是 ${dep.version}`, `Pack "${packName(pack)}" requires pack "${packName(dep)}" ${range}; installed version is ${dep.version}`) });
      }
    }
  }
  checkSchemeIds(scheme, referenced, issues);

  const parts = used.map((u) => transformPack(u, issues));
  const variables = mergeVariables(scheme.variables, used, parts, issues);
  // 包声明了与方案里“各账号各填”的变量同名的变量：账号里填的值也给包变量
  const alias = variables.flatMap((v) => {
    const own = v.perAccount && packOf(v.id) ? scheme.variables.find((s) => s.name.trim() === v.name.trim()) : undefined;
    return own ? [[v.id, own.id] as const] : [];
  });
  const config: AppConfig = {
    ...scheme,
    variables,
    accounts: alias.length ? scheme.accounts.map((a) => ({ ...a, values: { ...Object.fromEntries(alias.flatMap(([id, own]) => (a.values[own] ? [[id, a.values[own]]] : []))), ...a.values } })) : scheme.accounts,
    scripts: [...scheme.scripts, ...parts.flatMap((p) => p.scripts)],
    domComponents: [...scheme.domComponents, ...parts.flatMap((p) => p.domComponents)],
    canvasRegions: [...scheme.canvasRegions, ...parts.flatMap((p) => p.canvasRegions)],
    popup: { ...scheme.popup, rules: [...scheme.popup.rules, ...parts.flatMap((p) => p.popupRules)] },
    flows: [...scheme.flows, ...parts.flatMap((p) => p.flows)],
  };
  checkNames(scheme, used, issues);
  return { config, issues, packs: used };
}

/** 方案自己的条目不能用「被引用的包id:」开头的 id，否则会和包里的条目混淆 */
function checkSchemeIds(scheme: AppConfig, referenced: Set<string>, issues: PackIssue[]): void {
  const items: { id: string; label: string }[] = [
    ...scheme.variables.map((v) => ({ id: v.id, label: t(`变量「${v.name}」`, `variable "${v.name}"`) })),
    ...scheme.scripts.map((s) => ({ id: s.id, label: t(`脚本「${s.name}」`, `script "${s.name}"`) })),
    ...scheme.domComponents.map((c) => ({ id: c.id, label: t(`组件「${c.name}」`, `component "${c.name}"`) })),
    ...scheme.canvasRegions.map((r) => ({ id: r.id, label: t(`区域「${r.name}」`, `region "${r.name}"`) })),
    ...scheme.popup.rules.map((r) => ({ id: r.id, label: t(`弹窗规则「${r.name}」`, `popup rule "${r.name}"`) })),
    ...scheme.flows.flatMap((f) => [
      { id: f.id, label: t(`流程「${f.name}」`, `flow "${f.name}"`) },
      ...f.steps.map((s) => ({ id: s.id, label: t(`流程「${f.name}」的步骤`, `step in flow "${f.name}"`) })),
      ...f.unattended.rules.map((r) => ({ id: r.id, label: t(`流程「${f.name}」的失效规则`, `recovery rule in flow "${f.name}"`) })),
    ]),
  ];
  for (const item of items) {
    const p = packOf(item.id);
    if (p && referenced.has(p)) issues.push({ level: 'error', message: t(`方案的${item.label} id「${item.id}」以「${p}:」开头，会和包里的条目混淆`, `The id "${item.id}" of scheme ${item.label} starts with "${p}:" and would be confused with items from the pack`) });
  }
}

type Part = Pick<Pack, 'variables' | 'scripts' | 'domComponents' | 'canvasRegions' | 'popupRules' | 'flows'>;

/** 包里的条目：id 加前缀、包内引用改写、入口框架 */
function transformPack(used: UsedPack, issues: PackIssue[]): Part {
  const { pack, framePath: entry } = used;
  const own = (id: string) => prefixed(pack.id, id);
  const reported = new Set<string>();
  const visitor = {
    ref: (_kind: RefKind, id: string) => {
      const p = packOf(id);
      if (!p) return own(id);
      if (p !== pack.id && !Object.hasOwn(pack.requires, p) && !reported.has(p)) {
        reported.add(p);
        issues.push({ level: 'error', message: t(`包「${packName(pack)}」引用了包「${p}」的条目，但没有在 requires 里声明`, `Pack "${packName(pack)}" references items from pack "${p}" but doesn't declare it in requires`) });
      }
      return id;
    },
    frame: entry.length ? (path: string[]) => [...entry, ...path] : undefined,
  };
  const flows = pack.flows.map((f): Flow => {
    const flow = walk(FlowSchema, f, visitor);
    if (entry.length && flow.steps.some((s) => s.type === 'navigate')) {
      issues.push({ level: 'error', flowId: own(f.id), message: t(`包「${packName(pack)}」的流程「${f.name}」用了打开网址步骤；入口框架不为空时，打开网址会离开平台页面`, `Flow "${f.name}" in pack "${packName(pack)}" uses an Open page step; with an entry frame set, opening a URL would leave the platform page`) });
    }
    return {
      ...flow,
      id: own(f.id),
      steps: flow.steps.map((s) => ({ ...s, id: own(s.id) })),
      unattended: { ...flow.unattended, rules: flow.unattended.rules.map((r) => ({ ...r, id: own(r.id) })) },
    };
  });
  return {
    variables: pack.variables.map((v) => ({ ...v, id: own(v.id) })),
    scripts: pack.scripts.map((s) => {
      const script = walk(UserScriptSchema, s, visitor);
      // 入口框架不为空时，加载前脚本要进 iframe 才能看到游戏页面（脚本自己按网址判断是否生效）
      const scope = entry.length && script.timing === 'beforeLoad' ? 'all' : script.scope;
      return { ...script, id: own(s.id), scope };
    }),
    domComponents: pack.domComponents.map((c) => ({ ...walk(DomComponentSchema, c, visitor), id: own(c.id) })),
    canvasRegions: pack.canvasRegions.map((r) => ({ ...walk(CanvasRegionSchema, r, visitor), id: own(r.id) })),
    popupRules: pack.popupRules.map((r) => ({ ...walk(PopupRuleSchema, r, visitor), id: own(r.id) })),
    flows,
  };
}

/** 方案变量在前；包变量用带前缀的 id，取值优先用方案里的同名变量 */
function mergeVariables(schemeVars: readonly Variable[], used: readonly UsedPack[], parts: readonly Part[], issues: PackIssue[]): Variable[] {
  const declared = new Map<string, string>();
  parts.forEach((part, i) => {
    for (const v of part.variables) {
      const name = v.name.trim();
      if (!name) continue;
      const other = declared.get(name);
      if (other && other !== used[i]!.pack.id) issues.push({ level: 'error', message: t(`包「${other}」和包「${used[i]!.pack.id}」都声明了变量「${name}」`, `Packs "${other}" and "${used[i]!.pack.id}" both declare variable "${name}"`) });
      else declared.set(name, used[i]!.pack.id);
    }
  });
  const schemeByName = new Map<string, Variable>();
  for (const v of schemeVars) if (!schemeByName.has(v.name.trim())) schemeByName.set(v.name.trim(), v);
  const packVars = parts.flatMap((part, i) =>
    part.variables.map((v) => {
      const own = schemeByName.get(v.name.trim());
      if (!own && !v.value && !v.multiple && v.name.trim()) issues.push({ level: 'warn', message: t(`包「${packName(used[i]!.pack)}」的变量「${v.name}」还没有设置值`, `Variable "${v.name}" of pack "${packName(used[i]!.pack)}" has no value yet`) });
      return own ? { ...v, value: own.value, ...(own.perAccount && { perAccount: true }) } : v;
    }),
  );
  return [...schemeVars.filter((v) => !declared.has(v.name.trim())), ...packVars];
}

/** 跨来源同名：库名、组件与区域名（点击计划按名称找）、包的数据集名 */
function checkNames(scheme: AppConfig, used: readonly UsedPack[], issues: PackIssue[]): void {
  const sources: { label: string; libs: string[]; parts: string[]; datasets: string[] }[] = [
    {
      label: t('方案', 'the scheme'),
      libs: scheme.scripts.filter((s) => s.timing === 'library').map((s) => s.name.trim()),
      parts: [...scheme.domComponents, ...scheme.canvasRegions].map((c) => c.name.trim()),
      datasets: [],
    },
    ...used.map(({ pack }) => ({
      label: t(`包「${packName(pack)}」`, `pack "${packName(pack)}"`),
      libs: pack.scripts.filter((s) => s.timing === 'library').map((s) => s.name.trim()),
      parts: [...pack.domComponents, ...pack.canvasRegions].map((c) => c.name.trim()),
      datasets: pack.datasets,
    })),
  ];
  const clash = (what: string, pick: (s: (typeof sources)[number]) => string[], level: PackIssue['level']) => {
    const owner = new Map<string, string>();
    for (const src of sources) {
      for (const name of new Set(pick(src).filter(Boolean))) {
        const prev = owner.get(name);
        if (prev) issues.push({ level, message: t(`${prev}和${src.label}都有名为「${name}」的${what}`, `${prev.charAt(0).toUpperCase()}${prev.slice(1)} and ${src.label} both have a ${what} named "${name}"`) });
        else owner.set(name, src.label);
      }
    }
  };
  clash(t('库', 'library'), (s) => s.libs, 'warn');
  clash(t('组件或区域', 'component or region'), (s) => s.parts, 'warn');
  clash(t('数据集', 'dataset'), (s) => s.datasets, 'error');
}

/** 引用的包里声明的分析模式（取第一个），脚本引用已加上包前缀 */
export function researchOf(packs: readonly Pick<UsedPack, 'pack'>[]): Research | null {
  const pack = packs.find((u) => u.pack.research)?.pack;
  return pack ? walk(ResearchSchema, pack.research!, { ref: (_kind, id) => (id ? refIn(pack.id, id) : id) }) : null;
}

/** 某个数据集归哪个被引用的包所有（名称 → 包 id） */
export function datasetOwners(packs: readonly UsedPack[]): Map<string, string> {
  const owners = new Map<string, string>();
  for (const { pack } of packs) for (const name of pack.datasets) if (!owners.has(name)) owners.set(name, pack.id);
  return owners;
}

export interface CallTree {
  /** 会执行到的流程 id（含最外层） */
  flowIds: string[];
  /** 循环调用、嵌套过深、调用的流程不存在 */
  error?: string;
}

/** 从 rootId 出发，沿“调用子流程”步骤展开，检查循环与层数 */
export function callTree(config: AppConfig, rootId: string): CallTree {
  const byId = new Map(config.flows.map((f) => [f.id, f]));
  const seen = new Set<string>();
  const name = (id: string) => byId.get(id)?.name || id;
  const visit = (id: string, chain: string[]): string | undefined => {
    if (chain.includes(id)) return t(`流程循环调用：${[...chain, id].map(name).join(' → ')}`, `Circular flow call: ${[...chain, id].map(name).join(' → ')}`);
    if (chain.length >= MAX_FLOW_DEPTH) return t(`流程嵌套超过 ${MAX_FLOW_DEPTH} 层：${[...chain, id].map(name).join(' → ')}`, `Flows nested more than ${MAX_FLOW_DEPTH} levels deep: ${[...chain, id].map(name).join(' → ')}`);
    const flow = byId.get(id);
    if (!flow) return t(`调用的流程不存在（${id}）`, `Called flow does not exist (${id})`);
    seen.add(id);
    for (const s of flow.steps) {
      if (s.type !== 'runFlow' || !s.enabled) continue;
      if (!s.flowId) return t(`流程「${name(id)}」里的“调用子流程”步骤没有选择流程`, `A "Call sub-flow" step in flow "${name(id)}" has no flow selected`);
      const err = visit(s.flowId, [...chain, id]);
      if (err) return err;
    }
    return undefined;
  };
  const error = visit(rootId, []);
  return { flowIds: [...seen], error };
}

/** 运行某个流程前要拦下的问题：与流程无关的 error，以及会执行到的流程上的 error */
export function blockingIssues(comp: Pick<Composition, 'issues'>, flowIds: readonly string[]): PackIssue[] {
  return comp.issues.filter((i) => i.level === 'error' && (!i.flowId || flowIds.includes(i.flowId)));
}

/**
 * 方案里对某个包条目的引用改指另一个包（“复制为本地包”后改用副本）：引用字段、账号的变量覆盖、选中的流程、包引用本身
 */
export function retargetPack(config: AppConfig, from: string, to: string): AppConfig {
  const move = (id: string) => (packOf(id) === from ? prefixed(to, id.slice(from.length + 1)) : id);
  const next = walk(AppConfigSchema, config, { ref: (_k, id) => move(id) });
  return {
    ...next,
    packs: next.packs.map((p) => (p.id === from ? { ...p, id: to } : p)),
    accounts: next.accounts.map((a) => ({ ...a, values: Object.fromEntries(Object.entries(a.values).map(([k, v]) => [move(k), v])) })),
    activeFlowId: next.activeFlowId && move(next.activeFlowId),
  };
}

/** 包的内容当作方案配置来编辑（界面复用方案的编辑器）；requires 作为引用的包 */
export function packToConfig(pack: Pack, base: AppConfig): AppConfig {
  return {
    ...base,
    variables: pack.variables,
    scripts: pack.scripts,
    domComponents: pack.domComponents,
    canvasRegions: pack.canvasRegions,
    popup: { ...base.popup, rules: pack.popupRules },
    flows: pack.flows,
    accounts: [],
    activeAccountId: undefined,
    activeFlowId: pack.flows.some((f) => f.id === base.activeFlowId) ? base.activeFlowId : pack.flows[0]?.id,
    packs: Object.keys(pack.requires).map((id) => ({ id, framePath: [] })),
  };
}

/** 编辑后的配置写回包（只取包有的部分）；界面里新加的依赖不限版本，原有的保留版本范围 */
export function configToPack(config: AppConfig, pack: Pack): Pack {
  return {
    ...pack,
    variables: config.variables,
    scripts: config.scripts,
    domComponents: config.domComponents,
    canvasRegions: config.canvasRegions,
    popupRules: config.popup.rules,
    flows: config.flows,
    requires: Object.fromEntries(config.packs.map((p) => [p.id, pack.requires[p.id] ?? '*'])),
  };
}
