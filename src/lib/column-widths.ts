/**
 * 内容区左右两列的宽度：拖分隔条调整，存在本机（localStorage），不写入方案；运行页和配置页共用，切换时画面不动。
 * - 内置浏览器视口固定时：画面在最左、宽度不变，两列分完剩下的，两个值当作比例用（窗口变宽变窄时按比例分）；
 * - 自适应：画面占剩下的，两列是固定宽度，画面与左列之间也有分隔条；
 * - 外部 Chrome：画面在它自己的窗口里，两列分完整个窗口，也当作比例用。
 * 三种情况各记各的。
 * 没拖过（null）用默认的分法。
 */
import { useEffect, useState, type CSSProperties } from 'react';
import { MIN_PAGE_HEIGHT } from '../../shared/page-fit';

export interface Widths {
  left: number;
  right: number;
}

/** 画面区域：视口固定 / 自适应 / 不显示（外部 Chrome） */
export type ViewMode = 'fixed' | 'free' | 'none';

export const MIN_WIDTH: Widths = { left: 360, right: 380 };
/** 画面没有固定宽度时至少留这么宽 */
const MIN_VIEW = 240;

/**
 * 窗口最小多大。宽：两列的最小宽度加画面；没有画面时只剩分隔条，加上窗口边框留 40。
 * 高：有固定大小的页面时，页面最矮的高度加上标题栏、顶栏和边距
 */
export const minWindowSize = (mode: ViewMode) => ({
  width: MIN_WIDTH.left + MIN_WIDTH.right + (mode === 'none' ? 40 : MIN_VIEW),
  height: mode === 'fixed' ? MIN_PAGE_HEIGHT + 90 : 600,
});

const clamp = (v: number, min: number, max: number) => Math.round(Math.max(min, Math.min(v, max)));

/** 拖两列之间的分隔条：左列改成 left 宽，两列总宽不变；已经都是最小时不动 */
export function dragColumns(left: number, now: Widths): Widths {
  const total = now.left + now.right;
  if (total < MIN_WIDTH.left + MIN_WIDTH.right) return now;
  const mine = clamp(left, MIN_WIDTH.left, total - MIN_WIDTH.right);
  return { left: mine, right: Math.round(total - mine) };
}

/** 拖画面与左列之间的分隔条（自适应时）：只改左列，画面至少留 MIN_VIEW。view 为画面现在的宽度 */
export function dragView(left: number, now: Widths, view: number): Widths {
  const room = now.left + view - MIN_VIEW;
  return room < MIN_WIDTH.left ? now : { ...now, left: clamp(left, MIN_WIDTH.left, room) };
}

function read(key: string): Widths | null {
  try {
    const v = JSON.parse(localStorage.getItem(key) ?? 'null') as Widths | null;
    return v && v.left >= MIN_WIDTH.left && v.right >= MIN_WIDTH.right ? { left: v.left, right: v.right } : null;
  } catch {
    return null;
  }
}

const MODES: ViewMode[] = ['fixed', 'free', 'none'];

/** 两列怎么排，交给每一页的 Columns */
export interface ColumnLayout {
  mode: ViewMode;
  style: Record<keyof Widths, CSSProperties>;
  set(w: Widths | null): void;
}

export function useColumnWidths(mode: ViewMode): ColumnLayout {
  const [all, setAll] = useState(() => ({ fixed: read('sideWidths.fixed'), free: read('sideWidths.free'), none: read('sideWidths.none') }));
  useEffect(() => {
    for (const k of MODES) {
      if (all[k]) localStorage.setItem(`sideWidths.${k}`, JSON.stringify(all[k]));
      else localStorage.removeItem(`sideWidths.${k}`);
    }
  }, [all]);
  const widths = all[mode] ?? MIN_WIDTH;
  const style = (side: keyof Widths) => ({ minWidth: MIN_WIDTH[side], flex: mode === 'free' ? `0 1 ${widths[side]}px` : `${widths[side]} 1 0px` });
  return { mode, style: { left: style('left'), right: style('right') }, set: (w) => setAll((a) => ({ ...a, [mode]: w })) };
}
