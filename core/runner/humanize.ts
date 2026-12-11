/**
 * 拟人输入：方案开了反检测时，执行器的点击、输入、按键、滚动换成像真人的方式发出。
 *
 * - 落点：在目标中间一带按正态分布随机偏一点（不越出目标；Canvas 区域的点击点贴边时不偏）。
 * - 触摸（H5）：按住 60–140ms，带触点半径与力度（Apple 设备没有压感，力度报 0）。
 * - 鼠标（Web）：从上次的位置沿随机弯曲的贝塞尔曲线分步移过去（先快后慢），停顿后按下、按住、松开。
 *   移动要几百毫秒，期间可能弹出遮挡：执行器先移到目标，再重新定位（重查遮挡、关弹窗）后才点（见 steps.ts）。
 * - 输入：先点进输入框，逐字键入，字间隔 70–160ms，偶尔停顿久一点；清空用全选后退格，不直接改 value。
 * - 滚动：浏览器自己合成滚轮（Web）或手指滑动（H5）手势，页面能收到 wheel / touch 事件，而不是凭空 scrollBy。
 *
 * 纯计算部分（落点、轨迹、间隔）接受随机数源，便于测试。
 */
import type { CDPSession, Page } from 'playwright-core';
import { mobileProfile } from '../../shared/devices';
import type { AppConfig } from '../../shared/types';
import { sleep, type RunContext } from './context';

export interface Point {
  x: number;
  y: number;
}
export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

type Rng = () => number;

export const humanized = (config: AppConfig): boolean => config.browser.antiDetect;

const between = (a: number, b: number, rng: Rng = Math.random) => a + (b - a) * rng();

/** 标准正态分布 */
function gaussian(rng: Rng): number {
  const u = Math.max(rng(), 1e-9);
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * rng());
}

/**
 * 在 bounds 里围绕 point 随机偏移：每个方向最多偏到离边距离的一半（point 在中心时即目标中间一半的范围），
 * 标准差为最大偏移的一半
 */
export function jitter(point: Point, bounds: Box, rng: Rng = Math.random): Point {
  const axis = (p: number, lo: number, size: number) => {
    const max = Math.max(0, Math.min(p - lo, lo + size - p)) / 2;
    return p + Math.max(-max, Math.min(max, gaussian(rng) * (max / 2)));
  };
  return { x: axis(point.x, bounds.x, bounds.w), y: axis(point.y, bounds.y, bounds.h) };
}

/** 鼠标轨迹：三次贝塞尔曲线，控制点偏离直线；步数随距离增加，先快后慢（缓出），不含起点、终点精确落在 to */
export function mousePath(from: Point, to: Point, rng: Rng = Math.random): Point[] {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const dist = Math.hypot(dx, dy);
  if (dist < 2) return [to];
  // 垂直于直线方向的偏移，最多为距离的 30%
  const nx = -dy / dist;
  const ny = dx / dist;
  const bend = () => between(-0.3, 0.3, rng) * dist;
  const c1 = { x: from.x + dx * between(0.2, 0.4, rng) + nx * bend(), y: from.y + dy * between(0.2, 0.4, rng) + ny * bend() };
  const c2 = { x: from.x + dx * between(0.6, 0.8, rng) + nx * bend(), y: from.y + dy * between(0.6, 0.8, rng) + ny * bend() };
  const steps = Math.round(Math.min(40, Math.max(8, dist / 12)) * between(0.8, 1.2, rng));
  const path: Point[] = [];
  for (let i = 1; i <= steps; i++) {
    const t = 1 - (1 - i / steps) ** 2;
    const m = 1 - t;
    path.push({
      x: m ** 3 * from.x + 3 * m * m * t * c1.x + 3 * m * t * t * c2.x + t ** 3 * to.x,
      y: m ** 3 * from.y + 3 * m * m * t * c1.y + 3 * m * t * t * c2.y + t ** 3 * to.y,
    });
  }
  path[path.length - 1] = to;
  return path;
}

/** 逐字输入时每个字之后的停顿 */
export function typingDelay(ch: string, rng: Rng = Math.random): number {
  let ms = between(70, 160, rng);
  if (/[\s,.，。!?！？;；:：]/.test(ch)) ms += between(40, 120, rng);
  if (rng() < 0.06) ms += between(250, 600, rng);
  return Math.round(ms);
}

const cdpSessions = new WeakMap<Page, Promise<CDPSession>>();

export function cdpFor(page: Page): Promise<CDPSession> {
  let s = cdpSessions.get(page);
  if (!s) {
    s = page.context().newCDPSession(page);
    cdpSessions.set(page, s);
  }
  return s;
}

/** 鼠标上次停在哪（输入坐标）；新页面从视口里随机一点开始 */
const mouseAt = new WeakMap<Page, Point>();

/** H5 身份是不是 Apple 设备（触摸没有压感）。外部 Chrome 不支持自适应，与 sessions.ts 选机型的方式一致 */
function appleTouch(config: AppConfig): boolean {
  const b = config.browser;
  return !mobileProfile({ viewport: b.viewport, responsive: b.kind === 'builtin' && b.responsive }, '0').userAgentMetadata;
}

/** 拟人点按；x、y 为输入坐标（已乘 pointerScale），k 为 pointerScale */
export async function humanTap(ctx: RunContext, x: number, y: number, k: number): Promise<void> {
  const s = await cdpFor(ctx.page);
  const radius = between(6, 11) * k;
  const point = { x, y, radiusX: radius, radiusY: radius * between(0.85, 1.15), rotationAngle: between(0, 90), force: appleTouch(ctx.config) ? 0 : between(0.3, 0.8), id: 1 };
  await s.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [point] });
  await sleep(ctx, between(60, 140));
  await s.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
}

/** 拟人鼠标点击；x、y 为输入坐标 */
export async function humanClick(ctx: RunContext, x: number, y: number): Promise<void> {
  await humanMove(ctx, x, y);
  await sleep(ctx, between(50, 150));
  await ctx.page.mouse.down();
  await sleep(ctx, between(60, 130));
  await ctx.page.mouse.up();
}

/** 鼠标沿轨迹移到输入坐标 (x, y) */
export async function humanMove(ctx: RunContext, x: number, y: number): Promise<void> {
  const page = ctx.page;
  const to = { x, y };
  let from = mouseAt.get(page);
  if (!from) {
    const vp = page.viewportSize() ?? { width: 800, height: 600 };
    from = { x: between(0.2, 0.8) * vp.width, y: between(0.5, 0.9) * vp.height };
    await page.mouse.move(from.x, from.y);
  }
  for (const p of mousePath(from, to)) {
    await page.mouse.move(p.x, p.y);
    await sleep(ctx, between(6, 14));
  }
  mouseAt.set(page, to);
}

/** 逐字键入（焦点已在输入框里） */
export async function humanType(ctx: RunContext, text: string): Promise<void> {
  for (const ch of text) {
    await ctx.page.keyboard.type(ch);
    await sleep(ctx, typingDelay(ch));
  }
}

/** 拟人按键：按下与松开之间有间隔 */
export function humanPress(ctx: RunContext, key: string): Promise<void> {
  return ctx.page.keyboard.press(key, { delay: Math.round(between(50, 120)) });
}

/**
 * 在输入坐标 (x, y) 处合成滚动手势，distance 为向下滚动的 CSS 像素（负数向上）；k 为 pointerScale。
 * H5 为手指滑动（不带惯性，滚动距离准确），Web 为滚轮
 */
export async function humanScroll(ctx: RunContext, x: number, y: number, distance: number, k: number): Promise<void> {
  const s = await cdpFor(ctx.page);
  const touch = ctx.config.browser.pageMode === 'h5';
  await s.send('Input.synthesizeScrollGesture', {
    x,
    y,
    yDistance: -distance * k,
    gestureSourceType: touch ? 'touch' : 'mouse',
    speed: Math.round(between(600, 1200)),
    preventFling: true,
  });
}
