/**
 * 目标定位、遮挡检测、点击与条件判断。
 *
 * - 支持多层 iframe（framePath），跨域 iframe 同样适用。
 * - 坐标统一使用顶层页面视口的 CSS 像素。不用 Playwright boundingBox：它对 iframe 内元素
 *   漏算了 iframe 的边框与内边距，这里逐层累加各 iframe 内容区原点。
 * - 遮挡检测从顶层文档逐层向内：每层检查点击点处最上层元素是否为下一层 iframe / 目标本身。
 */
import type { Frame, FrameLocator, Locator, Page } from 'playwright-core';
import { clientRect, contentOrigin, hitTestElement, type HitPoint } from '../../inject-script/hit-test';
import { aspectDrift, regionClickPoint, toPixelRect } from '../../shared/canvas-coords';
import { getPath, InvalidPatternError, matchValue, preview, toText, type DataOp } from '../../shared/data-match';
import { describeCondition, DOM_STATE_LABEL } from '../../shared/describe';
import { OVERLAY_ATTR } from '../../shared/overlay';
import { matchUrl } from '../../shared/url-matcher';
import { interpolate } from '../../shared/variables';
import type { CanvasRegion, Condition, DomComponent, OcrMode, Target, UrlBinding } from '../../shared/types';
import { fail, ok, type Probe, type RunContext } from './context';
import { matchRatio } from './region-color';
import { contrast, decodePng, encodePng, findTemplate, resize, type Image } from './template-match';
import { cdpFor, humanClick, humanized, humanTap, jitter } from './humanize';

/** 只用到页面与配置的场合（执行器之外也可调用，如界面取色） */
type Env = Pick<RunContext, 'page' | 'config'>;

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

/** 元素在顶层页面视口中的矩形 */
async function pageBox(page: Page, framePath: readonly string[], target: Locator) {
  let scope: Scope = page;
  let ox = 0;
  let oy = 0;
  for (const sel of framePath) {
    const iframe = scope.locator(sel).first();
    const o = await iframe.evaluate(contentOrigin, undefined, QUICK);
    ox += o.x;
    oy += o.y;
    scope = iframe.contentFrame();
  }
  const r = await target.evaluate(clientRect, undefined, QUICK);
  return { x: r.x + ox, y: r.y + oy, w: r.w, h: r.h };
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

/** 替换 {{变量}} 与 {{data.数据名.字段}}（运行数据，取不到视为缺失） */
export function resolveText(ctx: Pick<RunContext, 'config'> & Partial<Pick<RunContext, 'data'>>, template: string): Probe<string> {
  const r = interpolate(template, ctx.config.variables, (name) => {
    if (!name.startsWith('data.') || !ctx.data) return undefined;
    const [key = '', ...path] = name.slice(5).split('.');
    const v = getPath(ctx.data.get(key)?.value, path.join('.'));
    return v === undefined || v === null ? undefined : toText(v);
  });
  if (!r.missing.length) return ok(r.text);
  const data = r.missing.filter((n) => n.startsWith('data.'));
  const vars = r.missing.filter((n) => !n.startsWith('data.'));
  return fail([vars.length ? `变量未定义：${vars.join('、')}` : '', data.length ? `运行数据不存在或已失效：${data.join('、')}` : ''].filter(Boolean).join('；'));
}

export interface DataMatch {
  key: string;
  path: string;
  op: DataOp;
  value: string;
}

/** 判断一条运行数据的值是否满足比较（不检查是否存在） */
export function checkDataValue(ctx: RunContext, m: DataMatch, value: unknown): { value: boolean; detail: string } {
  if (!m.key.trim()) throw new ConfigError('未填写数据名');
  const expected = resolveText(ctx, m.value);
  if (!expected.ok) return { value: false, detail: expected.reason };
  const v = getPath(value, m.path);
  try {
    return { value: matchValue(v, m.op, expected.value), detail: `当前值 ${preview(v)}` };
  } catch (e) {
    if (e instanceof InvalidPatternError) throw new ConfigError(e.message);
    throw e;
  }
}

/** 页面绑定：按绑定指定的那一层框架的网址判断（空为顶层页面）；框架还没出现时不匹配 */
async function checkBinding(ctx: Env, binding: UrlBinding): Promise<Probe> {
  const pattern = resolveText(ctx, binding.pattern);
  if (!pattern.ok) return pattern;
  if (!pattern.value) return ok(undefined);
  const frame = binding.framePath.length ? await resolveFrame(ctx.page, binding.framePath) : ctx.page.mainFrame();
  if (!frame) return fail(`绑定网址所在的框架（${binding.framePath.join(' → ')}）还没有出现`);
  const url = frame.url();
  return matchUrl(url, { ...binding, pattern: pattern.value })
    ? ok(undefined)
    : fail(`当前${binding.framePath.length ? '框架' : '页面'} ${url} 不匹配绑定网址 ${pattern.value}`);
}

export class ConfigError extends Error {}

export function findDom(ctx: RunContext, id: string): DomComponent {
  if (!id) throw new ConfigError('未选择 DOM 组件');
  const c = ctx.config.domComponents.find((x) => x.id === id);
  if (!c) throw new ConfigError(`DOM 组件不存在（${id}）`);
  if (!c.selector.trim()) throw new ConfigError(`DOM 组件「${c.name}」未设置选择器`);
  return c;
}

export function findRegion(ctx: Pick<RunContext, 'config'>, id: string): CanvasRegion {
  if (!id) throw new ConfigError('未选择 Canvas 区域');
  const r = ctx.config.canvasRegions.find((x) => x.id === id);
  if (!r) throw new ConfigError(`Canvas 区域不存在（${id}）`);
  if (!r.canvasSelector.trim()) throw new ConfigError(`Canvas 区域「${r.name}」未设置宿主 canvas 选择器`);
  return r;
}

export const domLocator = (ctx: RunContext, c: DomComponent) =>
  scopeFor(ctx.page, c.framePath).locator(c.selector).first();

const canvasLocator = (ctx: Env, r: CanvasRegion) =>
  scopeFor(ctx.page, r.framePath).locator(r.canvasSelector).first();

const aspectWarned = new WeakMap<RunContext, Set<string>>();

/** 定位可点击的目标：在绑定页面、已就绪、在可视区且未被遮挡时返回页面点击坐标 */
export async function locateTarget(ctx: RunContext, target: Target): Promise<Probe<HitPoint>> {
  try {
    if (target.kind === 'dom') {
      const c = findDom(ctx, target.componentId);
      const bound = await checkBinding(ctx, c.binding);
      if (!bound.ok) return bound;
      const loc = domLocator(ctx, c);
      if ((await loc.count()) === 0) return fail('未找到元素');
      if (!(await loc.isVisible())) return fail('元素不可见');
      await loc.scrollIntoViewIfNeeded(QUICK).catch(() => undefined);
      const box = await pageBox(ctx.page, c.framePath, loc);
      if (box.w === 0 || box.h === 0) return fail('元素尺寸为 0');
      const center = { x: box.x + box.w / 2, y: box.y + box.h / 2 };
      // 拟人：落点在元素中间一带随机偏一点（遮挡按实际落点判断）
      const point = humanized(ctx.config) ? jitter(center, box) : center;
      const occluder = await findOccluder(ctx.page, c.framePath, loc, point);
      return occluder ? fail(`被遮挡：${occluder}`) : ok(point);
    }

    const r = findRegion(ctx, target.regionId);
    const bound = await checkBinding(ctx, r.binding);
    if (!bound.ok) return bound;
    const loc = canvasLocator(ctx, r);
    if ((await loc.count()) === 0) return fail('未找到宿主 canvas');
    await loc.scrollIntoViewIfNeeded(QUICK).catch(() => undefined);
    const box = await pageBox(ctx.page, r.framePath, loc);
    if (box.w === 0 || box.h === 0) return fail('画布尚未就绪');
    if (r.template) {
      const found = await findRegionImage(ctx, r, box);
      if (!found.ok) return found;
      const { at, score } = found.value;
      if (score < r.template.threshold) return fail(`画面里没找到「${r.name}」的图像（最高相似度 ${score.toFixed(2)}，需 ≥${r.template.threshold}）`);
      const exact = { x: at.x + at.w * r.clickPoint.x, y: at.y + at.h * r.clickPoint.y };
      const point = humanized(ctx.config) ? jitter(exact, at) : exact;
      const occluder = await findOccluder(ctx.page, r.framePath, loc, point);
      return occluder ? fail(`被遮挡：${occluder}`) : ok(point);
    }
    if (r.captureSize && aspectDrift(r.captureSize, { width: box.w, height: box.h }) > 0.02) {
      const warned = aspectWarned.get(ctx) ?? new Set<string>();
      aspectWarned.set(ctx, warned);
      if (!warned.has(r.id)) {
        warned.add(r.id);
        ctx.log('warn', `Canvas「${r.name}」宽高比与采集时不同（采集 ${r.captureSize.width}×${r.captureSize.height}，当前 ${Math.round(box.w)}×${Math.round(box.h)}），点击位置可能偏移`);
      }
    }
    const exact = regionClickPoint(r.rect, r.clickPoint, box);
    let point = exact;
    if (humanized(ctx.config)) {
      const px = toPixelRect(r.rect, { width: box.w, height: box.h });
      point = jitter(exact, { x: box.x + px.x, y: box.y + px.y, w: px.w, h: px.h });
    }
    const occluder = await findOccluder(ctx.page, r.framePath, loc, point);
    return occluder ? fail(`被遮挡：${occluder}`) : ok(point);
  } catch (e) {
    if (e instanceof ConfigError) throw e;
    return fail((e as Error).message.split('\n')[0] ?? '定位失败');
  }
}

type Box = { x: number; y: number; w: number; h: number };

/**
 * 画布上一块（相对画布的比例矩形）的截图，截图时隐藏标记层。
 * 截图只能截到可视范围内：先与可视范围取交集，返回的 clip 就是实际截到的范围（页面 CSS 坐标），partial 表示有一部分在外面
 */
async function canvasShot(env: Env, rect: { x: number; y: number; w: number; h: number }, box: Box, inset: number) {
  const px = toPixelRect(rect, { width: box.w, height: box.h });
  const d = Math.min(inset, px.w / 4, px.h / 4);
  const want = { x: box.x + px.x + d, y: box.y + px.y + d, width: px.w - 2 * d, height: px.h - 2 * d };
  const vp = await env.page.evaluate(() => ({ w: visualViewport?.width ?? innerWidth, h: visualViewport?.height ?? innerHeight }));
  const x = Math.max(want.x, 0);
  const y = Math.max(want.y, 0);
  const clip = { x, y, width: Math.min(want.x + want.width, vp.w) - x, height: Math.min(want.y + want.height, vp.h) - y };
  if (clip.width < 1 || clip.height < 1) return null;
  const png = await env.page.screenshot({ clip, timeout: 5000, style: `[${OVERLAY_ATTR}] { visibility: hidden !important; }` });
  const partial = clip.width < want.width - 0.5 || clip.height < want.height - 0.5;
  return { png, clip, partial };
}

async function regionCanvas(env: Env, r: CanvasRegion): Promise<Probe<{ loc: Locator; box: Box }>> {
  const bound = await checkBinding(env, r.binding);
  if (!bound.ok) return bound;
  const loc = canvasLocator(env, r);
  if ((await loc.count()) === 0) return fail('未找到宿主 canvas');
  await loc.scrollIntoViewIfNeeded(QUICK).catch(() => undefined);
  const box = await pageBox(env.page, r.framePath, loc);
  if (box.w === 0 || box.h === 0) return fail('画布尚未就绪');
  return ok({ loc, box });
}

/** 区域截图（PNG）。四周各内缩少许，避开区域边缘的抗锯齿与描边 */
export async function regionShot(env: Env, r: CanvasRegion): Promise<Probe<Buffer>> {
  const c = await regionCanvas(env, r);
  if (!c.ok) return c;
  const shot = await canvasShot(env, r.rect, c.value.box, 3);
  return shot ? ok(shot.png) : fail('区域太小或不在可视范围内');
}

/** 截图缩到 CSS 像素大小（与设备像素比无关） */
function cssImage(png: Buffer, clip: { width: number; height: number }): Image {
  return resize(decodePng(png), Math.max(1, Math.round(clip.width)), Math.max(1, Math.round(clip.height)));
}

/** 识别区域里的文字（OCR） */
export async function readRegionText(ctx: RunContext, r: CanvasRegion, mode: OcrMode): Promise<Probe<string>> {
  if (!ctx.ocr) throw new ConfigError('文字识别不可用');
  const c = await regionCanvas(ctx, r);
  if (!c.ok) return c;
  const shot = await canvasShot(ctx, r.rect, c.value.box, 1);
  if (!shot) return fail('区域太小或不在可视范围内');
  return ok(await ctx.ocr(shot.png, mode));
}

/** 文字与 pattern（可含 {{变量}}）按方式比较 */
function textMatches(ctx: RunContext, text: string, raw: string, mode: 'equals' | 'contains' | 'regex'): boolean {
  const pattern = resolveText(ctx, raw);
  if (!pattern.ok) throw new ConfigError(pattern.reason);
  if (mode === 'equals') return text === pattern.value;
  if (mode === 'contains') return text.includes(pattern.value);
  try {
    return new RegExp(pattern.value).test(text);
  } catch {
    throw new ConfigError(`正则表达式不正确：${pattern.value}`);
  }
}

/** 模板最大边长（CSS 像素）与最低对比度 */
export const MAX_TEMPLATE_SIDE = 300;
const MIN_TEMPLATE_CONTRAST = 6;

/** 截取区域当前画面作为图像模板 */
export async function captureTemplate(env: Env, r: CanvasRegion): Promise<{ png: string; canvasWidth: number }> {
  const c = await regionCanvas(env, r);
  if (!c.ok) throw new Error(c.reason);
  const shot = await canvasShot(env, r.rect, c.value.box, 0);
  if (!shot || shot.clip.width < 4 || shot.clip.height < 4) throw new Error('区域太小（至少 4×4）或不在可视范围内');
  if (shot.partial) throw new Error('区域有一部分在可视范围外，截不全：把画面滚动到区域完整可见再截取');
  if (shot.clip.width > MAX_TEMPLATE_SIDE || shot.clip.height > MAX_TEMPLATE_SIDE) {
    throw new Error(`区域太大（${Math.round(shot.clip.width)}×${Math.round(shot.clip.height)}，最大 ${MAX_TEMPLATE_SIDE}×${MAX_TEMPLATE_SIDE}）：把区域框小一点，只包住要找的图案`);
  }
  const img = cssImage(shot.png, shot.clip);
  if (contrast(img) < MIN_TEMPLATE_CONTRAST) throw new Error('区域里几乎是纯色，没有可找的图案；判断颜色用「Canvas 区域颜色」条件');
  return { png: encodePng(img).toString('base64'), canvasWidth: c.value.box.w };
}

/** 解码过的模板（按 base64 缓存，轮询时不必每次解码） */
const templates = new Map<string, Image>();
function templateImage(png: string): Image {
  let img = templates.get(png);
  if (!img) {
    img = decodePng(Buffer.from(png, 'base64'));
    if (templates.size >= 32) templates.delete(templates.keys().next().value!);
    templates.set(png, img);
  }
  return img;
}

/** 在搜索范围里找区域的模板图像：返回最相似的位置（页面 CSS 坐标）与相似度 */
async function findRegionImage(env: Env, r: CanvasRegion, box: Box): Promise<Probe<{ at: Box; score: number }>> {
  const t = r.template!;
  const area =
    t.search === 'canvas'
      ? { x: 0, y: 0, w: 1, h: 1 }
      : (() => {
          const x = Math.max(0, r.rect.x - r.rect.w);
          const y = Math.max(0, r.rect.y - r.rect.h);
          return { x, y, w: Math.min(1, r.rect.x + 2 * r.rect.w) - x, h: Math.min(1, r.rect.y + 2 * r.rect.h) - y };
        })();
  const shot = await canvasShot(env, area, box, 0);
  if (!shot) return fail('搜索范围太小或不在可视范围内');
  const scale = box.w / t.canvasWidth;
  const raw = templateImage(t.png);
  const tw = Math.round(raw.w * scale);
  const th = Math.round(raw.h * scale);
  if (tw < 4 || th < 4) return fail('画布缩得太小，模板不到 4 像素');
  const m = findTemplate(cssImage(shot.png, shot.clip), resize(raw, tw, th));
  if (!m) return fail('搜索范围比模板还小');
  return ok({ at: { x: shot.clip.x + m.x, y: shot.clip.y + m.y, w: tw, h: th }, score: m.score });
}

/**
 * 拟人滚动的落点（页面坐标）：容器元素、指定框架的 iframe 或整个视口的中间一带。
 * 容器不可见、框架还没出现时抛错
 */
export async function scrollPoint(ctx: RunContext, container: DomComponent | null, framePath: readonly string[]): Promise<HitPoint> {
  let box: { x: number; y: number; w: number; h: number };
  if (container) {
    box = await pageBox(ctx.page, container.framePath, domLocator(ctx, container));
  } else if (framePath.length) {
    let scope: Scope = ctx.page;
    for (const sel of framePath.slice(0, -1)) scope = scope.locator(sel).first().contentFrame();
    box = await pageBox(ctx.page, framePath.slice(0, -1), scope.locator(framePath[framePath.length - 1]!).first());
  } else {
    const vp = await ctx.page.evaluate(() => ({ w: innerWidth, h: innerHeight }));
    box = { x: 0, y: 0, ...vp };
  }
  if (box.w === 0 || box.h === 0) throw new Error('要滚动的区域尺寸为 0');
  return jitter({ x: box.x + box.w / 2, y: box.y + box.h / 2 }, box);
}

/** 在页面坐标处点击；H5 模式发送触摸点按，Web 模式发送鼠标点击。开了反检测时按真人的方式（见 humanize.ts） */
export async function clickAt(ctx: RunContext, point: HitPoint): Promise<void> {
  const k = ctx.pointerScale();
  const x = point.x * k;
  const y = point.y * k;
  const h5 = ctx.config.browser.pageMode === 'h5';
  if (humanized(ctx.config)) return h5 ? humanTap(ctx, x, y, k) : humanClick(ctx, x, y);
  if (h5) {
    const s = await cdpFor(ctx.page);
    await s.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
    await s.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  } else {
    await ctx.page.mouse.click(x, y);
  }
}

// ───────────────────────── 条件 ─────────────────────────

/** 条件当前是否成立（不含取反）；detail 说明不成立的原因 */
async function evaluateRaw(ctx: RunContext, c: Condition): Promise<{ value: boolean; detail: string }> {
  switch (c.kind) {
    case 'domVisible': {
      const comp = findDom(ctx, c.componentId);
      const bound = await checkBinding(ctx, comp.binding);
      if (!bound.ok) return { value: false, detail: bound.reason };
      const visible = await domLocator(ctx, comp).isVisible();
      return { value: visible, detail: visible ? '元素可见' : '元素不可见' };
    }
    case 'domText': {
      const comp = findDom(ctx, c.componentId);
      const bound = await checkBinding(ctx, comp.binding);
      if (!bound.ok) return { value: false, detail: bound.reason };
      const loc = domLocator(ctx, comp);
      if (c.read === 'attr' && !c.attr.trim()) throw new ConfigError(`未填写「${comp.name}」要比较的属性名`);
      if ((await loc.count()) === 0) return { value: false, detail: '未找到元素' };
      let text: string;
      if (c.read === 'value') text = await loc.inputValue(QUICK).catch(() => {
        throw new ConfigError(`「${comp.name}」不是输入框、文本框或下拉框，读不了值`);
      });
      else if (c.read === 'attr') {
        const v = await loc.getAttribute(c.attr.trim(), QUICK);
        if (v === null) return { value: false, detail: `没有属性 ${c.attr.trim()}` };
        text = v;
      } else text = ((await loc.textContent(QUICK)) ?? '').trim();
      const value = textMatches(ctx, text, c.pattern, c.matchMode);
      return { value, detail: `当前${c.read === 'value' ? '值' : c.read === 'attr' ? `属性 ${c.attr.trim()}` : '文本'}「${text.slice(0, 40)}」` };
    }
    case 'domCount': {
      const comp = findDom(ctx, c.componentId);
      const bound = await checkBinding(ctx, comp.binding);
      if (!bound.ok) return { value: false, detail: bound.reason };
      const n = await scopeFor(ctx.page, comp.framePath).locator(comp.selector).count();
      const value = c.op === 'eq' ? n === c.count : c.op === 'gte' ? n >= c.count : n <= c.count;
      return { value, detail: `当前 ${n} 个` };
    }
    case 'domState': {
      const comp = findDom(ctx, c.componentId);
      const bound = await checkBinding(ctx, comp.binding);
      if (!bound.ok) return { value: false, detail: bound.reason };
      const loc = domLocator(ctx, comp);
      if ((await loc.count()) === 0) return { value: false, detail: '未找到元素' };
      const value =
        c.state === 'enabled'
          ? await loc.isEnabled(QUICK)
          : c.state === 'checked'
            ? await loc.isChecked(QUICK)
            : c.state === 'editable'
              ? await loc.isEditable(QUICK)
              : await loc.evaluate((el) => el === (el.getRootNode() as Document | ShadowRoot).activeElement, undefined, QUICK);
      return { value, detail: `${value ? '' : '不'}${DOM_STATE_LABEL[c.state]}` };
    }
    case 'urlMatch': {
      const bound = await checkBinding(ctx, c.binding);
      return { value: bound.ok, detail: bound.ok ? '网址匹配' : bound.reason };
    }
    case 'canvasReady': {
      const r = findRegion(ctx, c.regionId);
      const bound = await checkBinding(ctx, r.binding);
      if (!bound.ok) return { value: false, detail: bound.reason };
      const loc = canvasLocator(ctx, r);
      if ((await loc.count()) === 0) return { value: false, detail: '未找到宿主 canvas' };
      const box = await loc.boundingBox(QUICK);
      const ready = !!box && box.width > 0 && box.height > 0;
      return { value: ready, detail: ready ? '画布已就绪' : '画布尺寸为 0' };
    }
    case 'regionImage': {
      const r = findRegion(ctx, c.regionId);
      if (!r.template) throw new ConfigError(`Canvas 区域「${r.name}」还没有图像模板（在区域里点“截取模板”）`);
      const canvas = await regionCanvas(ctx, r);
      if (!canvas.ok) return { value: false, detail: canvas.reason };
      const found = await findRegionImage(ctx, r, canvas.value.box);
      if (!found.ok) return { value: false, detail: found.reason };
      const { score } = found.value;
      return { value: score >= r.template.threshold, detail: `最高相似度 ${score.toFixed(2)}，需 ≥${r.template.threshold}` };
    }
    case 'regionText': {
      const r = findRegion(ctx, c.regionId);
      const read = await readRegionText(ctx, r, c.mode);
      if (!read.ok) return { value: false, detail: read.reason };
      return { value: textMatches(ctx, read.value, c.pattern, c.matchMode), detail: `识别出「${read.value.slice(0, 40)}」` };
    }
    case 'regionColor': {
      const r = findRegion(ctx, c.regionId);
      if (!c.color) throw new ConfigError(`未设置「${r.name}」的目标颜色`);
      const shot = await regionShot(ctx, r);
      if (!shot.ok) return { value: false, detail: shot.reason };
      const ratio = matchRatio(shot.value, c.color, c.tolerance);
      return { value: ratio >= c.minRatio, detail: `接近 ${c.color} 的像素占 ${Math.round(ratio * 100)}%，需 ≥${Math.round(c.minRatio * 100)}%` };
    }
    case 'data': {
      if (!c.key.trim()) throw new ConfigError('未填写数据名');
      if (!ctx.data) return { value: false, detail: '运行数据不可用' };
      const entry = ctx.data.get(c.key);
      if (!entry) return { value: false, detail: `数据「${c.key}」不存在或已失效` };
      return checkDataValue(ctx, c, entry.value);
    }
    case 'script': {
      if (!c.expression.trim()) throw new ConfigError('脚本表达式为空');
      const frame = await resolveFrame(ctx.page, c.framePath);
      if (!frame) return { value: false, detail: '未找到 iframe' };
      // 表达式中用到 data 时，把运行数据作为参数传入（经 CDP 求值，不受页面 CSP 限制）
      const expr = /\bdata\b/.test(c.expression) && ctx.data ? `((data) => (${c.expression}))(${JSON.stringify(ctx.data.values())})` : c.expression;
      const value = Boolean(await frame.evaluate(expr));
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
    return fail(`${describeCondition(ctx.config, c)}：${(e as Error).message.split('\n')[0]}`);
  }
  const value = c.negate ? !r.value : r.value;
  return value ? ok(undefined) : fail(`${describeCondition(ctx.config, c)} 不成立（${r.detail}）`);
}
