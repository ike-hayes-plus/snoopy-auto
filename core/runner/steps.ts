/**
 * 单个步骤的执行。失败时抛出带中文原因的 Error；失败策略由 flow-runner 处理。
 */
import { mkdir, stat } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import type { FileChooser } from 'playwright-core';
import { getPath, preview } from '../../shared/data-match';
import { uploadFiles } from '../../shared/describe';
import type { DomComponent, Step, Target } from '../../shared/types';
import type { DataEntry } from '../runtime-data';
import type { HitPoint } from '../../inject-script/hit-test';
import { fail, ObserveStop, ok, poll, sleep, StopError, type Probe, type RunContext, type StepComputeJob } from './context';
import { PopupGuard, popupEnabled } from './popup-guard';
import { humanized, humanMove, humanPress, humanScroll, humanType } from './humanize';
import { checkBinding, checkCondition, checkDataValue, clickAt, ConfigError, domLocator, findDom, findRegion, locateTarget, readRegionText, resolveFrame, resolveText, sameSpot, scrollPoint } from './targets';
import { t } from '../../shared/i18n';

const ACTION_POLL_MS = 200;
/** 点一下超过这么久，日志里写明等在哪 */
const SLOW_CLICK_MS = 1000;
/** 等待数据更新：匹配由写入事件触发，这里只决定发现匹配后的响应延迟 */
const DATA_POLL_MS = 50;

function requireData(ctx: Pick<RunContext, 'data'>) {
  if (!ctx.data) throw new Error(t('运行数据不可用（请先打开浏览器）', 'Runtime data unavailable (open the browser first)'));
  return ctx.data;
}

function must<T>(p: Probe<T>): T {
  if (!p.ok) throw new Error(p.reason);
  return p.value;
}

/** 延时时长：maxDurationMs 大于 durationMs 时在两者之间随机（含两端） */
export function sleepDuration(step: { durationMs: number; maxDurationMs: number }, random = Math.random): number {
  if (step.maxDurationMs <= step.durationMs) return step.durationMs;
  return step.durationMs + Math.floor(random() * (step.maxDurationMs - step.durationMs + 1));
}

/** 计算任务：脚本代码、全部库脚本、运行数据快照、当前变量 */
export function computeJob(ctx: Pick<RunContext, 'config' | 'data' | 'observing'>, script: { name: string; code: string }): StepComputeJob {
  const libs: Record<string, string> = {};
  for (const s of ctx.config.scripts) {
    const name = s.name.trim();
    if (s.timing !== 'library' || !name) continue;
    if (Object.hasOwn(libs, name)) throw new Error(t(`有多个库名为「${name}」，lib() 无法确定用哪一个，请改名`, `Multiple libraries are named "${name}", so lib() can't tell which to use; rename them`));
    libs[name] = s.code;
  }
  return {
    script: script.name,
    code: script.code,
    libs,
    data: ctx.data?.values() ?? {},
    vars: Object.fromEntries(ctx.config.variables.filter((v) => v.name.trim()).map((v) => [v.name.trim(), v.value])),
    observing: ctx.observing(),
  };
}

/** 计算结果的日志描述：决策显示执行与否和理由，其他显示预览 */
/** 计算脚本的结果在日志里怎么写；null = 没什么可说的（没有返回值，或 decide() / skip() 没写理由），日志只进文件 */
export function describeResult(value: unknown): string | null {
  if (value && typeof value === 'object' && 'act' in value) {
    const d = value as { act: unknown; reason?: unknown };
    if (!d.reason) return null;
    return d.act ? String(d.reason) : t(`不执行，${String(d.reason)}`, `not acting: ${String(d.reason)}`);
  }
  return value === undefined ? null : t(`返回：${preview(value, 300)}`, `returned: ${preview(value, 300)}`);
}

export const describePlan = (plan: PlanItem[]) => plan.map((p) => `${p.name}${p.times > 1 ? ` ×${p.times}` : ''}`).join(' → ');

export const MAX_PLAN_CLICKS = 200;

interface PlanItem {
  name: string;
  target: Target;
  /** 这个 DOM 组件可见时才点 */
  when: DomComponent | null;
  /** 轮到它时这个 DOM 组件已经可见，就跳过这一项 */
  unless: DomComponent | null;
  times: number;
  delayMs: number;
}

/**
 * 读取并校验点击计划：返回点击项，或不点击时的说明（已决定不点击、计划为空）。
 * 组件名同时匹配 DOM 组件与 Canvas 区域、找不到、次数不合法时抛错。
 */
export function readPlan(ctx: Pick<RunContext, 'config' | 'data'>, step: { key: string; path: string }): PlanItem[] | string {
  const key = step.key.trim();
  if (!key) throw new Error(t('未填写数据名', 'Data name not filled in'));
  const entry = requireData(ctx).get(key);
  if (!entry) throw new Error(t(`运行数据「${key}」不存在或已失效`, `Runtime data "${key}" doesn't exist or has expired`));
  const value = entry.value as { act?: unknown; reason?: unknown } | null;
  if (value && typeof value === 'object' && value.act === false) return t('已决定不点击', 'decided not to click'); // 理由在做决定的那一步写过了
  const raw = step.path.trim() ? getPath(entry.value, step.path.trim()) : entry.value;
  if (raw === undefined || raw === null || (Array.isArray(raw) && raw.length === 0)) return t('点击计划为空', 'the click plan is empty');
  if (!Array.isArray(raw)) throw new Error(
      t(
        `「${key}${step.path ? `.${step.path}` : ''}」应为数组，如 [{ click: '组件名', times: 2 }]`,
        `"${key}${step.path ? `.${step.path}` : ''}" should be an array, e.g. [{ click: 'component name', times: 2 }]`,
      ),
    );
  let total = 0;
  const items = raw.map((it, i): PlanItem => {
    const where = t(`第 ${i + 1} 项`, ` item ${i + 1}`);
    const o = (typeof it === 'string' ? { click: it } : it) as { click?: unknown; times?: unknown; delayMs?: unknown; when?: unknown; unless?: unknown } | null;
    if (!o || typeof o !== 'object' || typeof o.click !== 'string' || !o.click.trim()) throw new Error(t(`点击计划${where}缺少 click（组件名）`, `Click plan${where} is missing click (component name)`));
    const name = o.click.trim();
    const times = o.times === undefined ? 1 : Number(o.times);
    if (!Number.isInteger(times) || times < 1 || times > 50) throw new Error(t(`点击计划${where}「${name}」的 times 应为 1–50 的整数`, `Click plan${where} "${name}": times should be an integer from 1 to 50`));
    const delayMs = o.delayMs === undefined ? 0 : Number(o.delayMs);
    if (!Number.isFinite(delayMs) || delayMs < 0 || delayMs > 60_000) throw new Error(t(`点击计划${where}「${name}」的 delayMs 应在 0–60000 之间`, `Click plan${where} "${name}": delayMs should be between 0 and 60000`));
    const doms = ctx.config.domComponents.filter((c) => c.name.trim() === name);
    const regions = ctx.config.canvasRegions.filter((r) => r.name.trim() === name);
    if (doms.length + regions.length === 0) throw new Error(t(`点击计划${where}：找不到名为「${name}」的 DOM 组件或 Canvas 区域`, `Click plan${where}: no DOM component or Canvas region named "${name}"`));
    if (doms.length + regions.length > 1) throw new Error(t(`点击计划${where}：有多个组件名为「${name}」，请改成不重复的名称`, `Click plan${where}: multiple components are named "${name}"; give them unique names`));
    const dom = (field: 'when' | 'unless') => {
      if (o[field] === undefined) return null;
      const found = ctx.config.domComponents.filter((c) => c.name.trim() === o[field]);
      if (found.length !== 1) throw new Error(t(`点击计划${where}「${name}」的 ${field} 应为一个不重名的 DOM 组件：${String(o[field])}`, `Click plan${where} "${name}": ${field} should name exactly one DOM component: ${String(o[field])}`));
      return found[0]!;
    };
    total += times;
    return { name, times, delayMs, when: dom('when'), unless: dom('unless'), target: doms[0] ? { kind: 'dom', componentId: doms[0].id } : { kind: 'canvas', regionId: regions[0]!.id } };
  });
  if (total > MAX_PLAN_CLICKS) throw new Error(t(`点击计划共 ${total} 次点击，超过上限 ${MAX_PLAN_CLICKS}`, `Click plan has ${total} clicks, over the limit of ${MAX_PLAN_CLICKS}`));
  return items;
}

/** 一次点击花的时间：定位期间各种原因等了多久、页面最慢一次多久才应答，写日志用 */
class ClickTrace {
  private readonly began = Date.now();
  private readonly waits = new Map<string, number>();
  private slowest = 0;
  private ms = 0;

  async probe<T>(fn: () => Promise<Probe<T>>): Promise<Probe<T>> {
    const at = Date.now();
    const r = await fn();
    const took = Date.now() - at;
    this.slowest = Math.max(this.slowest, took);
    if (!r.ok) this.waits.set(r.reason, (this.waits.get(r.reason) ?? 0) + took + ACTION_POLL_MS);
    return r;
  }

  end(): this {
    this.ms = Date.now() - this.began;
    return this;
  }

  /** 如「0.3」；超过 1 秒的带上原因 */
  toString(): string {
    const s = (ms: number) => (ms / 1000).toFixed(1);
    if (this.ms < SLOW_CLICK_MS) return s(this.ms);
    const why = [...this.waits].map(([reason, ms]) => t(`${reason} ${s(ms)} 秒`, `${reason} ${s(ms)}s`));
    return `${s(this.ms)}${t('（', ' (')}${[...why, t(`页面最慢 ${s(this.slowest)} 秒应答`, `slowest page reply ${s(this.slowest)}s`)].join(t('；', '; '))}${t('）', ')')}`;
  }
}

/** 拟人滚动没生效、改用脚本滚动的提示：每次运行只写一次 */
const scrollFallbackWarned = new WeakSet<RunContext>();

/** 上传步骤的文件路径：填好变量并确认都在 */
async function resolveUploads(ctx: RunContext, files: string): Promise<string[]> {
  // 运行数据可以由被测页面写入，不能让页面决定传本机的哪个文件
  if (/\{\{\s*data\./.test(files)) throw new ConfigError(t('上传的文件不能用运行数据（{{data.…}}）指定', "Files to upload can't come from runtime data ({{data.…}})"));
  const paths = uploadFiles(must(resolveText(ctx, files))).map((f) => resolve(f));
  if (!paths.length) throw new ConfigError(t('没有选择要上传的文件', 'No file chosen to upload'));
  for (const p of paths) {
    const s = await stat(p).catch(() => null);
    if (!s?.isFile()) throw new ConfigError(t(`找不到要上传的文件：${p}`, `File to upload not found: ${p}`));
  }
  return paths;
}

/** 执行一步；返回的说明（结果、数据等）接在“完成”后面写进日志 */
export async function executeStep(ctx: RunContext, step: Step, guard: PopupGuard): Promise<string | void> {
  const guardOn = popupEnabled(ctx, step.autoClosePopup);
  const sweep = async () => {
    if (guardOn) await guard.sweep();
  };
  const shows = (when: DomComponent | null) => !when || domLocator(ctx, when).isVisible().catch(() => false);
  const locate = (target: Target, when: DomComponent | null = null, trace?: ClickTrace) => {
    const probe = async () => {
      await sweep();
      if (!(await shows(when))) return fail(t(`「${when!.name}」没有出现，不点击`, `"${when!.name}" isn't visible, so nothing is clicked`));
      return locateTarget(ctx, target);
    };
    return poll(ctx, step.timeoutMs, ACTION_POLL_MS, () => (trace ? trace.probe(probe) : probe()));
  };
  /** 定位要花时间，期间可能开启了观察模式：受它控制的步骤在真正点下去之前再查一次 */
  const checkObserve = (detail = '') => {
    if (step.observed && ctx.observing()) throw new ObserveStop(t(`已开启观察模式，不再点击${detail}`, `observe mode was turned on; no more clicks${detail}`));
  };
  /** 定位后点击。拟人的鼠标移动要几百毫秒，期间可能弹出遮挡：先移过去，再重新定位（重查遮挡、关弹窗）后点 */
  const locateAndClick = async (target: Target, detail?: string, when: DomComponent | null = null, trace?: ClickTrace): Promise<HitPoint> => {
    let point = await locate(target, when, trace);
    if (humanized(ctx.config) && ctx.config.browser.pageMode !== 'h5') {
      const k = ctx.pointerScale();
      await humanMove(ctx, point.x * k, point.y * k);
      point = await locate(target, when, trace);
    }
    checkObserve(detail);
    await clickAt(ctx, point);
    return point;
  };
  /** 连着点同一个目标：第一下之后只确认前提还在、落点没被挡住就点；确认不了的照常重新定位 */
  const clickAgain = async (target: Target, detail: string, when: DomComponent | null, last: HitPoint, trace: ClickTrace): Promise<HitPoint> => {
    await ctx.waitIfPaused();
    if (ctx.signal.aborted) throw new StopError();
    const [ready, point] = await Promise.all([shows(when), sameSpot(ctx, target, last)]);
    if (!ready || !point) return locateAndClick(target, detail, when, trace);
    checkObserve(detail);
    await clickAt(ctx, point);
    return point;
  };

  switch (step.type) {
    case 'navigate': {
      const url = must(resolveText(ctx, step.url));
      await ctx.page.goto(url, { timeout: step.timeoutMs, waitUntil: 'domcontentloaded' });
      return;
    }

    case 'click':
      await locateAndClick(step.target);
      return;

    case 'input': {
      const value = must(resolveText(ctx, step.value));
      const target: Target = { kind: 'dom', componentId: step.componentId };
      const loc = domLocator(ctx, findDom(ctx, step.componentId));
      if (humanized(ctx.config)) {
        // 拟人：点进输入框，清空用全选 + 退格，再逐字键入
        await locateAndClick(target);
        await loc.focus({ timeout: step.timeoutMs });
        // 不是 input / textarea（如 contenteditable）时读不出值，照样全选退格
        if (step.clear && (await loc.inputValue({ timeout: step.timeoutMs }).catch(() => null)) !== '') {
          await loc.selectText({ timeout: step.timeoutMs });
          await humanPress(ctx, 'Backspace');
        }
        await humanType(ctx, value);
        return;
      }
      await locate(target);
      if (step.clear) await loc.fill(value, { timeout: step.timeoutMs });
      else await loc.pressSequentially(value, { timeout: step.timeoutMs });
      return;
    }

    case 'select': {
      const want = must(resolveText(ctx, step.option)).trim();
      if (!want) throw new ConfigError(t('没有填写要选的选项', 'No option filled in'));
      const comp = findDom(ctx, step.componentId);
      const loc = domLocator(ctx, comp);
      // 选项可能是后加载的：没有时接着等
      const index = await poll(ctx, step.timeoutMs, ACTION_POLL_MS, async () => {
        await sweep();
        const at = await locateTarget(ctx, { kind: 'dom', componentId: comp.id });
        if (!at.ok) return at;
        const r = await loc.evaluate((el, want) => {
          if (!(el instanceof HTMLSelectElement)) return null;
          const all = [...el.options].map((o) => ({ label: o.label.replace(/\s+/g, ' ').trim(), value: o.value, off: o.disabled || !!o.closest('optgroup')?.disabled }));
          const i = all.findIndex((o) => o.label === want);
          const index = i >= 0 ? i : all.findIndex((o) => o.value === want);
          return { index, off: !!all[index]?.off || el.disabled, labels: all.slice(0, 20).map((o) => o.label || o.value) };
        }, want);
        if (!r) throw new ConfigError(t(`「${comp.name}」不是网页自带的下拉框，请用点击步骤：先点开，再点选项`, `"${comp.name}" isn't a native dropdown; use click steps instead: open it, then click the option`));
        if (r.index < 0) return fail(t(`没有选项「${want}」，现有：${r.labels.join('、')}`, `No option "${want}"; available: ${r.labels.join(', ')}`));
        return r.off ? fail(t(`选项「${want}」不可选`, `Option "${want}" is disabled`)) : ok(r.index);
      });
      checkObserve();
      await loc.selectOption({ index }, { timeout: step.timeoutMs });
      return;
    }

    case 'upload': {
      const files = await resolveUploads(ctx, step.files);
      const comp = findDom(ctx, step.componentId);
      const loc = domLocator(ctx, comp);
      // 文件框常常藏着、由按钮打开，所以只要求它在，不要求看得见
      const direct = await poll(ctx, step.timeoutMs, ACTION_POLL_MS, async () => {
        await sweep();
        const bound = await checkBinding(ctx, comp.binding);
        if (!bound.ok) return bound;
        if ((await loc.count()) === 0) return fail(t('未找到元素', 'Element not found'));
        return ok(
          await loc.evaluate((el) => {
            const input = el instanceof HTMLLabelElement ? el.control : el;
            return input instanceof HTMLInputElement && input.type === 'file';
          }),
        );
      });
      if (direct) {
        checkObserve();
        await loc.setInputFiles(files, { timeout: step.timeoutMs });
        return;
      }
      let chooser: FileChooser | null = null;
      const onChooser = (c: FileChooser) => void (chooser = c);
      ctx.page.on('filechooser', onChooser);
      try {
        await locateAndClick({ kind: 'dom', componentId: comp.id });
        const opened = await poll(ctx, step.timeoutMs, DATA_POLL_MS, async () => (chooser ? ok(chooser as FileChooser) : fail(t(`点了「${comp.name}」，没有打开选择文件的窗口`, `Clicked "${comp.name}", but no file chooser opened`))));
        await opened.setFiles(files, { timeout: step.timeoutMs });
      } finally {
        ctx.page.off('filechooser', onChooser);
      }
      return;
    }

    case 'wait':
      await poll(ctx, step.timeoutMs, step.pollIntervalMs, async () => {
        await sweep();
        return checkCondition(ctx, step.condition);
      });
      return;

    case 'assert':
      await sweep();
      must(await checkCondition(ctx, step.condition));
      return;

    case 'sleep': {
      const ms = sleepDuration(step);
      await sleep(ctx, ms);
      return;
    }

    case 'scroll': {
      const container = step.containerId ? findDom(ctx, step.containerId) : null;
      /** 在滚动目标里执行（容器元素，或页面 / 入口框架的滚动元素） */
      const onTarget = async <T,>(fn: (el: Element, d: number) => T): Promise<T> => {
        if (container) return domLocator(ctx, container).evaluate(fn, step.distance, { timeout: step.timeoutMs });
        // 不指定容器：滚动页面；包里的流程滚动入口框架
        const frame = step.framePath.length ? await resolveFrame(ctx.page, step.framePath) : ctx.page.mainFrame();
        if (!frame) throw new Error(t(`要滚动的框架（${step.framePath.join(' → ')}）还没有出现`, `The frame to scroll (${step.framePath.join(' → ')}) hasn't appeared yet`));
        return frame.evaluate(`(${fn.toString()})(document.scrollingElement ?? document.documentElement, ${step.distance})`) as Promise<T>;
      };
      const scriptScroll = () => onTarget((el, d) => el.scrollBy(0, d));
      const scrollOnce = async () => {
        await sweep();
        if (!humanized(ctx.config)) return scriptScroll();
        // 拟人：合成滚轮 / 手指滑动，页面收到真实的输入事件
        const position = () => onTarget((el) => ({ top: el.scrollTop, max: el.scrollHeight - el.clientHeight }));
        const before = await position();
        const k = ctx.pointerScale();
        const p = await scrollPoint(ctx, container, container ? [] : step.framePath);
        await humanScroll(ctx, p.x * k, p.y * k, step.distance, k);
        // 有的环境（如 Windows 无头 Chrome 的触摸手势）合成了也不滚：还有余地却没动时改用脚本滚动
        const room = step.distance > 0 ? before.top < before.max - 1 : before.top > 1;
        if (!room) return;
        for (let i = 0; i < 5; i++) {
          if (Math.abs((await position()).top - before.top) >= 1) return;
          await sleep(ctx, 100);
        }
        if (!scrollFallbackWarned.has(ctx)) {
          scrollFallbackWarned.add(ctx);
          ctx.log(
            'warn',
            t(
              '拟人滚动在当前浏览器里没有生效，改用脚本滚动（页面收不到滚轮 / 触摸事件）',
              "Human-like scrolling had no effect in this browser; falling back to script scrolling (the page won't get wheel / touch events)",
            ),
          );
        }
        await scriptScroll();
      };
      if (!step.until) return scrollOnce();
      for (let n = 0; ; n++) {
        await ctx.waitIfPaused();
        const r = await checkCondition(ctx, step.until);
        ctx.progress?.();
        if (r.ok) {
          return n > 0 ? t(`滚动了 ${n} 次`, `scrolled ${n} time${n === 1 ? '' : 's'}`) : undefined;
        }
        if (n >= step.maxTimes) throw new Error(t(`滚动 ${step.maxTimes} 次后条件仍未满足：${r.reason}`, `Condition still not met after scrolling ${step.maxTimes} time${step.maxTimes === 1 ? '' : 's'}: ${r.reason}`));
        await scrollOnce();
        await sleep(ctx, step.intervalMs);
      }
    }

    case 'runFlow':
      throw new Error(t('调用子流程由执行器处理，不应在这里执行', 'Call sub-flow is handled by the runner and should not run here'));

    case 'pressKey':
      if (!step.key.trim()) throw new Error(t('未设置按键', 'No key set'));
      await sweep();
      if (humanized(ctx.config)) await humanPress(ctx, step.key);
      else await ctx.page.keyboard.press(step.key);
      return;

    case 'injectScript': {
      if (!step.scriptId) throw new Error(t('未选择脚本', 'No script selected'));
      const script = ctx.config.scripts.find((s) => s.id === step.scriptId);
      if (!script) throw new Error(t(`脚本不存在（${step.scriptId}）`, `Script not found (${step.scriptId})`));
      if (script.timing !== 'beforeLoad' && script.timing !== 'now') throw new Error(
          t(
            `脚本「${script.name}」是${script.timing === 'library' ? '库' : '计算脚本'}，不能注入页面`,
            `Script "${script.name}" is a ${script.timing === 'library' ? 'library' : 'compute script'} and can't be injected into the page`,
          ),
        );
      if (!ctx.scripts) throw new Error(t('当前浏览器不支持脚本注入', "This browser doesn't support script injection"));
      await sweep();
      const result = await ctx.scripts.apply(script, step.timeoutMs);
      if (script.timing === 'beforeLoad') {
        return t('之后打开的页面会先执行这个脚本', 'pages opened from now on will run this script first');
      }
      const saveAs = step.saveAs.trim();
      if (saveAs) requireData(ctx).set(saveAs, result === undefined ? null : result);
      // 返回文字的直接写，不带引号
      const shown = result === undefined ? '' : (typeof result === 'string' ? result : JSON.stringify(result)).slice(0, 500);
      return shown + (saveAs ? t(`（已存入运行数据「${saveAs}」）`, ` (saved to runtime data "${saveAs}")`) : '');
    }

    case 'compute': {
      if (!step.scriptId) throw new Error(t('未选择计算脚本', 'No compute script selected'));
      const script = ctx.config.scripts.find((s) => s.id === step.scriptId);
      if (!script) throw new Error(t(`脚本不存在（${step.scriptId}）`, `Script not found (${step.scriptId})`));
      if (script.timing !== 'compute') throw new Error(t(`脚本「${script.name}」不是计算脚本`, `Script "${script.name}" is not a compute script`));
      if (!ctx.compute) throw new Error(t('计算脚本不可用', 'Compute scripts are unavailable'));
      const value = await ctx.compute(computeJob(ctx, script), step.timeoutMs, ctx.signal);
      if (step.saveAs.trim()) requireData(ctx).set(step.saveAs.trim(), value === undefined ? null : value);
      return describeResult(value) ?? undefined;
    }

    case 'clickPlan': {
      const plan = readPlan(ctx, step);
      if (typeof plan === 'string') return plan;
      // 观察模式下做的决策只供记录（可能用了真实执行时不允许的规则），之后关掉观察模式也不能照它点
      if (step.observed && (requireData(ctx).get(step.key.trim())?.value as { observing?: unknown } | null)?.observing === true) {
        return t('不点击，这个决策是在观察模式下做的；下一次决策起真的点', 'not clicking: this decision was made in observe mode; real clicks start with the next decision');
      }
      const total = plan.reduce((n, p) => n + p.times, 0);
      let clicked = 0;
      const done: PlanItem[] = [];
      const traces: ClickTrace[] = [];
      const logTraces = () => ctx.log('debug', t(`每次点击用时（秒）：${traces.join('、')}`, `Seconds per click: ${traces.join(', ')}`));
      ctx.log('debug', t(`准备点击：${describePlan(plan)}`, `About to click: ${describePlan(plan)}`));
      // 看门狗按进展看守本步骤：等待切成小段并报告进展
      const pause = async (ms: number) => {
        for (let left = ms; left > 0; left -= 1000) {
          await sleep(ctx, Math.min(left, 1000));
          ctx.progress?.();
        }
      };
      let first = true;
      for (const item of plan) {
        if (item.delayMs) await pause(item.delayMs);
        if (item.unless && (await domLocator(ctx, item.unless).isVisible().catch(() => false))) continue;
        done.push(item);
        let last: HitPoint | null = null;
        for (let n = 0; n < item.times; n++) {
          if (!first) await pause(step.intervalMs);
          first = false;
          const detail = t(`（共 ${total} 次，已点 ${clicked} 次）`, ` (${clicked} of ${total} done)`);
          const trace = new ClickTrace();
          traces.push(trace);
          try {
            last = last ? await clickAgain(item.target, detail, item.when, last, trace) : await locateAndClick(item.target, detail, item.when, trace);
          } catch (e) {
            trace.end();
            logTraces();
            throw e;
          }
          trace.end();
          clicked++;
          ctx.progress?.();
        }
      }
      if (traces.length) logTraces();
      return done.length ? t(`已点击 ${describePlan(done)}`, `clicked ${describePlan(done)}`) : t('都不用点', 'nothing needed clicking');
    }

    case 'waitData': {
      const data = requireData(ctx);
      const key = step.key.trim();
      if (!key) throw new Error(t('未填写数据名', 'Data name not filled in'));
      // 只认本步骤开始之后的写入；逐次检查每一次写入，两次轮询之间被覆盖的匹配也不会漏掉
      let matched: DataEntry | null = null;
      let lastDetail = '';
      let configError: unknown = null;
      const off = data.onSet((k, entry) => {
        if (k !== key || matched || configError) return;
        try {
          const r = checkDataValue(ctx, step, entry.value);
          if (r.value) matched = entry;
          else lastDetail = r.detail;
        } catch (e) {
          configError = e;
        }
      });
      try {
        await poll(ctx, step.timeoutMs, DATA_POLL_MS, async () => {
          if (configError) throw configError;
          if (!matched) await sweep();
          if (matched) return ok(undefined);
          return fail(
            lastDetail
              ? t(`数据「${key}」已更新但不满足条件（${lastDetail}）`, `Data "${key}" updated but doesn't meet the condition (${lastDetail})`)
              : t(`数据「${key}」尚未更新`, `Data "${key}" not updated yet`),
          );
        });
      } finally {
        off();
      }
      const hit = matched as DataEntry | null;
      if (!hit) return;
      // 取用后删除：只删刚匹配的这一条，更新的数据已经写入时保留
      if (step.consume && data.get(key)?.seq === hit.seq) data.delete(key);
      const shown = preview(getPath(hit.value, step.path));
      return t(`收到数据「${key}」${shown}${step.consume ? '（用完已删除）' : ''}`, `received data "${key}" ${shown}${step.consume ? ' (deleted after use)' : ''}`);
    }

    case 'clearData': {
      const data = requireData(ctx);
      if (step.key.trim()) data.delete(step.key.trim());
      else data.clear();
      return;
    }

    case 'readText': {
      const data = requireData(ctx);
      const key = step.saveAs.trim();
      if (!key) throw new Error(t('未填写存入的数据名', 'Data name to save to not filled in'));
      const r = findRegion(ctx, step.regionId);
      const read = await poll(ctx, step.timeoutMs, 300, () => readRegionText(ctx, r, step.mode));
      const text = read.trim();
      // 数字方式：去掉千分位逗号后是数字就存数字，方便比较大小
      const num = step.mode === 'digits' && /^[-+]?\d+(\.\d+)?$/.test(text.replace(/,/g, '')) ? Number(text.replace(/,/g, '')) : null;
      data.set(key, num ?? text);
      return t(`识别出 ${text || '（空）'}，已存入运行数据「${key}」`, `recognized ${text || '(empty)'}, saved to runtime data "${key}"`);
    }

    case 'screenshot': {
      await mkdir(ctx.screenshotDir, { recursive: true });
      const stamp = new Date().toISOString().replace(/[:.]/g, '-');
      const name = (step.name || 'screenshot').replace(/[\\/:*?"<>|\s]+/g, '_');
      const path = join(ctx.screenshotDir, `${stamp}-${name}.png`);
      await ctx.page.screenshot({ path, timeout: step.timeoutMs });
      return t(`截图保存到 ${path}`, `screenshot saved to ${path}`);
    }
  }
}
