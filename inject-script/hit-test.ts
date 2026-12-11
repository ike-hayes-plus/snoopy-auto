/**
 * 页面内命中测试（遮挡检测）。
 *
 * 通过 Playwright `locator.evaluate(hitTestElement, point)` 在页面里执行，
 * 函数会被序列化，因此必须自包含：不引用模块内其它函数/变量，也不要写内部具名函数。
 */

export interface HitPoint {
  x: number;
  y: number;
}

export interface HitResult {
  /** point 处最上层的元素就是 el（或其后代） */
  hit: boolean;
  /** 未命中时，挡在上面的元素描述（标签、id、class）；没有元素时为空、outside 为 true */
  occluder?: string;
  /** point 不在可视区域内 */
  outside?: boolean;
  /** point 换算到 el 内容区的坐标；el 为 iframe 时即子文档视口坐标 */
  inner: HitPoint;
}

/**
 * @param el 期望命中的元素：中间层传 iframe，最后一层传目标元素
 * @param point el 所在文档的视口坐标
 */
export function hitTestElement(el: Element, point: HitPoint): HitResult {
  // 跳过本工具的标记覆盖层（属性名同 shared/overlay.ts 的 OVERLAY_ATTR，此处须写死）
  const top = el.ownerDocument.elementsFromPoint(point.x, point.y).find((e) => !e.hasAttribute('data-page-overlay'));
  const hit = !!top && (top === el || el.contains(top));
  let occluder: string | undefined;
  if (!hit && top) {
    const cls = typeof top.className === 'string' ? top.className.trim().split(/\s+/).slice(0, 2).join('.') : '';
    occluder = top.tagName.toLowerCase() + (top.id ? `#${top.id}` : '') + (cls ? `.${cls}` : '');
  }
  const rect = el.getBoundingClientRect();
  const style = getComputedStyle(el);
  return {
    hit,
    occluder,
    outside: !hit && !top,
    inner: {
      x: point.x - rect.left - el.clientLeft - parseFloat(style.paddingLeft || '0'),
      y: point.y - rect.top - el.clientTop - parseFloat(style.paddingTop || '0'),
    },
  };
}

/** iframe 内容区左上角在其所在文档视口中的坐标（含边框与内边距） */
export function contentOrigin(el: Element): HitPoint {
  const rect = el.getBoundingClientRect();
  const style = getComputedStyle(el);
  return {
    x: rect.left + el.clientLeft + parseFloat(style.paddingLeft || '0'),
    y: rect.top + el.clientTop + parseFloat(style.paddingTop || '0'),
  };
}

/** 元素在其所在文档视口中的矩形 */
export function clientRect(el: Element): { x: number; y: number; w: number; h: number } {
  const r = el.getBoundingClientRect();
  return { x: r.left, y: r.top, w: r.width, h: r.height };
}
