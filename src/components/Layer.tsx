/**
 * 浮层里的弹窗（Modal）与下拉面板（Popover）。内嵌页面总画在界面之上，会挡住界面里的浮动内容，
 * 所以它们都画进盖在最上面的透明层（electron/layer.ts），页面照常显示。层和窗口一样大，坐标与界面一致。
 * 按 Esc 或点外面关闭。
 */
import { useEffect, useLayoutEffect, useRef, useState, type PointerEvent, type ReactNode, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { LAYER_WINDOW } from '../../shared/ipc';
import { api } from '../lib/api';
import { openChildWindow } from '../lib/child-window';
import { cx } from './ui';

let layer: Window | null = null;
let ready: Promise<unknown> = Promise.resolve();
let shown = 0;

/** 启动时打开一次：现开要等样式载入，菜单会晚出来 */
export function openLayer(): void {
  // 每次用新名字：界面重新载入时旧的可能还没关掉，同名会拿到旧窗口，随后又被清空，样式就没了
  layer = openChildWindow(`${LAYER_WINDOW}${Date.now()}`);
  if (!layer) return;
  layer.document.body.style.background = 'transparent';
  ready = Promise.all([...layer.document.querySelectorAll('link')].map((el) => new Promise((done) => (el.onload = el.onerror = done))));
}

function show(): () => void {
  shown++;
  // 界面刚载入时样式可能还没到，等它，免得露出没有样式的菜单
  void ready.then(() => shown > 0 && api().setLayerVisible(true));
  return () => {
    shown--;
    // 等内容清掉再隐藏，否则下次打开会先闪一下旧内容
    setTimeout(() => shown === 0 && api().setLayerVisible(false), 50);
  };
}

function Layer({ onClose, className, children }: { onClose(): void; className?: string; children: ReactNode }) {
  useEffect(show, []);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    layer?.addEventListener('keydown', onKey);
    return () => layer?.removeEventListener('keydown', onKey);
  }, [onClose]);
  return layer && createPortal(
    <div className={cx('fixed inset-0', className)} onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      {children}
    </div>,
    layer.document.body,
  );
}

/** 按住 data-drag 的地方（按钮除外）拖动，不会拖出窗口 */
function useDrag() {
  const [at, setAt] = useState({ x: 0, y: 0 });
  const from = useRef<((e: PointerEvent) => { x: number; y: number }) | null>(null);
  return {
    style: { transform: `translate(${at.x}px, ${at.y}px)` },
    onPointerDown: (e: PointerEvent<HTMLElement>) => {
      const target = e.target as HTMLElement;
      if (e.button !== 0 || !target.closest('[data-drag]') || target.closest('button')) return;
      e.currentTarget.setPointerCapture(e.pointerId);
      const box = e.currentTarget.getBoundingClientRect();
      const { innerWidth, innerHeight } = e.currentTarget.ownerDocument.defaultView!;
      const [x, y] = [e.clientX, e.clientY];
      const within = (v: number, min: number, max: number) => Math.max(min, Math.min(v, max));
      from.current = (m) => ({ x: at.x + within(m.clientX - x, -box.left, innerWidth - box.right), y: at.y + within(m.clientY - y, -box.top, innerHeight - box.bottom) });
    },
    onPointerMove: (e: PointerEvent<HTMLElement>) => from.current && setAt(from.current(e)),
    onPointerUp: () => void (from.current = null),
    onPointerCancel: () => void (from.current = null),
  };
}

/** 弹窗：居中，后面变暗。className 定宽高。draggable：可以按住 data-drag 的地方拖开，后面不变暗，好对着页面看；从上面排起，内容变长时标题不会跑出窗口 */
export function Modal({ label, onClose, className, wide, draggable, children }: { label: string; onClose(): void; className: string; wide?: boolean; draggable?: boolean; children: ReactNode }) {
  const drag = useDrag();
  return (
    <Layer onClose={onClose} className={cx('z-50 grid justify-items-center', wide ? 'p-4' : 'p-8', draggable ? 'items-start pt-[12vh]' : 'items-center bg-black/60')}>
      <div role="dialog" aria-label={label} {...(draggable && drag)} className={cx('flex w-full flex-col overflow-hidden rounded-lg border border-line bg-panel shadow-2xl', className)}>
        {children}
      </div>
    </Layer>
  );
}

/** 下拉面板：在 anchor 下面，左边（或右边）对齐它，不超出窗口 */
export function Popover({ anchor, align = 'left', width, role = 'dialog', label, onClose, className, children }: { anchor: RefObject<HTMLElement | null>; align?: 'left' | 'right'; width: number; role?: 'dialog' | 'menu'; label: string; onClose(): void; className?: string; children: ReactNode }) {
  const [at, setAt] = useState<{ left: number; top: number } | null>(null);
  useLayoutEffect(() => {
    const place = () => {
      const r = anchor.current?.getBoundingClientRect();
      if (r) setAt({ left: Math.max(4, Math.min(align === 'left' ? r.left : r.right - width, innerWidth - width - 4)), top: r.bottom + 4 });
    };
    place();
    window.addEventListener('resize', place);
    return () => window.removeEventListener('resize', place);
  }, [anchor, align, width]);
  return (
    <Layer onClose={onClose} className="z-40">
      {at && (
        <div role={role} aria-label={label} style={{ ...at, width, maxHeight: `calc(100vh - ${at.top + 8}px)` }} className={cx('absolute overflow-y-auto rounded-lg border border-line bg-panel shadow-2xl', className)}>
          {children}
        </div>
      )}
    </Layer>
  );
}
