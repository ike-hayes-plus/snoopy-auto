/**
 * 检查方案文件（不打开浏览器）：格式之外，再查合成包后的问题、引用是否存在、子流程调用关系、组件有没有选择器。
 * 校验命令（core/cli.ts）用它；让 AI 工具生成方案后先跑一遍。
 *
 * 引用字段按 schema 上的 meta.ref 遍历（shared/schema-walk），不手写字段清单。
 */
import { callTree, composeConfig } from './packs';
import { t } from './i18n';
import { walk } from './schema-walk';
import type { SchemeFileData } from './scheme-file';
import { AppConfigSchema, FlowSchema, PopupRuleSchema, StepSchema, type AppConfig, type Pack, type RefKind } from './types';

export interface CheckIssue {
  level: 'error' | 'warn';
  /** 在哪：如「流程「登录」第 2 步」 */
  where: string;
  message: string;
}

function kindName(): Record<RefKind, string> {
  return { component: t('DOM 组件', 'DOM component'), region: t('Canvas 区域', 'Canvas region'), script: t('脚本', 'script'), flow: t('流程', 'flow'), step: t('步骤', 'step') };
}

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
    if (known && !known.has(id)) issues.push({ level: 'error', where, message: t(`引用的${kindName()[kind]}不存在（${id}）`, `Referenced ${kindName()[kind]} does not exist (${id})`) });
    return id;
  };
  for (const flow of config.flows) {
    const name = t(`流程「${flow.name || flow.id}」`, `Flow "${flow.name || flow.id}"`);
    const steps = new Set(flow.steps.map((s) => s.id));
    flow.steps.forEach((s, i) => walk(StepSchema, s, { ref: visit(t(`${name}第 ${i + 1} 步`, `${name}, step ${i + 1}`), steps) }));
    walk(FlowSchema, { ...flow, steps: [] }, { ref: visit(name, steps) });
  }
  for (const rule of config.popup.rules) walk(PopupRuleSchema, rule, { ref: visit(t(`弹窗规则「${rule.name || rule.id}」`, `Popup rule "${rule.name || rule.id}"`), null) });
  walk(AppConfigSchema, { ...config, flows: [], popup: { ...config.popup, rules: [] } }, { ref: visit(t('方案设置', 'Scheme settings'), null) });
  return issues;
}

/** 合成后的配置里，组件与区域缺选择器、启用的步骤没有选择对象 */
function checkCompleteness(config: AppConfig): CheckIssue[] {
  const issues: CheckIssue[] = [];
  for (const c of config.domComponents) {
    if (!c.selector.trim()) issues.push({ level: 'warn', where: t(`DOM 组件「${c.name || c.id}」`, `DOM component "${c.name || c.id}"`), message: t('没有选择器，运行到它时会失败（需要在页面上采集或填写）', 'No selector; it will fail when reached (pick it on the page or fill it in)') });
  }
  for (const r of config.canvasRegions) {
    if (!r.canvasSelector.trim()) issues.push({ level: 'warn', where: t(`Canvas 区域「${r.name || r.id}」`, `Canvas region "${r.name || r.id}"`), message: t('没有宿主 canvas 选择器', 'No host canvas selector') });
  }
  for (const flow of config.flows) {
    flow.steps.forEach((s, i) => {
      if (!s.enabled) return;
      const where = t(`流程「${flow.name || flow.id}」第 ${i + 1} 步`, `Flow "${flow.name || flow.id}", step ${i + 1}`);
      // 空引用 walk 不回调，这里按字段名查（containerId 可空，不算）
      const empty = Object.entries(s).filter(([k, v]) => ['componentId', 'regionId', 'scriptId', 'flowId'].includes(k) && v === '');
      const target = 'target' in s ? (s.target as { componentId?: string; regionId?: string }) : null;
      if (empty.length || (target && (target.componentId ?? target.regionId) === '')) {
        issues.push({ level: 'warn', where, message: t('没有选择要操作的对象', 'No target selected') });
      }
      if (s.type === 'select' && !s.option.trim()) issues.push({ level: 'warn', where, message: t('没有填写要选的选项', 'No option filled in') });
      if (s.type === 'upload' && !s.files.trim()) issues.push({ level: 'warn', where, message: t('没有选择要上传的文件', 'No file chosen to upload') });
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
    where: i.flowId
      ? t(`流程「${comp.config.flows.find((f) => f.id === i.flowId)?.name || i.flowId}」`, `Flow "${comp.config.flows.find((f) => f.id === i.flowId)?.name || i.flowId}"`)
      : t('包', 'Packs'),
    message: i.message,
  }));
  for (const flow of file.config.flows) {
    const tree = callTree(comp.config, flow.id);
    if (tree.error) issues.push({ level: 'error', where: t(`流程「${flow.name || flow.id}」`, `Flow "${flow.name || flow.id}"`), message: tree.error });
  }
  issues.push(...checkReferences(comp.config), ...checkCompleteness(comp.config));
  // 同一处同一说明只报一次（合成问题与引用检查可能重复）
  const seen = new Set<string>();
  return issues.filter((i) => {
    const key = `${i.level}|${i.where}|${i.message}`;
    return !seen.has(key) && (seen.add(key), true);
  });
}
