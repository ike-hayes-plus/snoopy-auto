/**
 * 步骤、条件、目标的中文描述。界面与执行日志共用。
 */
import type { AppConfig, Condition, Step, StepType, Target } from './types';

type Lookup = Pick<AppConfig, 'domComponents' | 'canvasRegions'> & Partial<Pick<AppConfig, 'scripts'>>;

export const STEP_TYPE_LABEL: Record<StepType, string> = {
  navigate: '打开网页',
  click: '点击',
  input: '输入',
  wait: '等待条件',
  assert: '断言',
  sleep: '延时',
  pressKey: '按键',
  screenshot: '截图',
  injectScript: '注入脚本',
};

export const CONDITION_KIND_LABEL: Record<Condition['kind'], string> = {
  domVisible: 'DOM 可见',
  domText: 'DOM 文本',
  urlMatch: '网址匹配',
  canvasReady: 'Canvas 就绪',
  regionColor: 'Canvas 区域颜色',
  script: '页面脚本为真',
};

export function domLabel(cfg: Lookup, id: string): string {
  if (!id) return '（未选择 DOM）';
  return `DOM「${cfg.domComponents.find((x) => x.id === id)?.name || '已删除'}」`;
}

export function regionLabel(cfg: Lookup, id: string): string {
  if (!id) return '（未选择区域）';
  return `Canvas「${cfg.canvasRegions.find((x) => x.id === id)?.name || '已删除'}」`;
}

export function targetLabel(cfg: Lookup, t: Target): string {
  return t.kind === 'dom' ? domLabel(cfg, t.componentId) : regionLabel(cfg, t.regionId);
}

export function describeCondition(cfg: Lookup, c: Condition): string {
  const not = c.negate ? '非 ' : '';
  switch (c.kind) {
    case 'domVisible':
      return `${not}${domLabel(cfg, c.componentId)} 可见`;
    case 'domText': {
      const op = { equals: '等于', contains: '包含', regex: '匹配' }[c.matchMode];
      return `${not}${domLabel(cfg, c.componentId)} 文本${op}「${c.pattern}」`;
    }
    case 'urlMatch':
      return `${not}网址匹配 ${c.binding.pattern || '（任意）'}`;
    case 'canvasReady':
      return `${not}${regionLabel(cfg, c.regionId)} 画布就绪`;
    case 'regionColor':
      return `${not}${regionLabel(cfg, c.regionId)} 颜色接近 ${c.color || '（未设置）'}（≥${Math.round(c.minRatio * 100)}%）`;
    case 'script':
      return `${not}脚本 ${c.expression || '（空）'}`;
  }
}

export function describeStep(cfg: Lookup, step: Step): string {
  switch (step.type) {
    case 'navigate':
      return `打开网页 ${step.url}`;
    case 'click':
      return `点击 ${targetLabel(cfg, step.target)}`;
    case 'input':
      return `输入到 ${domLabel(cfg, step.componentId)}`;
    case 'wait':
      return `等待 ${describeCondition(cfg, step.condition)}`;
    case 'assert':
      return `断言 ${describeCondition(cfg, step.condition)}`;
    case 'sleep':
      return `延时 ${step.durationMs}ms`;
    case 'pressKey':
      return `按键 ${step.key}`;
    case 'screenshot':
      return '截图';
    case 'injectScript': {
      if (!step.scriptId) return '注入脚本（未选择）';
      return `注入脚本「${cfg.scripts?.find((s) => s.id === step.scriptId)?.name || '已删除'}」`;
    }
  }
}
