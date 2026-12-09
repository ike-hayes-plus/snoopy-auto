/**
 * 目标定位、遮挡检测、点击与条件判断。
 *
 * - 支持多层 iframe（framePath），跨域 iframe 同样适用。
 * - 坐标统一使用顶层页面视口的 CSS 像素（Playwright boundingBox 已含 iframe 偏移）。
 * - 遮挡检测从顶层文档逐层向内：每层检查点击点处最上层元素是否为下一层 iframe / 目标本身。
 */
import type { CDPSession, Frame, FrameLocator, Locator, Page } from 'playwright-core';
import { hitTestElement, type HitPoint } from '../../inject-script/hit-test';
import { aspectDrift, regionClickPoint } from '../../shared/canvas-coords';
import { matchUrl } from '../../shared/url-matcher';
import { interpolate } from '../../shared/variables';
import type { CanvasRegion, Condition, DomComponent, Target, UrlBinding } from '../../shared/types';
import { fail, ok, type Probe, type RunContext } from './context';

const QUICK = { timeout: 1000 };

type Scope = Page | FrameLocator;

export function scopeFor(page: Page, framePath: readonly string[]): Scope {
  let scope: Scope = page;
  for (const sel of framePath) scope = scope.locator(sel).first().contentFrame();
  return scope;
}

/** 解析出可执行脚本的 Frame；找不到返回 null */
export async function resolveFrame(page: Page, framePath: readonly string[]): Promise<Frame | null> {
  let frame: Frame | null = page.mainFrame();
  for (const sel of framePath) {
    if ((await frame.locator(sel).count()) === 0) return null;
    const handle = await frame.locator(sel).first().elementHandle(QUICK);
    frame = (await handle?.contentFrame()) ?? null;
    await handle?.dispose();
    if (!frame) return null;
  }
  return frame;
}

/** 逐层命中测试；返回遮挡物描述，未被遮挡返回 null */
async function findOccluder(page: Page, framePath: readonly string[], target: Locator, point: HitPoint) {
  let scope: Scope = page;
  let p = point;
  for (const sel of framePath) {
    const iframe = scope.locator(sel).first();
    const r = await iframe.evaluate(hitTestElement, p, QUICK);
    if (!r.hit) return r.occluder ?? '未知元素';
    p = r.inner;
    scope = iframe.contentFrame();
  }
  const r = await target.evaluate(hitTestElement, p, QUICK);
  return r.hit ? null : (r.occluder ?? '未知元素');
}

export function resolveText(ctx: RunContext, template: string): Probe<string> {
  const r = interpolate(template, ctx.config.variables);
  return r.missing.length ? fail(`变量未定义：${r.missing.join('、')}`) : ok(r.text);
}

function checkBinding(ctx: RunContext, binding: UrlBinding): Probe {
  const pattern = resolveText(ctx, binding.pattern);
  if (!pattern.ok) return pattern;
  const url = ctx.page.url();
  return matchUrl(url, { ...binding, pattern: pattern.value })
    ? ok(undefined)
    : fail(`当前页面 ${url} 不匹配绑定网址 ${pattern.value}`);
}

class ConfigError extends Error {}

export function findDom(ctx: RunContext, id: string): DomComponent {
  const c = ctx.config.domComponents.find((x) => x.id === id);
  if (!c) throw new ConfigError(`DOM 组件不存在（${id}）`);
  if (!c.selector.trim()) throw new ConfigError(`DOM 组件「${c.name}」未设置选择器`);
  return c;
}

export function findRegion(ctx: RunContext, id: string): CanvasRegion {
  const r = ctx.config.canvasRegions.find((x) => x.id === id);
  if (!r) throw new ConfigError(`Canvas 区域不存在（${id}）`);
  if (!r.canvasSelector.trim()) throw new ConfigError(`Canvas 区域「${r.name}」未设置宿主 canvas 选择器`);
  return r;
}

export const domLocator = (ctx: RunContext, c: DomComponent) =>
  scopeFor(ctx.page, c.framePath).locator(c.selector).first();

const canvasLocator = (ctx: RunContext, r: CanvasRegion) =>
  scopeFor(ctx.page, r.framePath).locator(r.canvasSelector).first();

export function targetLabel(ctx: RunContext, t: Target): string {
  if (t.kind === 'dom') return `DOM「${ctx.config.domComponents.find((x) => x.id === t.componentId)?.name ?? t.componentId}」`;
  return `Canvas「${ctx.config.canvasRegions.find((x) => x.id === t.regionId)?.name ?? t.regionId}」`;
}

const aspectWarned = new WeakMap<RunContext, Set<string>>();

/** 定位可点击的目标：在绑定页面、已就绪、在可视区且未被遮挡时返回页面点击坐标 */
export async function locateTarget(ctx: RunContext, target: Target): Promise<Probe<HitPoint>> {
  try {
    if (target.kind === 'dom') {
      const c = findDom(ctx, target.componentId);
      const bound = checkBinding(ctx, c.binding);
      if (!bound.ok) return bound;
      const loc = domLocator(ctx, c);
      if ((await loc.count()) === 0) return fail('未找到元素');
      if (!(await loc.isVisible())) return fail('元素不可见');
      await loc.scrollIntoViewIfNeeded(QUICK).catch(() => undefined);
      const box = await loc.boundingBox(QUICK);
      if (!box || box.width === 0 || box.height === 0) return fail('元素尺寸为 0');
      const point = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
      const occluder = await findOccluder(ctx.page, c.framePath, loc, point);
      return occluder ? fail(`被遮挡：${occluder}`) : ok(point);
    }

    const r = findRegion(ctx, target.regionId);
    const bound = checkBinding(ctx, r.binding);
    if (!bound.ok) return bound;
    const loc = canvasLocator(ctx, r);
    if ((await loc.count()) === 0) return fail('未找到宿主 canvas');
    await loc.scrollIntoViewIfNeeded(QUICK).catch(() => undefined);
    const box = await loc.boundingBox(QUICK);
    if (!box || box.width === 0 || box.height === 0) return fail('画布尚未就绪');
    if (r.captureSize && aspectDrift(r.captureSize, { width: box.width, height: box.height }) > 0.02) {
      const warned = aspectWarned.get(ctx) ?? new Set<string>();
      aspectWarned.set(ctx, warned);
      if (!warned.has(r.id)) {
        warned.add(r.id);
        ctx.log('warn', `Canvas「${r.name}」宽高比与采集时不同（采集 ${r.captureSize.width}×${r.captureSize.height}，当前 ${Math.round(box.width)}×${Math.round(box.height)}），点击位置可能偏移`);
      }
    }
    const point = regionClickPoint(r.rect, r.clickPoint, { x: box.x, y: box.y, w: box.width, h: box.height });
    const occluder = await findOccluder(ctx.page, r.framePath, loc, point);
    return occluder ? fail(`被遮挡：${occluder}`) : ok(point);
  } catch (e) {
    if (e instanceof ConfigError) throw e;
    return fail((e as Error).message.split('\n')[0] ?? '定位失败');
  }
}

const cdpSessions = new WeakMap<Page, Promise<CDPSession>>();

function cdpFor(page: Page): Promise<CDPSession> {
  let s = cdpSessions.get(page);
  if (!s) {
    s = page.context().newCDPSession(page);
    cdpSessions.set(page, s);
  }
  return s;
}

/** 在页面坐标处点击；H5 模式发送触摸点按，Web 模式发送鼠标点击 */
export async function clickAt(ctx: RunContext, point: HitPoint): Promise<void> {
  const k = ctx.pointerScale();
  const x = point.x * k;
  const y = point.y * k;
  if (ctx.config.browser.pageMode === 'h5') {
    const s = await cdpFor(ctx.page);
    await s.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
    await s.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  } else {
    await ctx.page.mouse.click(x, y);
  }
}

// ───────────────────────── 条件 ─────────────────────────

export function describeCondition(ctx: RunContext, c: Condition): string {
  const not = c.negate ? '非 ' : '';
  switch (c.kind) {
    case 'domVisible':
      return `${not}${targetLabel(ctx, { kind: 'dom', componentId: c.componentId })} 可见`;
    case 'domText': {
      const op = { equals: '等于', contains: '包含', regex: '匹配' }[c.matchMode];
      return `${not}${targetLabel(ctx, { kind: 'dom', componentId: c.componentId })} 文本${op}「${c.pattern}」`;
    }
    case 'urlMatch':
      return `${not}网址匹配 ${c.binding.pattern}`;
    case 'canvasReady':
      return `${not}${targetLabel(ctx, { kind: 'canvas', regionId: c.regionId })} 画布就绪`;
    case 'script':
      return `${not}脚本 ${c.expression}`;
  }
}

/** 条件当前是否成立（不含取反）；detail 说明不成立的原因 */
async function evaluateRaw(ctx: RunContext, c: Condition): Promise<{ value: boolean; detail: string }> {
  switch (c.kind) {
    case 'domVisible': {
      const comp = findDom(ctx, c.componentId);
      const bound = checkBinding(ctx, comp.binding);
      if (!bound.ok) return { value: false, detail: bound.reason };
      const visible = await domLocator(ctx, comp).isVisible();
      return { value: visible, detail: visible ? '元素可见' : '元素不可见' };
    }
    case 'domText': {
      const comp = findDom(ctx, c.componentId);
      const bound = checkBinding(ctx, comp.binding);
      if (!bound.ok) return { value: false, detail: bound.reason };
      const loc = domLocator(ctx, comp);
      if ((await loc.count()) === 0) return { value: false, detail: '未找到元素' };
      const text = ((await loc.textContent(QUICK)) ?? '').trim();
      const pattern = resolveText(ctx, c.pattern);
      if (!pattern.ok) throw new ConfigError(pattern.reason);
      const value =
        c.matchMode === 'equals'
          ? text === pattern.value
          : c.matchMode === 'contains'
            ? text.includes(pattern.value)
            : new RegExp(pattern.value).test(text);
      return { value, detail: `当前文本「${text.slice(0, 40)}」` };
    }
    case 'urlMatch': {
      const bound = checkBinding(ctx, c.binding);
      return { value: bound.ok, detail: bound.ok ? '网址匹配' : bound.reason };
    }
    case 'canvasReady': {
      const r = findRegion(ctx, c.regionId);
      const bound = checkBinding(ctx, r.binding);
      if (!bound.ok) return { value: false, detail: bound.reason };
      const loc = canvasLocator(ctx, r);
      if ((await loc.count()) === 0) return { value: false, detail: '未找到宿主 canvas' };
      const box = await loc.boundingBox(QUICK);
      const ready = !!box && box.width > 0 && box.height > 0;
      return { value: ready, detail: ready ? '画布已就绪' : '画布尺寸为 0' };
    }
    case 'script': {
      const frame = await resolveFrame(ctx.page, c.framePath);
      if (!frame) return { value: false, detail: '未找到 iframe' };
      const value = Boolean(await frame.evaluate(c.expression));
      return { value, detail: value ? '表达式为真' : '表达式为假' };
    }
  }
}

/** 判断条件（含取反）。配置错误抛出；页面瞬时错误（如跳转中）视为不成立 */
export async function checkCondition(ctx: RunContext, c: Condition): Promise<Probe> {
  let r: { value: boolean; detail: string };
  try {
    r = await evaluateRaw(ctx, c);
  } catch (e) {
    if (e instanceof ConfigError) throw e;
    return fail(`${describeCondition(ctx, c)}：${(e as Error).message.split('\n')[0]}`);
  }
  const value = c.negate ? !r.value : r.value;
  return value ? ok(undefined) : fail(`${describeCondition(ctx, c)} 不成立（${r.detail}）`);
}
