/**
 * 步骤、条件、目标的中文描述。界面与执行日志共用。
 */
import { DATA_OP_LABEL, type DataOp } from './data-match';
import type { AppConfig, Condition, Step, StepType, Target } from './types';

type Lookup = Pick<AppConfig, 'domComponents' | 'canvasRegions'> & Partial<Pick<AppConfig, 'scripts' | 'flows'>>;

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
  waitData: '等待数据更新',
  clearData: '清空数据',
  readText: '识别文字',
  scroll: '滚动',
  compute: '运行计算脚本',
  clickPlan: '执行点击计划',
  runFlow: '调用子流程',
};

/** 运行数据比较的描述：round.status 等于 open */
export function describeDataMatch(m: { key: string; path: string; op: DataOp; value: string }): string {
  const name = `${m.key || '（未填写）'}${m.path ? `.${m.path}` : ''}`;
  return `${name} ${DATA_OP_LABEL[m.op]}${m.op === 'exists' ? '' : ` ${m.value}`}`;
}

export const CONDITION_KIND_LABEL: Record<Condition['kind'], string> = {
  domVisible: 'DOM 可见',
  domText: 'DOM 文字 / 值 / 属性',
  domCount: 'DOM 个数',
  domState: 'DOM 状态',
  urlMatch: '网址匹配',
  canvasReady: 'Canvas 就绪',
  regionColor: 'Canvas 区域颜色',
  regionImage: 'Canvas 区域图像',
  regionText: 'Canvas 区域文字',
  data: '运行数据',
  script: '页面脚本为真',
};

export const OCR_MODE_LABEL = { digits: '数字', eng: '英文', chi_sim: '中文' } as const;

export const DOM_STATE_LABEL = { enabled: '可用', checked: '已勾选', editable: '可编辑', focused: '有焦点' } as const;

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
      const what = c.read === 'value' ? '的值' : c.read === 'attr' ? `的属性 ${c.attr || '（未填）'}` : ' 文本';
      return `${not}${domLabel(cfg, c.componentId)}${what}${op}「${c.pattern}」`;
    }
    case 'domCount':
      return `${not}${domLabel(cfg, c.componentId)} 个数${{ eq: '等于', gte: '至少', lte: '至多' }[c.op]} ${c.count}`;
    case 'domState':
      return `${not}${domLabel(cfg, c.componentId)} ${DOM_STATE_LABEL[c.state]}`;
    case 'urlMatch':
      return `${not}网址匹配 ${c.binding.pattern || '（任意）'}`;
    case 'canvasReady':
      return `${not}${regionLabel(cfg, c.regionId)} 画布就绪`;
    case 'regionImage':
      return `${not}画面里有 ${regionLabel(cfg, c.regionId)} 的图像`;
    case 'regionText': {
      const op = { equals: '等于', contains: '包含', regex: '匹配' }[c.matchMode];
      return `${not}${regionLabel(cfg, c.regionId)} 识别出的${OCR_MODE_LABEL[c.mode]}${op}「${c.pattern}」`;
    }
    case 'regionColor':
      return `${not}${regionLabel(cfg, c.regionId)} 颜色接近 ${c.color || '（未设置）'}（≥${Math.round(c.minRatio * 100)}%）`;
    case 'data':
      return `${not}数据 ${describeDataMatch(c)}`;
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
      return step.maxDurationMs > step.durationMs ? `随机延时 ${step.durationMs}–${step.maxDurationMs}ms` : `延时 ${step.durationMs}ms`;
    case 'scroll': {
      const where = step.containerId ? domLabel(cfg, step.containerId) : '页面';
      const dir = step.distance >= 0 ? `向下 ${step.distance}px` : `向上 ${-step.distance}px`;
      return step.until ? `滚动${where}${dir}，直到 ${describeCondition(cfg, step.until)}（最多 ${step.maxTimes} 次）` : `滚动${where}${dir}`;
    }
    case 'pressKey':
      return `按键 ${step.key}`;
    case 'screenshot':
      return '截图';
    case 'waitData': {
      const cond = step.op !== 'exists' || step.path ? `，且 ${describeDataMatch(step)}` : '';
      return `等待数据 ${step.key || '（未填写）'} 更新${cond}${step.consume ? '（取用后删除）' : ''}`;
    }
    case 'clearData':
      return step.key ? `清空数据 ${step.key}` : '清空全部运行数据';
    case 'readText':
      return `识别 ${regionLabel(cfg, step.regionId)} 的${OCR_MODE_LABEL[step.mode]} → ${step.saveAs || '（未填写数据名）'}`;
    case 'compute': {
      if (!step.scriptId) return '运行计算脚本（未选择）';
      const name = cfg.scripts?.find((s) => s.id === step.scriptId)?.name || '已删除';
      return `运行计算脚本「${name}」${step.saveAs ? ` → ${step.saveAs}` : ''}`;
    }
    case 'clickPlan':
      return `执行点击计划 ${step.key || '（未填写）'}${step.path ? `.${step.path}` : ''}`;
    case 'injectScript': {
      if (!step.scriptId) return '注入脚本（未选择）';
      return `注入脚本「${cfg.scripts?.find((s) => s.id === step.scriptId)?.name || '已删除'}」`;
    }
    case 'runFlow': {
      if (!step.flowId) return '调用子流程（未选择）';
      return `调用子流程「${cfg.flows?.find((f) => f.id === step.flowId)?.name || '已删除'}」`;
    }
  }
}
