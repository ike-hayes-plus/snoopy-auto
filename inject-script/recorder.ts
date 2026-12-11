/**
 * 录制：记下用户在页面上的真实操作（点击、输入、回车 / Esc），发给主进程生成组件与步骤。
 *
 * - 只听不拦：页面照常响应，录制者照常操作；只记 isTrusted 的事件（页面脚本触发的、回放时的合成事件都不算）。
 * - 点击记到最近的可交互祖先（按钮里的图标、文字也算点按钮）；点在 canvas 上记点击点。
 * - 输入在值提交时记（change：失焦、回车）；回车前先补记输入，保证“先输入、后回车”的顺序；同一值只记一次。
 * - 密码框标记 secret，由界面存进加密的密码变量。下拉框、文件框不录（没有对应的步骤），提示用户。
 */
import type { RecordedAction } from '../shared/overlay';
import { selectorFor } from './selector';

const INTERACTIVE = 'a[href], button, input, select, textarea, label, summary, [role="button"], [role="link"], [role="tab"], [role="menuitem"], [role="option"], [role="checkbox"], [role="radio"], [onclick], [contenteditable=""], [contenteditable="true"]';
/** 当作文字输入的 input 类型 */
const TEXT_INPUT = new Set(['text', 'search', 'email', 'url', 'tel', 'password', 'number', 'date', 'datetime-local', 'month', 'week', 'time', '']);
const MAX_VALUE = 2000;

const isTextField = (el: Element): el is HTMLInputElement | HTMLTextAreaElement =>
  el instanceof HTMLTextAreaElement || (el instanceof HTMLInputElement && TEXT_INPUT.has(el.type));

const clean = (s: string | null | undefined) => (s ?? '').replace(/\s+/g, ' ').trim();

/** 给组件起名用的文字：aria-label、可见文字（输入框取关联的 label）、placeholder、title、name、id */
function labelOf(el: Element): string {
  const attr = (n: string) => clean(el.getAttribute(n));
  const field = el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement;
  const text = field ? clean(el.labels?.[0]?.textContent) : clean(el.textContent);
  return (attr('aria-label') || text || attr('placeholder') || attr('title') || attr('alt') || attr('name') || el.id || el.tagName.toLowerCase()).slice(0, 30);
}

export function createRecorder(emit: (a: RecordedAction) => void, isOverlay: (el: Element) => boolean) {
  let on = false;
  /** 每个输入框上次记下的值，避免 change 与回车补记重复 */
  const committed = new WeakMap<Element, string>();

  const commitInput = (el: Element) => {
    if (!isTextField(el) || committed.get(el) === el.value) return;
    committed.set(el, el.value);
    emit({ action: 'input', selector: selectorFor(el), label: labelOf(el), value: el.value.slice(0, MAX_VALUE), secret: el instanceof HTMLInputElement && el.type === 'password' });
  };

  const onClick = (e: MouseEvent) => {
    if (!on || !e.isTrusted || !(e.target instanceof Element) || isOverlay(e.target)) return;
    if (e.target instanceof HTMLCanvasElement) {
      const r = e.target.getBoundingClientRect();
      if (!r.width || !r.height) return;
      emit({
        action: 'canvasClick',
        selector: selectorFor(e.target),
        label: labelOf(e.target),
        point: { x: Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)), y: Math.min(1, Math.max(0, (e.clientY - r.top) / r.height)) },
        size: { width: r.width, height: r.height },
      });
      return;
    }
    const el = e.target.closest(INTERACTIVE) ?? e.target;
    if (el === document.body || el === document.documentElement) return;
    emit({ action: 'click', selector: selectorFor(el), label: labelOf(el) });
  };

  const onChange = (e: Event) => {
    if (!on || !e.isTrusted || !(e.target instanceof Element)) return;
    const el = e.target;
    if (isTextField(el)) commitInput(el);
    else if (el instanceof HTMLSelectElement || (el instanceof HTMLInputElement && (el.type === 'file' || el.type === 'range' || el.type === 'color'))) {
      emit({ action: 'unsupported', selector: selectorFor(el), label: labelOf(el), ...(el instanceof HTMLSelectElement ? { kind: 'select' } : { kind: 'input', inputType: el.type }) });
    }
  };

  const onKeyDown = (e: KeyboardEvent) => {
    if (!on || !e.isTrusted || e.isComposing) return;
    const el = e.target instanceof Element ? e.target : null;
    if (e.key === 'Enter' && el && el instanceof HTMLInputElement && isTextField(el)) {
      commitInput(el);
      emit({ action: 'key', key: 'Enter' });
    } else if (e.key === 'Escape') {
      if (el) commitInput(el);
      emit({ action: 'key', key: 'Escape' });
    }
  };

  const opts = { capture: true, passive: true } as const;
  window.addEventListener('click', onClick, opts);
  window.addEventListener('change', onChange, opts);
  window.addEventListener('keydown', onKeyDown, opts);

  return {
    set(next: boolean) {
      on = next;
    },
  };
}
