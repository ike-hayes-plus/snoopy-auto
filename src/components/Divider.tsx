/** 分隔条：拖动调两列宽度，双击恢复默认。view 在画面与左列之间（自适应时才有），columns 在两列之间 */
import { useRef, type KeyboardEvent, type PointerEvent } from 'react';
import { t } from '../../shared/i18n';
import { dragColumns, dragView, type Widths } from '../lib/column-widths';

export function Divider({ kind, onChange }: { kind: 'view' | 'columns'; onChange(w: Widths | null): void }) {
  const el = useRef<HTMLDivElement>(null);
  const frame = useRef(0);

  /** 从现在的宽度起，拖动 by 像素（往右为正）之后的宽度 */
  const measure = () => {
    const page = el.current!.parentElement!;
    const width = (e: Element | null | undefined) => e?.getBoundingClientRect().width ?? 0;
    const [left, right] = page.querySelectorAll(':scope > aside');
    const now = { left: width(left), right: width(right) };
    const view = width(page.parentElement!.querySelector('main'));
    return (by: number) => (kind === 'columns' ? dragColumns(now.left + by, now) : dragView(now.left - by, now, view));
  };

  const down = (e: PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    const bar = e.currentTarget;
    bar.setPointerCapture(e.pointerId);
    const at = measure();
    const start = e.clientX;
    const move = (ev: globalThis.PointerEvent) => {
      cancelAnimationFrame(frame.current);
      frame.current = requestAnimationFrame(() => onChange(at(ev.clientX - start)));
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
    onChange(measure()(dir * 16));
  };

  return (
    <div
      ref={el}
      role="separator"
      aria-orientation="vertical"
      aria-label={kind === 'view' ? t('调整画面宽度', 'Resize page view') : t('调整两列宽度', 'Resize columns')}
      title={t('拖动调整宽度，双击恢复默认', 'Drag to resize; double-click to reset')}
      tabIndex={0}
      onPointerDown={down}
      onDoubleClick={() => onChange(null)}
      onKeyDown={key}
      className="group flex w-1.5 shrink-0 cursor-col-resize touch-none items-center justify-center bg-[#0a0d14] outline-none hover:bg-blue-500/15 focus-visible:bg-blue-500/15 active:bg-blue-500/25"
    >
      <span className="h-10 w-0.5 rounded-full bg-slate-600 transition-colors group-hover:bg-blue-400 group-active:bg-blue-400" />
    </div>
  );
}
