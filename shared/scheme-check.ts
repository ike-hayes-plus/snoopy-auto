/**
 * 检查方案文件（不打开浏览器）：格式之外，再查合成包后的问题、引用是否存在、子流程调用关系、组件有没有选择器。
 * 校验命令（electron/cli.ts）用它；让 AI 工具生成方案后先跑一遍。
 *
 * 引用字段按 schema 上的 meta.ref 遍历（shared/schema-walk），不手写字段清单。
 */
import { callTree, composeConfig } from './packs';
import { walk } from './schema-walk';
import type { SchemeFileData } from './scheme-file';
import { AppConfigSchema, FlowSchema, PopupRuleSchema, StepSchema, type AppConfig, type Pack, type RefKind } from './types';

export interface CheckIssue {
  level: 'error' | 'warn';
  /** 在哪：如「流程「登录」第 2 步」 */
  where: string;
  message: string;
}

const KIND_NAME: Record<RefKind, string> = { component: 'DOM 组件', region: 'Canvas 区域', script: '脚本', flow: '流程', step: '步骤' };

/** 合成后的配置里，引用指向不存在的条目 */
export function checkReferences(config: AppConfig): CheckIssue[] {
  const issues: CheckIssue[] = [];
  const ids: Record<Exclude<RefKind, 'step'>, Set<string>> = {
    component: new Set(config.domComponents.map((c) => c.id)),
    region: new Set(config.canvasRegions.map((r) => r.id)),
    script: new Set(config.scripts.map((s) => s.id)),
    flow: new Set(config.flows.map((f) => f.id)),
  };
  const visit = (where: string, steps: Set<string> | null) => (kind: RefKind, id: string) => {
    const known = kind === 'step' ? steps : ids[kind];
    if (known && !known.has(id)) issues.push({ level: 'error', where, message: `引用的${KIND_NAME[kind]}不存在（${id}）` });
    return id;
  };
  for (const flow of config.flows) {
    const name = `流程「${flow.name || flow.id}」`;
    const steps = new Set(flow.steps.map((s) => s.id));
    flow.steps.forEach((s, i) => walk(StepSchema, s, { ref: visit(`${name}第 ${i + 1} 步`, steps) }));
    walk(FlowSchema, { ...flow, steps: [] }, { ref: visit(name, steps) });
  }
  for (const rule of config.popup.rules) walk(PopupRuleSchema, rule, { ref: visit(`弹窗规则「${rule.name || rule.id}」`, null) });
  walk(AppConfigSchema, { ...config, flows: [], popup: { ...config.popup, rules: [] } }, { ref: visit('方案设置', null) });
  return issues;
}

/** 合成后的配置里，组件与区域缺选择器、启用的步骤没有选择对象 */
function checkCompleteness(config: AppConfig): CheckIssue[] {
  const issues: CheckIssue[] = [];
  for (const c of config.domComponents) {
    if (!c.selector.trim()) issues.push({ level: 'warn', where: `DOM 组件「${c.name || c.id}」`, message: '没有选择器，运行到它时会失败（需要在页面上采集或填写）' });
  }
  for (const r of config.canvasRegions) {
    if (!r.canvasSelector.trim()) issues.push({ level: 'warn', where: `Canvas 区域「${r.name || r.id}」`, message: '没有宿主 canvas 选择器' });
  }
  for (const flow of config.flows) {
    flow.steps.forEach((s, i) => {
      if (!s.enabled) return;
      // 空引用 walk 不回调，这里按字段名查（containerId 可空，不算）
      const empty = Object.entries(s).filter(([k, v]) => ['componentId', 'regionId', 'scriptId', 'flowId'].includes(k) && v === '');
      const target = 'target' in s ? (s.target as { componentId?: string; regionId?: string }) : null;
      if (empty.length || (target && (target.componentId ?? target.regionId) === '')) {
        issues.push({ level: 'warn', where: `流程「${flow.name || flow.id}」第 ${i + 1} 步`, message: '没有选择要操作的对象' });
      }
    });
  }
  return issues;
}

/** 检查一份方案文件；local 为本机已有、方案文件没带的包 */
export function checkScheme(file: SchemeFileData, local: readonly Pack[] = []): CheckIssue[] {
  const packs = [...file.packs, ...local.filter((p) => !file.packs.some((q) => q.id === p.id))];
  const comp = composeConfig(
    file.config,
    packs.map((pack) => ({ pack, revision: 1 })),
  );
  const issues: CheckIssue[] = comp.issues.map((i) => ({
    level: i.level,
    where: i.flowId ? `流程「${comp.config.flows.find((f) => f.id === i.flowId)?.name || i.flowId}」` : '包',
    message: i.message,
  }));
  for (const flow of file.config.flows) {
    const tree = callTree(comp.config, flow.id);
    if (tree.error) issues.push({ level: 'error', where: `流程「${flow.name || flow.id}」`, message: tree.error });
  }
  issues.push(...checkReferences(comp.config), ...checkCompleteness(comp.config));
  // 同一处同一说明只报一次（合成问题与引用检查可能重复）
  const seen = new Set<string>();
  return issues.filter((i) => {
    const key = `${i.level}|${i.where}|${i.message}`;
    return !seen.has(key) && (seen.add(key), true);
  });
}
