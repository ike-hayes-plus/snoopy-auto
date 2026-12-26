/**
 * 内置浏览器的页面多大、按多少比例显示。主进程放置页面、界面给它留宽度，用的是同一套算法。
 *
 * 手机竖屏比笔记本屏幕高，整个放进窗口只能缩小，字和按钮都跟着变小。真手机上浏览器的地址栏本来就占掉一截，
 * 网页看到的高度比屏幕矮，所以默认（fitHeight）让页面高度跟着窗口走、按 100% 显示；屏幕尺寸仍报机型的。
 */
import type { ViewZoom } from './ipc';
import type { BrowserSettings } from './types';

/** 页面最矮到多少，再矮就缩小显示 */
export const MIN_PAGE_HEIGHT = 640;

export interface PageFit {
  width: number;
  height: number;
  scale: number;
}

type FitSettings = Pick<BrowserSettings, 'kind' | 'pageMode' | 'responsive' | 'fitHeight' | 'viewport'>;

/** 页面高度跟着窗口走：内置浏览器 H5 模式的竖屏机型 */
export const followsHeight = (b: FitSettings): boolean => b.kind === 'builtin' && b.pageMode === 'h5' && b.fitHeight && !b.responsive && b.viewport.height > b.viewport.width;

/**
 * area 为画面区域；locked 为流程运行中页面已有的大小：运行中改高度，页面会重新排版、点击位置跟着变，所以沿用，放不下才缩小。
 * 原生视图不能被区域裁剪，超出时缩小到刚好放下。
 */
export function fitPage(b: FitSettings, area: { width: number; height: number }, zoom: ViewZoom, locked?: { width: number; height: number }): PageFit {
  if (b.responsive) return { width: Math.max(1, Math.floor(area.width)), height: Math.max(1, Math.floor(area.height)), scale: 1 };
  const want = zoom === 'fit' ? 1 : zoom;
  const { width, height: full } = b.viewport;
  let height = full;
  if (followsHeight(b)) height = Math.min(full, locked?.width === width ? locked.height : Math.max(MIN_PAGE_HEIGHT, Math.floor(area.height / want)));
  return { width, height, scale: Math.min(want, area.width / width, area.height / height) };
}
