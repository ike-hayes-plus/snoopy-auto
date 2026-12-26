/** 两栏与中间之间的分隔条：拖动调两栏宽度，双击恢复默认。画在中间区域的边距里，内嵌页面（原生视图）盖不到它 */
import { useRef, type KeyboardEvent, type PointerEvent } from 'react';
import { t } from '../../shared/i18n';
import { dragTo, type Side, type Widths } from '../lib/side-widths';
import { cx } from './ui';

export function Divider({ side, fixed, onChange }: { side: Side; fixed: boolean; onChange(w: Widths | null): void }) {
  const el = useRef<HTMLDivElement>(null);
  const frame = useRef(0);

  /** 当前布局；center 为页面显示占的宽度（中间区域的 flex-basis，不含两边多出来的空白） */
  const measure = () => {
    const main = el.current!.parentElement!;
    const row = main.parentElement!;
    const width = (e: Element) => e.getBoundingClientRect().width;
    return {
      now: { left: width(row.firstElementChild!), right: width(row.lastElementChild!) },
      total: width(row),
      center: fixed ? Math.min(width(main), parseFloat(getComputedStyle(main).flexBasis)) : null,
    };
  };

  const down = (e: PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    const bar = e.currentTarget;
    bar.setPointerCapture(e.pointerId);
    const from = measure();
    const start = e.clientX;
    const move = (ev: globalThis.PointerEvent) => {
      cancelAnimationFrame(frame.current);
      const by = side === 'left' ? ev.clientX - start : start - ev.clientX;
      frame.current = requestAnimationFrame(() => onChange(dragTo(side, from.now[side] + by, from.now, from.total, from.center)));
    };
    const end = () => {
      bar.removeEventListener('pointermove', move);
      bar.removeEventListener('lostpointercapture', end);
    };
    bar.addEventListener('pointermove', move);
    bar.addEventListener('lostpointercapture', end);
  };

  const key = (e: KeyboardEvent) => {
    const dir = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0;
    if (!dir) return;
    e.preventDefault();
    const { now, total, center } = measure();
    onChange(dragTo(side, now[side] + (side === 'left' ? dir : -dir) * 16, now, total, center));
  };

  return (
    <div
      ref={el}
      role="separator"
      aria-orientation="vertical"
      aria-label={side === 'left' ? t('调整左栏宽度', 'Resize left panel') : t('调整右栏宽度', 'Resize right panel')}
      title={t('拖动调整两边宽度，双击恢复默认', 'Drag to resize the side panels; double-click to reset')}
      tabIndex={0}
      onPointerDown={down}
      onDoubleClick={() => onChange(null)}
      onKeyDown={key}
      className={cx(
        'group absolute inset-y-0 z-10 flex w-3 cursor-col-resize touch-none items-center justify-center outline-none hover:bg-blue-500/15 focus-visible:bg-blue-500/15 active:bg-blue-500/25',
        side === 'left' ? 'left-0' : 'right-0',
      )}
    >
      <span className="h-10 w-1 rounded-full bg-slate-600 transition-colors group-hover:bg-blue-400 group-active:bg-blue-400" />
    </div>
  );
}
