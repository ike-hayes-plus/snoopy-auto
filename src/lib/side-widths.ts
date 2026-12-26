/**
 * 左右两栏的宽度：拖两栏与中间的分隔条调整，存在本机（localStorage），不写入方案。
 * - 内置浏览器视口固定时：页面显示的宽度不变，拖哪条都是在左右两栏之间挪，两个值当作比例用（窗口变宽变窄时按比例分）；
 * - 自适应：中间没有固定宽度，拖哪条就只改那一栏；
 * - 外部 Chrome：页面在它自己的窗口里，中间收起来只剩一条分隔条，两栏分完整个窗口，也当作比例用。
 * 三种情况各记各的。
 * 没拖过（null）用默认的分法。
 */
import { useEffect, useState } from 'react';

export type Side = 'left' | 'right';
export interface Widths {
  left: number;
  right: number;
}

/** builtin 视口固定 / 自适应 / 中间收起 */
export type CenterMode = 'fixed' | 'free' | 'none';

export const MIN_WIDTH: Widths = { left: 360, right: 380 };
/** 中间没有固定宽度时至少留这么宽 */
const MIN_CENTER = 240;

/** 窗口最窄多少：两栏的最小宽度加中间；中间收起时只剩分隔条，加上窗口边框留 40 */
export const minWindowWidth = (mode: CenterMode) => MIN_WIDTH.left + MIN_WIDTH.right + (mode === 'none' ? 40 : MIN_CENTER);

const clamp = (v: number, min: number, max: number) => Math.round(Math.max(min, Math.min(v, max)));

/** 把 side 栏拖到 width 宽时两栏的宽度；放不下时停在最小宽度。center 为页面固定占的宽度，没有固定宽度时为 null */
export function dragTo(side: Side, width: number, now: Widths, total: number, center: number | null): Widths {
  const other: Side = side === 'left' ? 'right' : 'left';
  const room = center === null ? total - now[other] - MIN_CENTER : total - center - MIN_WIDTH[other];
  if (room < MIN_WIDTH[side]) return now;
  const mine = clamp(width, MIN_WIDTH[side], room);
  return { ...now, [side]: mine, ...(center !== null && { [other]: Math.round(total - center - mine) }) };
}

function read(key: string): Widths | null {
  try {
    const v = JSON.parse(localStorage.getItem(key) ?? 'null') as Widths | null;
    return v && v.left >= MIN_WIDTH.left && v.right >= MIN_WIDTH.right ? { left: v.left, right: v.right } : null;
  } catch {
    return null;
  }
}

const MODES: CenterMode[] = ['fixed', 'free', 'none'];

export function useSideWidths(mode: CenterMode) {
  const [all, setAll] = useState(() => ({ fixed: read('sideWidths.fixed'), free: read('sideWidths.free'), none: read('sideWidths.none') }));
  useEffect(() => {
    for (const k of MODES) {
      if (all[k]) localStorage.setItem(`sideWidths.${k}`, JSON.stringify(all[k]));
      else localStorage.removeItem(`sideWidths.${k}`);
    }
  }, [all]);
  const widths = all[mode];
  // 中间区域的 flex-grow 是 1：两栏的权重放大，免得中间也分到一两个像素
  const style = (side: Side) => {
    if (widths) return { maxWidth: 'none', flex: mode === 'free' ? `0 1 ${widths[side]}px` : `${widths[side] * 1000} 1 0px` };
    return mode === 'none' ? { maxWidth: 'none' } : undefined; // 没有中间区域，两栏要占满
  };
  return { widths, style, set: (w: Widths | null) => setAll((a) => ({ ...a, [mode]: w })) };
}
