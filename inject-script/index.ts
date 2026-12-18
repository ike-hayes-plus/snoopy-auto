/**
 * 注入被测页面每个 frame 的脚本：标记框、取色器、canvas 点选、画框与拖动/八向缩放。
 *
 * - 覆盖层放在关闭的 Shadow DOM 中，默认不拦截鼠标（pointer-events: none），
 *   只有处于编辑状态的区域框可交互；遮挡检测会忽略覆盖层。
 * - 只处理本 frame 文档内的元素；iframe 路径由主进程补全。
 * - 文档开始解析时即被注入（documentElement 可能尚不存在），覆盖层按需创建并在被页面移除后重建。
 */
import {
  clampRect,
  moveRect,
  rectFromPoints,
  resizeRect,
  toPixelRect,
  toRatioRect,
  type Rect,
  type ResizeHandle,
} from '../shared/canvas-coords';
import {
  OVERLAY_ATTR,
  type DomMarker,
  type FlashMark,
  type FrameMarkers,
  type InjectApi,
  type InjectEvent,
  type PickMode,
  type RegionMarker,
} from '../shared/overlay';
import { pageBridge } from '../shared/page-bridge';
import type { Size } from '../shared/types';
import { createRecorder } from './recorder';
import { selectorFor } from './selector';

/** 主进程注入时在外层定义（见 core/browser/overlay.ts） */
declare const PAGE_BRIDGE_TOKEN: string;
const bridge = pageBridge(PAGE_BRIDGE_TOKEN);

const HANDLES: ResizeHandle[] = ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w'];
const MIN_DRAW = 4;

const CSS_TEXT = `
:host { all: initial; }
.box { position: fixed; box-sizing: border-box; border: 2px solid var(--c); display: none; pointer-events: none;
  background: color-mix(in srgb, var(--c) 14%, transparent); }
.box.show { display: block; }
.box.dom { border-style: dashed; background: transparent; }
.box.editable { pointer-events: auto; cursor: move; touch-action: none; }
.label { position: absolute; left: -2px; bottom: 100%; margin-bottom: 3px; padding: 1px 6px; border-radius: 3px;
  background: var(--c); color: #fff; white-space: nowrap; font: 12px/1.5 -apple-system, "PingFang SC", "Microsoft YaHei", sans-serif; }
.box.flip .label { bottom: auto; top: 100%; margin: 3px 0 0; }
.h { position: absolute; width: 9px; height: 9px; margin: -4.5px 0 0 -4.5px; box-sizing: border-box;
  background: #fff; border: 2px solid var(--c); display: none; }
.editable .h { display: block; }
.h[data-h=nw] { left: 0; top: 0; cursor: nwse-resize; } .h[data-h=n] { left: 50%; top: 0; cursor: ns-resize; }
.h[data-h=ne] { left: 100%; top: 0; cursor: nesw-resize; } .h[data-h=e] { left: 100%; top: 50%; cursor: ew-resize; }
.h[data-h=se] { left: 100%; top: 100%; cursor: nwse-resize; } .h[data-h=s] { left: 50%; top: 100%; cursor: ns-resize; }
.h[data-h=sw] { left: 0; top: 100%; cursor: nesw-resize; } .h[data-h=w] { left: 0; top: 50%; cursor: ew-resize; }
.cross { position: absolute; width: 10px; height: 10px; margin: -5px 0 0 -5px; border-radius: 50%;
  border: 2px solid #fff; box-shadow: 0 0 0 1.5px var(--c); box-sizing: border-box; }
.dom .cross, .pick .cross, .hint .cross, .drawing .cross, .flash .cross { display: none; }
.box.dom .label, .box.dom.flip .label { left: 100%; bottom: auto; top: -2px; margin: 0 0 0 4px; font-size: 11px; opacity: .92; }
.box.flash { border-width: 3px; border-radius: 6px; background: transparent;
  box-shadow: 0 0 14px 1px var(--c); }
.box.flash .label, .box.flash.flip .label { left: 0; top: 0; bottom: auto; margin: 0; padding: 0 5px; border-radius: 0 0 5px 0; font-size: 11px; font-weight: 600; }
.flash { animation: fade var(--ms) linear forwards; }
/* 闪两下：亮 1 秒、渐隐 0.5 秒、0.2 秒内再亮、停 2 秒、渐隐 0.5 秒（总时长 4.2 秒时） */
@keyframes fade { 0%, 23.8% { opacity: 1; } 35.7% { opacity: 0; } 40.5%, 88.1% { opacity: 1; } 100% { opacity: 0; } }
`;

function install(): InjectApi {
  let mode: PickMode = 'idle';
  /** 画框模式的提示文字：这里用不了 t()，由主进程按当前语言随 setMode 传入 */
  let drawHint = '在画布上拖拽画框';
  let markers: FrameMarkers = { regions: [], doms: [] };
  let host: HTMLElement | null = null;
  let root: ShadowRoot | null = null;
  const boxes = new Map<string, HTMLElement>();
  let raf = 0;
  /** 进行中的短暂高亮 */
  let flashes: { marks: FlashMark[]; until: number; ms: number; dismissible: boolean } | null = null;

  /** 取色器悬停的元素 */
  let hover: Element | null = null;
  /** 画框 / 编辑中的拖拽 */
  let drag:
    | { kind: 'draw'; canvas: HTMLCanvasElement; start: { x: number; y: number }; current: Rect }
    | { kind: 'edit'; id: string; canvas: Element; handle: ResizeHandle | 'move'; origin: { x: number; y: number }; start: Rect; current: Rect }
    | null = null;

  const emit = (e: InjectEvent) => bridge.send('overlay', e);
  /** 采集类模式：吞掉页面交互、显示十字光标。录制不算（页面要照常响应） */
  const picking = () => mode !== 'idle' && mode !== 'record';
  const recorder = createRecorder((a) => emit({ type: 'recorded', ...a }), (el) => el.hasAttribute(OVERLAY_ATTR));

  function ensureRoot(): ShadowRoot | null {
    if (host?.isConnected && root) return root;
    const parent = document.documentElement;
    if (!parent) return null;
    host = document.createElement('page-overlay');
    host.setAttribute(OVERLAY_ATTR, '');
    host.style.cssText = 'all:initial;position:fixed;inset:0;pointer-events:none;z-index:2147483647;';
    root = host.attachShadow({ mode: 'closed' });
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(CSS_TEXT);
    root.adoptedStyleSheets = [sheet];
    boxes.clear();
    parent.appendChild(host);
    return root;
  }

  function boxFor(key: string, cls: string): HTMLElement | null {
    const r = ensureRoot();
    if (!r) return null;
    let box = boxes.get(key);
    if (!box) {
      box = document.createElement('div');
      box.className = `box ${cls}`;
      const label = document.createElement('div');
      label.className = 'label';
      box.appendChild(label);
      const cross = document.createElement('div');
      cross.className = 'cross';
      box.appendChild(cross);
      for (const h of HANDLES) {
        const el = document.createElement('div');
        el.className = 'h';
        el.dataset.h = h;
        box.appendChild(el);
      }
      if (key.startsWith('region:')) box.addEventListener('pointerdown', (e) => startEdit(e, key.slice(7)));
      r.appendChild(box);
      boxes.set(key, box);
    }
    return box;
  }

  function place(box: HTMLElement, x: number, y: number, w: number, h: number, label: string, color: string) {
    box.style.left = `${x}px`;
    box.style.top = `${y}px`;
    box.style.width = `${w}px`;
    box.style.height = `${h}px`;
    box.style.setProperty('--c', color);
    box.classList.toggle('flip', y < 22);
    (box.firstChild as HTMLElement).textContent = label;
    box.classList.add('show');
  }

  function query(selector: string): Element | null {
    try {
      return document.querySelector(selector);
    } catch {
      return null;
    }
  }

  /** 元素存在、可见且尺寸非 0 时返回其视口矩形 */
  function readyRect(el: Element | null): DOMRect | null {
    if (!el || !el.isConnected) return null;
    const r = el.getBoundingClientRect();
    if (r.width <= 0 || r.height <= 0) return null;
    const style = getComputedStyle(el);
    if (style.visibility === 'hidden' || style.display === 'none') return null;
    return r;
  }

  function renderRegion(m: RegionMarker, used: Set<string>): boolean {
    const canvas = query(m.canvasSelector);
    const cr = readyRect(canvas);
    if (!cr || !m.visible) return !!cr;
    const key = `region:${m.id}`;
    const box = boxFor(key, 'region');
    if (!box) return true;
    used.add(key);
    const px = drag?.kind === 'edit' && drag.id === m.id ? drag.current : toPixelRect(m.rect, { width: cr.width, height: cr.height });
    place(box, cr.left + px.x, cr.top + px.y, px.w, px.h, `${m.label} · ${Math.round(px.w)}×${Math.round(px.h)}`, m.color);
    box.classList.toggle('editable', m.editable && mode === 'idle');
    const cross = box.children[1] as HTMLElement;
    cross.style.left = `${m.clickPoint.x * 100}%`;
    cross.style.top = `${m.clickPoint.y * 100}%`;
    return true;
  }

  function renderDom(m: DomMarker, used: Set<string>): boolean {
    const r = readyRect(query(m.selector));
    if (!r || !m.visible) return !!r;
    const key = `dom:${m.id}`;
    const box = boxFor(key, 'dom');
    if (box) {
      used.add(key);
      place(box, r.left, r.top, r.width, r.height, m.label, '#38bdf8');
    }
    return true;
  }

  /** 标记（区域或组件）现在的视口矩形；不在可视范围内的不算 */
  function markRect(id: string): Rect | null {
    const region = markers.regions.find((m) => m.id === id);
    const r = readyRect(query(region?.canvasSelector ?? markers.doms.find((m) => m.id === id)?.selector ?? ''));
    if (!r) return null;
    const px = region ? toPixelRect(region.rect, { width: r.width, height: r.height }) : { x: 0, y: 0, w: r.width, h: r.height };
    const box = { x: r.left + px.x, y: r.top + px.y, w: px.w, h: px.h };
    return box.x < innerWidth && box.y < innerHeight && box.x + box.w > 0 && box.y + box.h > 0 ? box : null;
  }

  function renderFlash(used: Set<string>) {
    if (flashes && Date.now() >= flashes.until) clearFlash();
    for (const f of flashes?.marks ?? []) {
      const r = markRect(f.id);
      const box = r && boxFor(`flash:${f.id}`, 'flash');
      if (!r || !box) continue;
      used.add(`flash:${f.id}`);
      box.style.setProperty('--ms', `${flashes!.ms}ms`);
      place(box, r.x, r.y, r.w, r.h, f.text, f.color);
    }
  }

  /** 去掉高亮框：留着的话下次高亮不会重新播放动画 */
  function clearFlash() {
    for (const f of flashes?.marks ?? []) {
      boxes.get(`flash:${f.id}`)?.remove();
      boxes.delete(`flash:${f.id}`);
    }
    flashes = null;
  }

  function render(): Record<string, boolean> {
    const used = new Set<string>();
    const ready: Record<string, boolean> = {};
    for (const m of markers.regions) ready[m.id] = renderRegion(m, used);
    for (const m of markers.doms) ready[m.id] = renderDom(m, used);
    renderFlash(used);

    if ((mode === 'pickDom' || mode === 'pickCanvas') && hover) {
      const r = readyRect(hover);
      const box = r && boxFor('pick', 'pick');
      if (r && box) {
        used.add('pick');
        place(box, r.left, r.top, r.width, r.height, selectorFor(hover), '#f59e0b');
      }
    }
    if (mode === 'drawRegion') {
      document.querySelectorAll('canvas').forEach((c, i) => {
        const r = readyRect(c);
        const box = r && boxFor(`hint:${i}`, 'hint');
        if (r && box) {
          used.add(`hint:${i}`);
          place(box, r.left, r.top, r.width, r.height, drawHint, '#f59e0b');
          box.style.background = 'transparent';
          box.style.borderStyle = 'dashed';
        }
      });
      if (drag?.kind === 'draw') {
        const cr = drag.canvas.getBoundingClientRect();
        const box = boxFor('drawing', 'region drawing');
        if (box) {
          used.add('drawing');
          const p = drag.current;
          place(box, cr.left + p.x, cr.top + p.y, p.w, p.h, `${Math.round(p.w)}×${Math.round(p.h)}`, '#22c55e');
        }
      }
    }
    for (const [key, box] of boxes) if (!used.has(key)) box.classList.remove('show');
    // 没东西显示时把宿主元素移出页面，不在 DOM 里留痕迹；要显示时 boxFor 再建
    if (!used.size && host) {
      host.remove();
      host = root = null;
      boxes.clear();
    }
    return ready;
  }

  function loop() {
    render();
    const active = picking() || !!flashes || markers.regions.some((m) => m.visible) || markers.doms.some((m) => m.visible);
    raf = active ? requestAnimationFrame(loop) : 0;
  }

  function kick() {
    if (!raf) raf = requestAnimationFrame(loop);
  }

  // ───────────── 编辑：拖动 / 八向缩放 ─────────────

  function startEdit(e: PointerEvent, id: string) {
    const m = markers.regions.find((x) => x.id === id);
    const canvas = m && query(m.canvasSelector);
    const cr = readyRect(canvas ?? null);
    if (!m || !canvas || !cr || !m.editable || mode !== 'idle') return;
    e.preventDefault();
    e.stopPropagation();
    const handle = ((e.target as HTMLElement).dataset.h as ResizeHandle | undefined) ?? 'move';
    const start = toPixelRect(m.rect, { width: cr.width, height: cr.height });
    drag = { kind: 'edit', id, canvas, handle, origin: { x: e.clientX, y: e.clientY }, start, current: start };
    kick();
  }

  function canvasAt(x: number, y: number): HTMLCanvasElement | null {
    return (document.elementsFromPoint(x, y).find((el) => el instanceof HTMLCanvasElement) as HTMLCanvasElement) ?? null;
  }

  function sizeOf(el: Element): Size {
    const r = el.getBoundingClientRect();
    return { width: Math.round(r.width * 100) / 100, height: Math.round(r.height * 100) / 100 };
  }

  function onPointerMove(e: PointerEvent) {
    if (drag) {
      e.stopImmediatePropagation();
      e.preventDefault();
      if (drag.kind === 'edit') {
        const bounds = sizeOf(drag.canvas);
        const dx = e.clientX - drag.origin.x;
        const dy = e.clientY - drag.origin.y;
        drag.current =
          drag.handle === 'move' ? moveRect(drag.start, dx, dy, bounds) : resizeRect(drag.start, drag.handle, dx, dy, bounds);
      } else {
        const cr = drag.canvas.getBoundingClientRect();
        drag.current = clampRect(rectFromPoints(drag.start, { x: e.clientX - cr.left, y: e.clientY - cr.top }), cr);
      }
      return;
    }
    if (mode === 'pickDom' || mode === 'pickCanvas') {
      e.stopImmediatePropagation();
      hover = pickTarget(e.clientX, e.clientY);
    }
  }

  function onPointerUp(e: PointerEvent) {
    if (!drag) return;
    e.stopImmediatePropagation();
    e.preventDefault();
    const d = drag;
    drag = null;
    const size = sizeOf(d.canvas);
    if (d.kind === 'edit') {
      const rect = toRatioRect(d.current, size);
      const m = markers.regions.find((x) => x.id === d.id);
      if (m) m.rect = rect; // 主进程回推新配置前先保持在新位置
      emit({ type: 'regionEdited', id: d.id, rect, size });
    } else if (d.current.w >= MIN_DRAW && d.current.h >= MIN_DRAW) {
      emit({ type: 'regionDrawn', selector: selectorFor(d.canvas), rect: toRatioRect(d.current, size), size });
    }
  }

  // ───────────── 采集模式 ─────────────

  function pickTarget(x: number, y: number): Element | null {
    const stack = document.elementsFromPoint(x, y).filter((el) => !el.hasAttribute(OVERLAY_ATTR));
    if (mode === 'pickCanvas') return stack.find((el) => el instanceof HTMLCanvasElement) ?? null;
    const top = stack[0] ?? null;
    // iframe 内部由该 iframe 自己的脚本处理
    return top && top.tagName !== 'IFRAME' && top !== document.documentElement && top !== document.body ? top : null;
  }

  function onPointerDown(e: PointerEvent) {
    if (flashes?.dismissible) {
      clearFlash();
      render();
    }
    if (mode === 'drawRegion') {
      e.stopImmediatePropagation();
      e.preventDefault();
      const canvas = canvasAt(e.clientX, e.clientY);
      if (!canvas) return;
      const cr = canvas.getBoundingClientRect();
      const start = { x: e.clientX - cr.left, y: e.clientY - cr.top };
      drag = { kind: 'draw', canvas, start, current: { ...start, w: 0, h: 0 } };
      kick();
    } else if (mode === 'pickDom' || mode === 'pickCanvas') {
      e.stopImmediatePropagation();
    }
  }

  function onClick(e: MouseEvent) {
    if (!picking()) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    if (mode === 'drawRegion') return;
    const el = pickTarget(e.clientX, e.clientY);
    if (!el) return;
    if (mode === 'pickCanvas') emit({ type: 'canvasPicked', selector: selectorFor(el), size: sizeOf(el) });
    else emit({ type: 'domPicked', selector: selectorFor(el), text: (el.textContent ?? '').trim().slice(0, 30) });
  }

  /** 采集模式下吞掉页面交互，防止跳转、提交、弹窗等副作用 */
  function onBlocked(e: Event) {
    if (!picking()) return;
    e.stopImmediatePropagation();
    if (e.type === 'mousedown' || e.type === 'submit' || e.type === 'contextmenu' || e.type === 'auxclick') e.preventDefault();
  }

  function onKey(e: KeyboardEvent) {
    if (picking() && e.key === 'Escape') {
      e.preventDefault();
      e.stopImmediatePropagation();
      emit({ type: 'pickCancelled' });
    }
  }

  const opts = { capture: true, passive: false } as const;
  window.addEventListener('pointerdown', onPointerDown, opts);
  window.addEventListener('pointermove', onPointerMove, opts);
  window.addEventListener('pointerup', onPointerUp, opts);
  window.addEventListener('pointercancel', onPointerUp, opts);
  window.addEventListener('click', onClick, opts);
  window.addEventListener('keydown', onKey, opts);
  for (const t of ['mousedown', 'mouseup', 'pointerup', 'touchstart', 'touchend', 'dblclick', 'auxclick', 'contextmenu', 'submit'])
    window.addEventListener(t, onBlocked, opts);

  return {
    setMode(next, hint) {
      if (hint) drawHint = hint;
      // 每次同步都会调；模式没变时不碰页面（改 cursor 会给 <html> 留下 style 属性）
      if (next === mode) return;
      mode = next;
      recorder.set(next === 'record');
      hover = null;
      if (drag?.kind === 'draw') drag = null;
      const html = document.documentElement;
      if (html && picking()) html.style.setProperty('cursor', 'crosshair');
      else if (html) {
        html.style.removeProperty('cursor');
        if (!html.style.length) html.removeAttribute('style');
      }
      kick();
    },
    setMarkers(next) {
      markers = next;
      const ready = render();
      kick();
      return ready;
    },
    flash(marks, ms, dismissible) {
      clearFlash();
      const shown = marks.filter((m) => markRect(m.id));
      if (shown.length) flashes = { marks: shown, until: Date.now() + ms, ms, dismissible };
      render();
      kick();
    },
    selectorFor,
  };
}

// 接口记在通道的 kit 里，不留全局
const store = bridge.kit().store;
if (!store.overlay) store.overlay = install();
