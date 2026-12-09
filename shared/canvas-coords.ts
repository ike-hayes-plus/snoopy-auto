/**
 * Canvas 区域坐标工具（纯函数，注入脚本与执行器共用）。
 *
 * 坐标约定：
 * - 像素矩形 Rect：相对 canvas CSS 显示框左上角的 CSS 像素。
 * - 比例矩形 RatioRect：像素矩形 / canvas 显示尺寸，0~1。
 * - 点击时用 canvas 的 getBoundingClientRect()（页面坐标）还原，Playwright 直接按此点击。
 */
import type { RatioPoint, RatioRect, Size } from './types';

export interface Point {
  x: number;
  y: number;
}

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export type ResizeHandle = 'n' | 's' | 'e' | 'w' | 'ne' | 'nw' | 'se' | 'sw';

const clamp = (v: number, min: number, max: number) => Math.min(Math.max(v, min), Math.max(min, max));
const round6 = (v: number) => Math.round(v * 1e6) / 1e6;

/** 拖拽起点/终点 → 正向矩形（可反向拖） */
export function rectFromPoints(a: Point, b: Point): Rect {
  return {
    x: Math.min(a.x, b.x),
    y: Math.min(a.y, b.y),
    w: Math.abs(a.x - b.x),
    h: Math.abs(a.y - b.y),
  };
}

/** 把矩形限制在 bounds 内（过大时先缩小） */
export function clampRect(r: Rect, bounds: Size): Rect {
  const w = clamp(r.w, 0, bounds.width);
  const h = clamp(r.h, 0, bounds.height);
  return {
    x: clamp(r.x, 0, bounds.width - w),
    y: clamp(r.y, 0, bounds.height - h),
    w,
    h,
  };
}

/** 整体平移，尺寸不变，不越界 */
export function moveRect(r: Rect, dx: number, dy: number, bounds: Size): Rect {
  return clampRect({ ...r, x: r.x + dx, y: r.y + dy }, bounds);
}

/** 八向缩放：只移动手柄对应的边，不翻转，不小于 minSize，不越界 */
export function resizeRect(
  r: Rect,
  handle: ResizeHandle,
  dx: number,
  dy: number,
  bounds: Size,
  minSize = 4,
): Rect {
  let left = r.x;
  let top = r.y;
  let right = r.x + r.w;
  let bottom = r.y + r.h;
  if (handle.includes('w')) left = clamp(left + dx, 0, right - minSize);
  if (handle.includes('e')) right = clamp(right + dx, left + minSize, bounds.width);
  if (handle.includes('n')) top = clamp(top + dy, 0, bottom - minSize);
  if (handle.includes('s')) bottom = clamp(bottom + dy, top + minSize, bounds.height);
  return { x: left, y: top, w: right - left, h: bottom - top };
}

/** 像素矩形 → 比例矩形（越界部分裁掉，保留 6 位小数） */
export function toRatioRect(px: Rect, canvas: Size): RatioRect {
  const r = clampRect(px, canvas);
  return {
    x: round6(r.x / canvas.width),
    y: round6(r.y / canvas.height),
    w: round6(r.w / canvas.width),
    h: round6(r.h / canvas.height),
  };
}

/** 比例矩形 → 像素矩形（相对 canvas 左上角） */
export function toPixelRect(r: RatioRect, canvas: Size): Rect {
  return { x: r.x * canvas.width, y: r.y * canvas.height, w: r.w * canvas.width, h: r.h * canvas.height };
}

/**
 * 区域点击点的页面坐标。
 * @param canvasBox canvas 的 getBoundingClientRect()（x/y/width/height 换成 Rect）
 */
export function regionClickPoint(region: RatioRect, clickPoint: RatioPoint, canvasBox: Rect): Point {
  return {
    x: canvasBox.x + (region.x + region.w * clickPoint.x) * canvasBox.w,
    y: canvasBox.y + (region.y + region.h * clickPoint.y) * canvasBox.h,
  };
}

/** 当前 canvas 宽高比相对采集时的偏移（0 表示一致），超过约 0.02 建议告警 */
export function aspectDrift(captured: Size, current: Size): number {
  const a = captured.width / captured.height;
  const b = current.width / current.height;
  return Math.abs(b - a) / a;
}
