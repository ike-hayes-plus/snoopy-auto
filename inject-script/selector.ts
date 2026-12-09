/**
 * 为元素生成在其文档内唯一的 CSS 选择器。
 * 优先级：唯一 id → 常用测试属性 → 自下而上的“标签.稳定类名:nth-of-type”路径，一旦唯一即停止。
 */

const TEST_ATTRS = ['data-testid', 'data-test', 'data-qa', 'data-id', 'name', 'aria-label'];

/** 看起来是构建工具生成的类名（如 css-1x2y3z、sc-AxjAm、_a1b2c3） */
const HASHED_CLASS = /^(css|sc|jsx|emotion)-|^_|[0-9a-f]{5,}|\d{3,}|:/i;
/** 看起来是自动生成的 id */
const GENERATED_ID = /\d{4,}|[0-9a-f]{8,}|^:/i;

function isUnique(doc: Document, selector: string): boolean {
  try {
    return doc.querySelectorAll(selector).length === 1;
  } catch {
    return false;
  }
}

function quote(v: string): string {
  return `"${v.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
}

function stepFor(el: Element): string {
  let step = CSS.escape(el.tagName.toLowerCase());
  const classes = [...el.classList].filter((c) => !HASHED_CLASS.test(c)).slice(0, 2);
  if (classes.length) step += classes.map((c) => `.${CSS.escape(c)}`).join('');
  const parent = el.parentElement;
  if (parent) {
    const sameTag = [...parent.children].filter((c) => c.tagName === el.tagName);
    if (sameTag.length > 1) step += `:nth-of-type(${sameTag.indexOf(el) + 1})`;
  }
  return step;
}

export function selectorFor(el: Element): string {
  const doc = el.ownerDocument;
  const tag = el.tagName.toLowerCase();

  if (el.id && !GENERATED_ID.test(el.id)) {
    const s = `#${CSS.escape(el.id)}`;
    if (isUnique(doc, s)) return s;
  }
  for (const attr of TEST_ATTRS) {
    const v = el.getAttribute(attr);
    if (!v) continue;
    const s = `${tag}[${attr}=${quote(v)}]`;
    if (isUnique(doc, s)) return s;
  }

  const parts: string[] = [];
  let cur: Element | null = el;
  while (cur && cur !== doc.documentElement) {
    if (cur !== el && cur.id && !GENERATED_ID.test(cur.id) && isUnique(doc, `#${CSS.escape(cur.id)}`)) {
      parts.unshift(`#${CSS.escape(cur.id)}`);
      const s = parts.join(' > ');
      if (isUnique(doc, s)) return s;
      parts.shift();
    }
    parts.unshift(stepFor(cur));
    const s = parts.join(' > ');
    if (isUnique(doc, s)) return s;
    cur = cur.parentElement;
  }
  return parts.join(' > ');
}
