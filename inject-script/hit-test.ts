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
  /** 未命中时，挡在上面的元素描述 */
  occluder?: string;
  /** point 换算到 el 内容区的坐标；el 为 iframe 时即子文档视口坐标 */
  inner: HitPoint;
}

/**
 * @param el 期望命中的元素：中间层传 iframe，最后一层传目标元素
 * @param point el 所在文档的视口坐标
 */
export function hitTestElement(el: Element, point: HitPoint): HitResult {
  const top = el.ownerDocument.elementFromPoint(point.x, point.y);
  const hit = !!top && (top === el || el.contains(top));
  let occluder: string | undefined;
  if (!hit) {
    if (!top) {
      occluder = '（不在可视区域内）';
    } else {
      const cls = typeof top.className === 'string' ? top.className.trim().split(/\s+/).slice(0, 2).join('.') : '';
      occluder = top.tagName.toLowerCase() + (top.id ? `#${top.id}` : '') + (cls ? `.${cls}` : '');
    }
  }
  const rect = el.getBoundingClientRect();
  const style = getComputedStyle(el);
  return {
    hit,
    occluder,
    inner: {
      x: point.x - rect.left - el.clientLeft - parseFloat(style.paddingLeft || '0'),
      y: point.y - rect.top - el.clientTop - parseFloat(style.paddingTop || '0'),
    },
  };
}
