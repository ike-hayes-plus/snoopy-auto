/**
 * 录制：把页面上录下的操作（inject-script/recorder）变成组件和步骤，追加到当前流程。
 *
 * - 同一 frame 里选择器相同的组件直接复用；新组件按操作的文字起名，绑定当前页路径（与取色器采集一致）。
 * - 连续在同一个输入框里输入只留最后一次；“点输入框再输入”去掉多余的点击（输入步骤自己会聚焦）。
 * - 密码框的值存进密码变量（加密存盘），步骤里写 {{变量}}。
 * - 下拉框记选项文字；文件只有名字（网页拿不到路径），录完要在步骤里选文件，打开选择窗口的点击由上传步骤代替。
 * - 点在 canvas 上：点击点落在已有区域里就复用，否则以点击点为中心新建一个小区域。
 */
import type { OverlayEvent, RecordedAction } from '../../shared/overlay';
import { StepSchema, VariableSchema, type AppConfig, type DomComponent, type Flow, type Step } from '../../shared/types';
import { t } from '../../shared/i18n';
import { interpolate } from '../../shared/variables';
import { newDom, newFlow, newRegion, nextName, pathOf, uid } from './factory';

export type RecordedEvent = Extract<OverlayEvent, { type: 'recorded' }>;

/** 新区域的边长（相对画布） */
const REGION_SIZE = 0.08;

const sameFrame = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((x, i) => x === b[i]);

/** 当前流程；没有就新建一个 */
export function activeFlow(d: AppConfig): Flow {
  let flow = d.flows.find((f) => f.id === d.activeFlowId) ?? d.flows[0];
  if (!flow) {
    flow = newFlow(d);
    d.flows.push(flow);
  }
  d.activeFlowId = flow.id;
  return flow;
}

/** 开始录制：当前流程还没有步骤时先加一步“打开网址”（当前页就是起始网址时沿用起始网址的写法，保留其中的变量） */
export function startRecording(d: AppConfig, pageUrl: string | undefined): Flow {
  const flow = activeFlow(d);
  if (!flow.steps.length && pageUrl && /^https?:/.test(pageUrl)) {
    const start = d.browser.url && interpolate(d.browser.url, d.variables).text === pageUrl ? d.browser.url : pageUrl;
    flow.steps.push(StepSchema.parse({ id: uid(), type: 'navigate', name: t('打开页面', 'Open page'), url: start }));
  }
  return flow;
}

/** 名称不与已有的重复：重复时加序号 */
function uniqueName(base: string, existing: readonly { name: string }[]): string {
  const names = new Set(existing.map((x) => x.name));
  if (!names.has(base)) return base;
  for (let i = 2; ; i++) if (!names.has(`${base} ${i}`)) return `${base} ${i}`;
}

function domFor(d: AppConfig, e: RecordedEvent & { selector: string; label: string }): DomComponent {
  const found = d.domComponents.find((c) => c.selector === e.selector && sameFrame(c.framePath, e.framePath));
  if (found) return found;
  const path = pathOf(e.pageUrl);
  const c = newDom(d, {
    name: uniqueName(e.label || nextName('DOM ', d.domComponents), d.domComponents),
    selector: e.selector,
    framePath: e.framePath,
    binding: { pattern: path, matchMode: 'exact', ignoreQuery: true, framePath: [] },
  });
  d.domComponents.push(c);
  return c;
}


const step = (init: Record<string, unknown>): Step => StepSchema.parse({ id: uid(), ...init });
const clicksDom = (s: Step | undefined, id: string) => s?.type === 'click' && s.target.kind === 'dom' && s.target.componentId === id;

/** 把一个录下的操作加进当前流程；返回写进日志的说明 */
export function applyRecorded(d: AppConfig, e: RecordedEvent): { level: 'info' | 'warn'; message: string } {
  const flow = activeFlow(d);
  const steps = flow.steps;
  const last = steps.at(-1);
  const a: RecordedAction = e;
  switch (a.action) {
    case 'click': {
      const c = domFor(d, { ...e, ...a });
      steps.push(step({ type: 'click', name: t(`点击「${c.name}」`, `Click "${c.name}"`), target: { kind: 'dom', componentId: c.id } }));
      return { level: 'info', message: t(`录下：点击「${c.name}」`, `Recorded: click "${c.name}"`) };
    }
    case 'input': {
      const c = domFor(d, { ...e, ...a });
      if (last?.type === 'input' && last.componentId === c.id) {
        // 同一个框接着输入：改上一步（密码改它引用的变量）
        const ref = /^\{\{(.+)\}\}$/.exec(last.value)?.[1];
        const v = a.secret && ref ? d.variables.find((x) => x.name === ref && x.kind === 'secret') : undefined;
        if (v) v.value = a.value;
        else last.value = a.value;
        return {
          level: 'info',
          message: t(
            `录下：改为在「${c.name}」输入${a.secret ? '（密码）' : `「${a.value}」`}`,
            `Recorded: changed to type ${a.secret ? '(password)' : `"${a.value}"`} into "${c.name}"`,
          ),
        };
      }
      if (clicksDom(last, c.id)) steps.pop();
      let value = a.value;
      if (a.secret) {
        const v = VariableSchema.parse({ id: uid(), name: uniqueName(t('密码', 'password'), d.variables), kind: 'secret', value: a.value });
        d.variables.push(v);
        value = `{{${v.name}}}`;
      }
      steps.push(step({ type: 'input', name: t(`输入「${c.name}」`, `Type into "${c.name}"`), componentId: c.id, value }));
      return {
        level: 'info',
        message: t(
          `录下：在「${c.name}」输入${a.secret ? `（密码，存在变量 ${value} 里）` : `「${a.value}」`}`,
          `Recorded: type ${a.secret ? `(password, stored in variable ${value})` : `"${a.value}"`} into "${c.name}"`,
        ),
      };
    }
    case 'select': {
      const c = domFor(d, { ...e, ...a });
      if (last?.type === 'select' && last.componentId === c.id) last.option = a.option;
      else steps.push(step({ type: 'select', name: t(`选择「${c.name}」`, `Select "${c.name}"`), componentId: c.id, option: a.option }));
      return { level: 'info', message: t(`录下：在「${c.name}」选择「${a.option}」`, `Recorded: select "${a.option}" in "${c.name}"`) };
    }
    case 'upload': {
      const c = domFor(d, { ...e, ...a });
      const opener = d.domComponents.find((x) => x.selector === a.opener && sameFrame(x.framePath, e.framePath));
      if (opener && clicksDom(last, opener.id)) steps.pop();
      const prev = steps.at(-1);
      if (prev?.type === 'upload' && prev.componentId === c.id) steps.pop();
      steps.push(step({ type: 'upload', name: t(`上传「${c.name}」`, `Upload to "${c.name}"`), componentId: c.id }));
      return {
        level: 'warn',
        message: t(
          `录下：在「${c.name}」上传文件（${a.files.join('、')}）。网页拿不到文件的完整路径，请展开这一步选择文件`,
          `Recorded: upload to "${c.name}" (${a.files.join(', ')}). Pages can't see full file paths, so open this step and choose the file`,
        ),
      };
    }
    case 'key':
      steps.push(step({ type: 'pressKey', name: a.key === 'Enter' ? t('回车', 'Press Enter') : t('按 Esc', 'Press Esc'), key: a.key }));
      return { level: 'info', message: t(`录下：按 ${a.key}`, `Recorded: press ${a.key}`) };
    case 'canvasClick': {
      const { x, y } = a.point;
      let r = d.canvasRegions.find(
        (r) => r.canvasSelector === a.selector && sameFrame(r.framePath, e.framePath) && x >= r.rect.x && x <= r.rect.x + r.rect.w && y >= r.rect.y && y <= r.rect.y + r.rect.h,
      );
      if (!r) {
        const rx = Math.min(Math.max(x - REGION_SIZE / 2, 0), 1 - REGION_SIZE);
        const ry = Math.min(Math.max(y - REGION_SIZE / 2, 0), 1 - REGION_SIZE);
        r = newRegion(d, {
          canvasSelector: a.selector,
          framePath: e.framePath,
          rect: { x: rx, y: ry, w: REGION_SIZE, h: REGION_SIZE },
          clickPoint: { x: (x - rx) / REGION_SIZE, y: (y - ry) / REGION_SIZE },
          captureSize: a.size,
          binding: { pattern: pathOf(e.pageUrl), matchMode: 'exact', ignoreQuery: true, framePath: [] },
        });
        d.canvasRegions.push(r);
      }
      steps.push(step({ type: 'click', name: t(`点击「${r.name}」`, `Click "${r.name}"`), target: { kind: 'canvas', regionId: r.id } }));
      return {
        level: 'info',
        message: t(`录下：点击画布区域「${r.name}」（区域大小可以在左列调整）`, `Recorded: click canvas region "${r.name}" (adjust the region size in the left column)`),
      };
    }
    case 'unsupported':
      return {
        level: 'warn',
        message: t(
          a.kind === 'select' ? `「${a.label}」的多选列表录不了，请录完后手动补上这一步` : `「${a.label}」的${a.inputType} 输入录不了，请录完后手动补上这一步`,
          a.kind === 'select'
            ? `Can't record the multi-select list on "${a.label}"; add this step by hand after recording`
            : `Can't record the ${a.inputType} input on "${a.label}"; add this step by hand after recording`,
        ),
      };
  }
}
