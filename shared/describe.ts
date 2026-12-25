/**
 * 步骤、条件、目标的文字描述。界面与执行日志共用。
 */
import { dataOpLabel, type DataOp } from './data-match';
import { t } from './i18n';
import type { AppConfig, Condition, Step, StepType, Target } from './types';

type Lookup = Pick<AppConfig, 'domComponents' | 'canvasRegions'> & Partial<Pick<AppConfig, 'scripts' | 'flows'>>;

export function stepTypeLabel(): Record<StepType, string> {
  return {
    navigate: t('打开网页', 'Open page'),
    click: t('点击', 'Click'),
    input: t('输入', 'Input'),
    select: t('下拉选择', 'Select option'),
    upload: t('上传文件', 'Upload file'),
    wait: t('等待条件', 'Wait for condition'),
    assert: t('断言', 'Assert'),
    sleep: t('延时', 'Delay'),
    pressKey: t('按键', 'Press key'),
    screenshot: t('截图', 'Screenshot'),
    injectScript: t('注入脚本', 'Inject script'),
    waitData: t('等待数据更新', 'Wait for data update'),
    clearData: t('清空数据', 'Clear data'),
    readText: t('识别文字', 'Read text (OCR)'),
    scroll: t('滚动', 'Scroll'),
    compute: t('运行计算脚本', 'Run compute script'),
    clickPlan: t('执行点击计划', 'Run click plan'),
    runFlow: t('调用子流程', 'Call sub-flow'),
  };
}

/** 运行数据比较的描述：round.status 等于 open */
export function describeDataMatch(m: { key: string; path: string; op: DataOp; value: string }): string {
  const name = `${m.key || t('（未填写）', '(not set)')}${m.path ? `.${m.path}` : ''}`;
  return `${name} ${dataOpLabel()[m.op]}${m.op === 'exists' ? '' : ` ${m.value}`}`;
}

export function conditionKindLabel(): Record<Condition['kind'], string> {
  return {
    domVisible: t('DOM 可见', 'DOM visible'),
    domText: t('DOM 文字 / 值 / 属性', 'DOM text / value / attribute'),
    domCount: t('DOM 个数', 'DOM count'),
    domState: t('DOM 状态', 'DOM state'),
    urlMatch: t('网址匹配', 'URL match'),
    canvasReady: t('Canvas 就绪', 'Canvas ready'),
    regionColor: t('Canvas 区域颜色', 'Canvas region color'),
    regionImage: t('Canvas 区域图像', 'Canvas region image'),
    regionText: t('Canvas 区域文字', 'Canvas region text'),
    data: t('运行数据', 'Runtime data'),
    script: t('页面脚本为真', 'Page script is true'),
  };
}

export function ocrModeLabel() {
  return { digits: t('数字', 'digits'), eng: t('英文', 'English text'), chi_sim: t('中文', 'Chinese text') } as const;
}

export function domStateLabel() {
  return {
    enabled: t('可用', 'enabled'),
    checked: t('已勾选', 'checked'),
    editable: t('可编辑', 'editable'),
    focused: t('有焦点', 'focused'),
  } as const;
}

export function domLabel(cfg: Lookup, id: string): string {
  if (!id) return t('（未选择 DOM）', '(no DOM selected)');
  const name = cfg.domComponents.find((x) => x.id === id)?.name || t('已删除', 'deleted');
  return t(`DOM「${name}」`, `DOM "${name}"`);
}

export function regionLabel(cfg: Lookup, id: string): string {
  if (!id) return t('（未选择区域）', '(no region selected)');
  const name = cfg.canvasRegions.find((x) => x.id === id)?.name || t('已删除', 'deleted');
  return t(`Canvas「${name}」`, `Canvas "${name}"`);
}

export function targetLabel(cfg: Lookup, target: Target): string {
  return target.kind === 'dom' ? domLabel(cfg, target.componentId) : regionLabel(cfg, target.regionId);
}

function matchOp(mode: 'equals' | 'contains' | 'regex'): string {
  return { equals: t('等于', 'equals'), contains: t('包含', 'contains'), regex: t('匹配', 'matches') }[mode];
}

export function describeCondition(cfg: Lookup, c: Condition): string {
  const not = c.negate ? t('非 ', 'not ') : '';
  switch (c.kind) {
    case 'domVisible':
      return t(`${not}${domLabel(cfg, c.componentId)} 可见`, `${not}${domLabel(cfg, c.componentId)} visible`);
    case 'domText': {
      const op = matchOp(c.matchMode);
      const dom = domLabel(cfg, c.componentId);
      const attr = c.attr || t('（未填）', '(not set)');
      const what = c.read === 'value' ? t('的值', ' value') : c.read === 'attr' ? t(`的属性 ${attr}`, ` attribute ${attr}`) : t(' 文本', ' text');
      return t(`${not}${dom}${what}${op}「${c.pattern}」`, `${not}${dom}${what} ${op} "${c.pattern}"`);
    }
    case 'domCount': {
      const op = { eq: t('等于', 'equals'), gte: t('至少', 'is at least'), lte: t('至多', 'is at most') }[c.op];
      const dom = domLabel(cfg, c.componentId);
      return t(`${not}${dom} 个数${op} ${c.count}`, `${not}${dom} count ${op} ${c.count}`);
    }
    case 'domState':
      return `${not}${domLabel(cfg, c.componentId)} ${domStateLabel()[c.state]}`;
    case 'urlMatch': {
      const pattern = c.binding.pattern || t('（任意）', '(any)');
      return t(`${not}网址匹配 ${pattern}`, `${not}URL matches ${pattern}`);
    }
    case 'canvasReady':
      return t(`${not}${regionLabel(cfg, c.regionId)} 画布就绪`, `${not}${regionLabel(cfg, c.regionId)} canvas ready`);
    case 'regionImage':
      return t(`${not}画面里有 ${regionLabel(cfg, c.regionId)} 的图像`, `${not}image of ${regionLabel(cfg, c.regionId)} on screen`);
    case 'regionText': {
      const op = matchOp(c.matchMode);
      const region = regionLabel(cfg, c.regionId);
      const mode = ocrModeLabel()[c.mode];
      return t(`${not}${region} 识别出的${mode}${op}「${c.pattern}」`, `${not}${region} OCR ${mode} ${op} "${c.pattern}"`);
    }
    case 'regionColor': {
      const region = regionLabel(cfg, c.regionId);
      const color = c.color || t('（未设置）', '(not set)');
      const pct = Math.round(c.minRatio * 100);
      return t(`${not}${region} 颜色接近 ${color}（≥${pct}%）`, `${not}${region} color close to ${color} (≥${pct}%)`);
    }
    case 'data':
      return t(`${not}数据 ${describeDataMatch(c)}`, `${not}data ${describeDataMatch(c)}`);
    case 'script': {
      const expr = c.expression || t('（空）', '(empty)');
      return t(`${not}脚本 ${expr}`, `${not}script ${expr}`);
    }
  }
}

/** 上传步骤的文件：一行一个 */
export const uploadFiles = (files: string) => files.split(/\r?\n/).map((f) => f.trim()).filter(Boolean);

export function describeStep(cfg: Lookup, step: Step): string {
  switch (step.type) {
    case 'navigate':
      return t(`打开网页 ${step.url}`, `Open page ${step.url}`);
    case 'click':
      return t(`点击 ${targetLabel(cfg, step.target)}`, `Click ${targetLabel(cfg, step.target)}`);
    case 'input':
      return t(`输入到 ${domLabel(cfg, step.componentId)}`, `Input into ${domLabel(cfg, step.componentId)}`);
    case 'select':
      return t(`在 ${domLabel(cfg, step.componentId)} 选择「${step.option || '（未填写）'}」`, `Select "${step.option || '(not set)'}" in ${domLabel(cfg, step.componentId)}`);
    case 'upload': {
      const files = uploadFiles(step.files).map((f) => f.split(/[\\/]/).at(-1)).join(t('、', ', '));
      return t(`上传 ${files || '（未选文件）'} 到 ${domLabel(cfg, step.componentId)}`, `Upload ${files || '(no file)'} to ${domLabel(cfg, step.componentId)}`);
    }
    case 'wait':
      return t(`等待 ${describeCondition(cfg, step.condition)}`, `Wait for ${describeCondition(cfg, step.condition)}`);
    case 'assert':
      return t(`断言 ${describeCondition(cfg, step.condition)}`, `Assert ${describeCondition(cfg, step.condition)}`);
    case 'sleep':
      return step.maxDurationMs > step.durationMs
        ? t(`随机延时 ${step.durationMs}–${step.maxDurationMs}ms`, `Random delay ${step.durationMs}–${step.maxDurationMs}ms`)
        : t(`延时 ${step.durationMs}ms`, `Delay ${step.durationMs}ms`);
    case 'scroll': {
      const where = step.containerId ? domLabel(cfg, step.containerId) : t('页面', 'page');
      const dir = step.distance >= 0 ? t(`向下 ${step.distance}px`, `down ${step.distance}px`) : t(`向上 ${-step.distance}px`, `up ${-step.distance}px`);
      if (!step.until) return t(`滚动${where}${dir}`, `Scroll ${where} ${dir}`);
      const until = describeCondition(cfg, step.until);
      return t(
        `滚动${where}${dir}，直到 ${until}（最多 ${step.maxTimes} 次）`,
        `Scroll ${where} ${dir} until ${until} (at most ${step.maxTimes} time${step.maxTimes === 1 ? '' : 's'})`,
      );
    }
    case 'pressKey':
      return t(`按键 ${step.key}`, `Press key ${step.key}`);
    case 'screenshot':
      return t('截图', 'Screenshot');
    case 'waitData': {
      const key = step.key || t('（未填写）', '(not set)');
      const cond = step.op !== 'exists' || step.path ? t(`，且 ${describeDataMatch(step)}`, `, and ${describeDataMatch(step)}`) : '';
      const consume = step.consume ? t('（取用后删除）', ' (delete after use)') : '';
      return t(`等待数据 ${key} 更新${cond}${consume}`, `Wait for data ${key} to update${cond}${consume}`);
    }
    case 'clearData':
      return step.key ? t(`清空数据 ${step.key}`, `Clear data ${step.key}`) : t('清空全部运行数据', 'Clear all runtime data');
    case 'readText': {
      const region = regionLabel(cfg, step.regionId);
      const mode = ocrModeLabel()[step.mode];
      const saveAs = step.saveAs || t('（未填写数据名）', '(no data name)');
      return t(`识别 ${region} 的${mode} → ${saveAs}`, `OCR ${mode} from ${region} → ${saveAs}`);
    }
    case 'compute': {
      if (!step.scriptId) return t('运行计算脚本（未选择）', 'Run compute script (none selected)');
      const name = cfg.scripts?.find((s) => s.id === step.scriptId)?.name || t('已删除', 'deleted');
      const saveAs = step.saveAs ? ` → ${step.saveAs}` : '';
      return t(`运行计算脚本「${name}」${saveAs}`, `Run compute script "${name}"${saveAs}`);
    }
    case 'clickPlan': {
      const key = `${step.key || t('（未填写）', '(not set)')}${step.path ? `.${step.path}` : ''}`;
      return t(`执行点击计划 ${key}`, `Run click plan ${key}`);
    }
    case 'injectScript': {
      if (!step.scriptId) return t('注入脚本（未选择）', 'Inject script (none selected)');
      const name = cfg.scripts?.find((s) => s.id === step.scriptId)?.name || t('已删除', 'deleted');
      return t(`注入脚本「${name}」`, `Inject script "${name}"`);
    }
    case 'runFlow': {
      if (!step.flowId) return t('调用子流程（未选择）', 'Call sub-flow (none selected)');
      const name = cfg.flows?.find((f) => f.id === step.flowId)?.name || t('已删除', 'deleted');
      return t(`调用子流程「${name}」`, `Call sub-flow "${name}"`);
    }
  }
}
