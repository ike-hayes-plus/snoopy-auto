/**
 * 标记与采集管理（主进程侧）。
 *
 * - 在页面所有 frame 注入 inject-script，经页面通道接收其事件；它的接口记在通道 kit 里（store.overlay）。
 * - 门禁：总开关 / 单条开关开启，且顶层网址匹配绑定、所属 iframe 已找到，才把标记下发到对应 frame；
 *   元素/画布是否就绪由注入脚本逐帧判断，未就绪不显示。
 * - 定时同步（含就绪状态汇总），页面跳转、iframe 加载时立即同步。
 * - 页面发来的事件不可信，经 schema 校验后才补全 framePath 转给界面。
 */
import type { Frame, Page } from 'playwright-core';
import injectBundle from 'virtual:inject-script';
import { z } from 'zod';
import type { HighlightItem } from '../compute/host-calls';
import type { ComponentStatuses, FrameMarkers, InjectApi, OverlayEvent, PickMode } from '../../shared/overlay';
import { RatioPointSchema, RatioRectSchema, SizeSchema, type AppConfig, type UrlBinding } from '../../shared/types';
import { matchUrl } from '../../shared/url-matcher';
import { interpolate } from '../../shared/variables';
import { t } from '../../shared/i18n';
import { resolveFrame } from '../runner/targets';
import { BRIDGE_TOKEN, KIT_STORE_EXPR, type PageBridge } from './page-bridge';
import { EmbeddedSession, type BrowserSession } from './sessions';

const injectCode = `(() => {\nconst PAGE_BRIDGE_TOKEN = ${JSON.stringify(BRIDGE_TOKEN)};\n${injectBundle}\n})();`;
const API_EXPR = `${KIT_STORE_EXPR}.overlay`;

const SYNC_INTERVAL_MS = 1000;

const selector = z.string().min(1).max(2000);
const label = z.string().max(200);
const RecordedSchema = z.discriminatedUnion('action', [
  z.object({ type: z.literal('recorded'), action: z.literal('click'), selector, label }),
  z.object({ type: z.literal('recorded'), action: z.literal('canvasClick'), selector, label, point: RatioPointSchema, size: SizeSchema }),
  z.object({ type: z.literal('recorded'), action: z.literal('input'), selector, label, value: z.string().max(2000), secret: z.boolean() }),
  z.object({ type: z.literal('recorded'), action: z.literal('key'), key: z.enum(['Enter', 'Escape']) }),
  z.object({ type: z.literal('recorded'), action: z.literal('select'), selector, label, option: z.string().max(2000) }),
  z.object({ type: z.literal('recorded'), action: z.literal('upload'), selector, label, files: z.array(z.string().max(300)).max(100), opener: selector.optional() }),
  z.object({ type: z.literal('recorded'), action: z.literal('unsupported'), selector, label, kind: z.enum(['select', 'input']), inputType: z.string().max(30).optional() }),
]);

const InjectEventSchema = z.union([
  RecordedSchema,
  z.discriminatedUnion('type', [
  z.object({ type: z.literal('domPicked'), selector: z.string().min(1).max(2000), text: z.string().max(200) }),
  z.object({ type: z.literal('canvasPicked'), selector: z.string().min(1).max(2000), size: SizeSchema }),
  z.object({ type: z.literal('regionDrawn'), selector: z.string().min(1).max(2000), rect: RatioRectSchema, size: SizeSchema }),
  z.object({ type: z.literal('regionEdited'), id: z.string().min(1), rect: RatioRectSchema, size: SizeSchema }),
  z.object({ type: z.literal('pickCancelled') }),
  ]),
]);

/** 调用 frame 内的注入接口；脚本缺失时先注入再重试。frame 已销毁时返回 undefined */
async function callInject<K extends 'setMode' | 'setMarkers' | 'flash'>(
  frame: Frame,
  name: K,
  ...args: Parameters<InjectApi[K]>
): Promise<ReturnType<InjectApi[K]> | undefined> {
  const call = () =>
    frame.evaluate<{ ok: true; value: unknown } | { ok: false }>(
      `(() => { const api = ${API_EXPR}; return api ? { ok: true, value: api[${JSON.stringify(name)}](${args.map((a) => JSON.stringify(a)).join(', ')}) } : { ok: false }; })()`,
    );
  try {
    let r = await call();
    if (!r.ok) {
      await frame.evaluate(injectCode);
      r = await call();
    }
    return r.ok ? (r.value as ReturnType<InjectApi[K]>) : undefined;
  } catch {
    return undefined;
  }
}

async function ensureInjected(frame: Frame): Promise<void> {
  if (!(await frame.evaluate<boolean>(`!!${API_EXPR}`))) await frame.evaluate(injectCode);
}

/** 从 frame 逐层向上，求出 iframe 路径（每层 iframe 在其父文档中的唯一选择器） */
export async function framePathOf(frame: Frame): Promise<string[]> {
  const path: string[] = [];
  for (let f = frame; f.parentFrame(); f = f.parentFrame()!) {
    const parent = f.parentFrame()!;
    await ensureInjected(parent);
    const handle = await f.frameElement();
    const api = await parent.evaluateHandle<InjectApi>(API_EXPR);
    path.unshift(await api.evaluate((a, el) => a.selectorFor(el as Element), handle));
    await Promise.all([handle.dispose(), api.dispose()]);
  }
  return path;
}

export interface OverlayListener {
  event(e: OverlayEvent): void;
  status(s: ComponentStatuses): void;
}

export class OverlayController {
  private mode: PickMode = 'idle';
  private editingRegionId: string | null = null;
  /** 流程运行中：禁止编辑与采集，避免可交互的标记框挡住真实点击 */
  private locked = false;
  private timer: ReturnType<typeof setInterval> | null = null;
  private syncing: Promise<void> | null = null;
  private queued: Promise<void> | null = null;
  private lastStatus = '';

  private constructor(
    private readonly session: BrowserSession,
    private readonly getConfig: () => AppConfig,
    private readonly listener: OverlayListener,
  ) {}

  private get page(): Page {
    return this.session.page;
  }

  static async attach(session: BrowserSession, bridge: PageBridge, getConfig: () => AppConfig, listener: OverlayListener): Promise<OverlayController> {
    const ctl = new OverlayController(session, getConfig, listener);
    const page = session.page;
    bridge.on('overlay', (frame, payload) => void ctl.handle(frame, payload));
    await page.addInitScript({ content: injectCode });
    await Promise.all(page.frames().map((f) => f.evaluate(injectCode).catch(() => undefined)));
    const resync = () => void ctl.sync();
    page.on('framenavigated', resync);
    page.on('load', resync);
    page.on('frameattached', resync);
    ctl.timer = setInterval(resync, SYNC_INTERVAL_MS);
    void ctl.sync();
    return ctl;
  }

  dispose(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  get pickMode(): PickMode {
    return this.mode;
  }

  async setMode(mode: PickMode): Promise<void> {
    if (this.locked && mode !== 'idle') return;
    this.mode = mode;
    await this.updatePointerMode();
    const hint = t('在画布上拖拽画框', 'Drag on the canvas to draw a box');
    await Promise.all(this.page.frames().map((f) => callInject(f, 'setMode', mode, hint)));
  }

  /**
   * 短暂高亮：按名称找 DOM 组件或 Canvas 区域，在它的位置显示文字，闪两下后消失。页面上没有的不显示。
   * 用户点击页面时立即消失；流程运行中的点击来自程序，照常显示到时间。
   * 只是显示，不挡点击，也不影响流程的遮挡检测和截图识别。
   */
  async highlight(items: readonly HighlightItem[], ms: number): Promise<void> {
    const cfg = this.getConfig();
    await this.sync();
    const marks = items.flatMap((it) => {
      const hit = [...cfg.domComponents, ...cfg.canvasRegions].find((c) => c.name.trim() === it.name.trim());
      return hit ? [{ id: hit.id, text: [it.name, it.text].filter(Boolean).join(' '), color: it.color }] : [];
    });
    await Promise.all(this.page.frames().map((f) => callInject(f, 'flash', marks, ms, !this.locked)));
  }

  async setEditingRegion(id: string | null): Promise<void> {
    this.editingRegionId = id;
    await this.updatePointerMode();
    await this.sync();
  }

  async setLocked(locked: boolean): Promise<void> {
    if (this.locked === locked) return;
    this.locked = locked;
    if (locked && this.mode !== 'idle') await this.setMode('idle');
    await this.updatePointerMode();
    await this.sync();
  }

  private get editing(): string | null {
    return this.locked ? null : this.editingRegionId;
  }

  /** 采集/编辑时让鼠标保持鼠标语义（H5 模式默认把鼠标模拟成触摸，悬停与拖拽会失效） */
  private async updatePointerMode(): Promise<void> {
    if (this.session instanceof EmbeddedSession) {
      // 录制时页面要照常响应，保持触摸语义
      const normal = this.mode === 'idle' || this.mode === 'record';
      await this.session.setMouseAsTouch(normal && !this.editing).catch(() => undefined);
    }
  }

  private async handle(frame: Frame, payload: unknown): Promise<void> {
    const parsed = InjectEventSchema.safeParse(payload);
    if (!parsed.success) return;
    const e = parsed.data;
    if (e.type === 'recorded') {
      // 录制一直进行到界面停止，不回到空闲
      if (this.mode !== 'record') return;
    } else if (e.type !== 'regionEdited') {
      // 采集类事件只在对应模式下接受，完成或取消后回到空闲
      const expected: Record<string, PickMode> = { domPicked: 'pickDom', canvasPicked: 'pickCanvas', regionDrawn: 'drawRegion' };
      if (e.type !== 'pickCancelled' && expected[e.type] !== this.mode) return;
      await this.setMode('idle');
    } else if (e.id !== this.editing) {
      return;
    }
    let framePath: string[];
    try {
      framePath = await framePathOf(frame);
    } catch {
      return;
    }
    // regionEdited 不在此同步：注入脚本已本地保持新位置，界面保存配置后会触发同步（避免用旧配置弹回）
    this.listener.event({ ...e, framePath, pageUrl: this.page.url() });
  }

  /**
   * 串行同步。进行中再次调用时排队一次（多次调用合并），返回的 Promise 在“包含本次调用之后状态”的那轮同步完成时结束。
   */
  sync(): Promise<void> {
    if (!this.syncing) {
      const run = this.doSync().catch(() => undefined);
      this.syncing = run;
      void run.then(() => {
        if (this.syncing === run) this.syncing = null;
      });
      return run;
    }
    this.queued ??= this.syncing.then(() => {
      this.queued = null;
      return this.sync();
    });
    return this.queued;
  }

  private async doSync(): Promise<void> {
    const page = this.page;
    if (page.isClosed()) return;
    const cfg = this.getConfig();
    const frames = new Map<string, Promise<Frame | null>>();
    const frameOf = (path: string[]) => {
      const key = JSON.stringify(path);
      if (!frames.has(key)) frames.set(key, resolveFrame(page, path).catch(() => null));
      return frames.get(key)!;
    };
    // 绑定按指定那一层框架的网址判断（空为顶层页面）；框架不在时视为不在该页面
    const bound = async (b: UrlBinding) => {
      const pattern = interpolate(b.pattern, cfg.variables).text;
      if (!pattern) return true;
      const frame = b.framePath.length ? await frameOf(b.framePath) : page.mainFrame();
      return !!frame && matchUrl(frame.url(), { ...b, pattern });
    };

    const status: ComponentStatuses = {};
    const byFrame = new Map<Frame, FrameMarkers>();
    const slot = (f: Frame) => {
      let m = byFrame.get(f);
      if (!m) byFrame.set(f, (m = { regions: [], doms: [] }));
      return m;
    };

    for (const r of cfg.canvasRegions) {
      if (!(await bound(r.binding))) {
        status[r.id] = 'otherPage';
        continue;
      }
      const frame = await frameOf(r.framePath);
      status[r.id] = 'notFound';
      if (!frame || !r.canvasSelector.trim()) continue;
      slot(frame).regions.push({
        id: r.id,
        label: r.name || t('未命名区域', 'Unnamed region'),
        color: r.color,
        canvasSelector: r.canvasSelector,
        rect: r.rect,
        clickPoint: r.clickPoint,
        visible: cfg.showMarkers && r.showMarker,
        editable: r.id === this.editing,
      });
    }
    for (const d of cfg.domComponents) {
      if (!(await bound(d.binding))) {
        status[d.id] = 'otherPage';
        continue;
      }
      const frame = await frameOf(d.framePath);
      status[d.id] = 'notFound';
      if (!frame || !d.selector.trim()) continue;
      slot(frame).doms.push({ id: d.id, label: d.name || d.selector, selector: d.selector, visible: cfg.showMarkers });
    }

    // 每个 frame 都下发（空标记用于清除旧框）；录制中给新打开、跳转了的 frame 也开上录制
    const recording = this.mode === 'record';
    await Promise.all(
      page.frames().map(async (f) => {
        if (recording) await callInject(f, 'setMode', 'record');
        const ready = await callInject(f, 'setMarkers', byFrame.get(f) ?? { regions: [], doms: [] });
        if (ready) for (const [id, ok] of Object.entries(ready)) if (ok) status[id] = 'ready';
      }),
    );

    const key = JSON.stringify(status);
    if (key !== this.lastStatus) {
      this.lastStatus = key;
      this.listener.status(status);
    }
  }
}
