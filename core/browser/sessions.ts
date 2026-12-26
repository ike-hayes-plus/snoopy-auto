/**
 * 浏览器会话：执行器只依赖 Playwright Page，两种浏览器在此适配。
 *
 * - builtin：页面内嵌在 Electron 窗口中央的 WebContentsView，Playwright 通过本进程的
 *   远程调试端口（仅 127.0.0.1）连接；H5 模式经 CDP 模拟移动设备并按比例缩放显示。
 * - chrome：启动本机已安装的 Chrome（独立窗口），Playwright 经调试端口连接。
 *
 * 两种都经 WorkerMask 转发 Playwright 的调试连接，由它在 Worker 启动前改写身份。
 *
 * Playwright 的 Page 一旦崩溃就永久不可用（reload / goto 都会失败），恢复时换成新的 Page：
 * 外部 Chrome 在同一上下文新开页面（保留登录状态）；内嵌视图重新加载后重新连接。
 */
import { chromium, type Browser, type BrowserContext, type CDPSession, type Disposable, type Page } from 'playwright-core';
import { desktopIdentity, mobileProfile, type BrowserIdentity, type DesktopOs, type EmulatedSettings } from '../../shared/devices';
import { acceptLanguage, type ProxyConfig, type Region } from '../../shared/network';
import type { BrowserSettings } from '../../shared/types';
import { t } from '../../shared/i18n';
import { fingerprintSeed, maskFingerprint, type FingerprintMask } from './fingerprint-mask';
import { BRIDGE_MASK } from './page-bridge';
import { startChrome, type ChromeProcess } from './chrome-process';
import { WorkerMask } from './worker-mask';

/** 反检测改写；方案未开启时为 undefined */
function stealthMask(settings: BrowserSettings, identity: BrowserIdentity, seed: string): FingerprintMask {
  if (!settings.antiDetect) return {};
  return {
    stealth: {
      gpu: identity.gpu,
      seed: fingerprintSeed(seed),
      hardware: identity.hardware,
      safari: !identity.userAgentMetadata,
      noVoices: identity.userAgentMetadata?.platform === 'Android',
    },
  };
}

/**
 * 收起页面通道：带 bridge 再注入一次指纹脚本，排在页面上所有 binding 与注入代码之后（新文档按注册顺序执行），
 * 当前各 frame 也执行一次（已注入过的只更新配置并收起）。没开反检测时什么都不做。
 */
async function sealPage(page: Page, mask: FingerprintMask): Promise<Disposable | null> {
  if (!mask.stealth) return null;
  const sealed: FingerprintMask = { ...mask, bridge: BRIDGE_MASK };
  const handle = await page.addInitScript(maskFingerprint, sealed);
  await Promise.all(page.frames().map((f) => f.evaluate(maskFingerprint, sealed).catch(() => undefined)));
  return handle;
}

const SIDE_TIMEOUT_MS = 10_000;
/** 外部 Chrome 的收集页怎么开。隐藏页面最干净，但只有 Mac 上会画面；Windows 上一帧都不画，页面里靠画面推进的内容不会动，改用最小化的窗口 */
const SIDE_TARGET = process.platform === 'darwin' ? ({ type: 'other', params: { hidden: true } } as const) : ({ type: 'page', params: { newWindow: true, background: true, windowState: 'minimized' } } as const);

/** H5 触摸点数：与真机一致（Playwright hasTouch 只给 1） */
const MOBILE_TOUCH_POINTS = 5;

/** 本机系统种类（已体现在浏览器 UA 里，桌面身份沿用） */
function hostOs(): DesktopOs {
  return process.platform === 'darwin' ? 'macOS' : process.platform === 'win32' ? 'Windows' : 'Linux';
}

/** 开代理时 WebRTC 只走代理（不走代理的 UDP 一律禁止），否则会绕过代理暴露本机 IP */
export const WEBRTC_PROXY_ONLY = 'disable_non_proxied_udp';

/**
 * 把身份应用到页面：UA、navigator.platform、Client Hints 一起设置（显卡另由 maskGpu 注入）；
 * 设了语言时 Accept-Language 与 navigator.languages 也在这里一起覆盖
 */
function setIdentity(cdp: CDPSession, identity: BrowserIdentity, region: Region) {
  return cdp.send('Emulation.setUserAgentOverride', {
    userAgent: identity.userAgent,
    platform: identity.platform,
    userAgentMetadata: identity.userAgentMetadata,
    acceptLanguage: region.locale ? acceptLanguage(region.locale) : undefined,
  });
}

/**
 * 时区与 Intl 语言：在页面上设置，同一渲染进程里的专用 Worker、共享 Worker、Service Worker 随之生效
 * （这两项覆盖按进程生效，在 Worker 会话上再设会报“已有覆盖”）。未设置的项恢复跟随系统
 */
async function applyRegion(cdp: CDPSession, region: Region): Promise<void> {
  await cdp.send('Emulation.setTimezoneOverride', { timezoneId: region.timezone ?? '' });
  await cdp.send('Emulation.setLocaleOverride', region.locale ? { locale: region.locale } : {});
}

/** 同一浏览器、同一登录状态下另开的页面：身份与主页面一致，不显示、不碰主页面 */
export interface SidePage {
  readonly page: Page;
  /** 页面级的 binding 与注入代码都挂好之后调用，同 BrowserSession.seal */
  seal(): Promise<void>;
  close(): Promise<void>;
}

/** 内嵌页面的视口、屏幕与触摸；scale 为显示缩放 */
async function setScreen(cdp: CDPSession, settings: EmulatedSettings, device: ReturnType<typeof mobileProfile> | null, scale: number): Promise<void> {
  const h5 = settings.pageMode === 'h5';
  const { width, height } = settings.viewport;
  await cdp.send('Emulation.setDeviceMetricsOverride', {
    width,
    height,
    deviceScaleFactor: device?.deviceScaleFactor ?? 0,
    mobile: h5,
    scale,
    // 画面大小由视图自己定（视口 × 缩放）：不加这个，底层按没缩放的视口开画面，缩小显示时右边、底部多出一条
    dontSetVisibleSize: true,
    // 反检测时 screen 报机型的屏幕（自定义 / 自适应视口时不再等于视口）
    ...(settings.antiDetect && device ? { screenWidth: device.screen.width, screenHeight: device.screen.height } : {}),
    // 手机竖屏时屏幕方向也要是竖屏，否则与尺寸矛盾
    screenOrientation: h5 ? (height >= width ? { type: 'portraitPrimary', angle: 0 } : { type: 'landscapePrimary', angle: 90 }) : undefined,
  });
  await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: h5, maxTouchPoints: h5 ? MOBILE_TOUCH_POINTS : undefined });
}

export interface BrowserSession {
  readonly kind: BrowserSettings['kind'];
  readonly page: Page;
  /**
   * 页面 CSS 像素 → CDP 输入坐标的倍数。内嵌视图缩放显示时，Chromium 按缩放后的视图像素
   * 解释 Input.dispatch* 坐标，需乘以显示缩放；外部 Chrome 的窗口放不下整个页面时同样缩小显示。
   */
  readonly pointerScale: number;
  /** 当前页面已崩溃（等待 recover） */
  readonly crashed: boolean;
  /** 当前页面的调试会话，其他功能要用调试协议时用这一条：内嵌视图的页面另开一条，navigator.platform 的覆盖会失效 */
  cdpSession(): Promise<CDPSession>;
  /** 强制结束当前页面（页面卡死时），之后需 recover */
  kill(): Promise<void>;
  /** 换上新页面并打开 url；之后 page 为新对象，页面上挂的监听、注入都需重新挂 */
  recover(url: string): Promise<void>;
  /** 设置报给页面的时区与语言（页面与 Worker 一起，换页、恢复后保持） */
  setRegion(region: Region): Promise<void>;
  /** 页面级的 binding 与注入代码都挂好之后调用（每个新页面一次）：开了反检测时把它们留在 window 上的痕迹收起 */
  seal(): Promise<void>;
  openSide(): Promise<SidePage>;
  close(): Promise<void>;
}

/** 页面崩溃标记：监听 crash 事件 */
function watchCrash(page: Page, onCrash: () => void): void {
  page.on('crash', onCrash);
}

async function gotoIfNeeded(page: Page, url: string): Promise<void> {
  if (url && url !== 'about:blank' && page.url() !== url) await page.goto(url, { waitUntil: 'domcontentloaded' });
}

// ───────────────────────── 外部 Chrome ─────────────────────────

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}
/** 窗口放在 area 的左上角，右边至少给应用留 beside 宽；放好后把实际的位置告诉 done */
export interface Placement {
  area: Rect;
  beside: number;
  done: (window: Rect) => void;
}
/** 给应用留出宽度后，页面要缩得比这还小就不并排（如电脑版页面）：看不清 */
const MIN_BESIDE_SCALE = 0.6;

/**
 * 自己启动本机 Chrome（见 chrome-process.ts），Playwright 经 WorkerMask 的转发连接，Worker 的身份由它在启动前改写。
 * seed 为指纹噪声种子的来源（按账号固定）。代理设在浏览器上下文上，认证由 Playwright 应答。
 */
export async function launchChrome(
  settings: BrowserSettings,
  opts: { headless?: boolean; seed?: string; proxy?: ProxyConfig | null; region?: Region; place?: Placement } = {},
): Promise<BrowserSession> {
  const proxy = opts.proxy;
  const chrome = await startChrome({
    headless: opts.headless ?? false,
    args: [
      ...(proxy ? [`--webrtc-ip-handling-policy=${WEBRTC_PROXY_ONLY}`] : []),
      // 模拟手机的像素比时，Chrome 对另一个进程里的跨站 iframe 多除一次：里面以为自己只有三分之一大，触摸也点偏。
      // Web 模式的 screen 只在页面所在的进程里模拟，另一个进程里的 iframe 会露出电脑真实的屏幕。
      // 让 iframe 与页面同进程，两个问题都没有
      '--disable-site-isolation-trials',
    ],
  });
  let workers: WorkerMask | undefined;
  let browser: Browser | undefined;
  try {
    workers = await WorkerMask.start(chrome.wsEndpoint);
    browser = await chromium.connectOverCDP(workers.endpoint);
    return await openChrome(chrome, browser, workers, settings, opts.seed ?? '', opts.region ?? {}, proxy ?? null, opts.headless ?? false, opts.place ?? null);
  } catch (e) {
    await browser?.close().catch(() => undefined);
    workers?.close();
    await chrome.close();
    throw e;
  }
}

async function openChrome(
  chrome: ChromeProcess,
  browser: Browser,
  workers: WorkerMask,
  settings: BrowserSettings,
  seed: string,
  region: Region,
  proxy: ProxyConfig | null,
  headless: boolean,
  place: Placement | null,
): Promise<BrowserSession> {
  const h5 = settings.pageMode === 'h5';
  // 外部 Chrome 不支持自适应，按固定视口选机型；Web 模式沿用 Chrome 自己的 UA，系统版本与显卡报固定值
  const device = h5 ? mobileProfile({ ...settings, responsive: false }, browser.version()) : null;
  const identity = device ?? desktopIdentity(await browserUserAgent(browser), browser.version(), hostOs());
  // 不传 userAgent：Playwright 会按 UA 自行推算 Client Hints（iPhone 也报 Google Chrome），身份由 ChromeSession 逐页设置
  const context = await browser.newContext({
    viewport: settings.viewport,
    isMobile: h5,
    hasTouch: h5,
    deviceScaleFactor: device?.deviceScaleFactor ?? 1,
    // 反检测时 screen 报机型的屏幕（默认与视口相同，视口不是整屏时露馅）
    screen: settings.antiDetect && device ? device.screen : undefined,
    // 代理连不上时请求失败，不会改用直连
    proxy: proxy
      ? { server: proxy.server, bypass: proxy.bypass || undefined, username: proxy.username || undefined, password: proxy.password || undefined }
      : undefined,
  });
  const mask = stealthMask(settings, identity, seed);
  if (mask.stealth) await context.addInitScript(maskFingerprint, mask);
  const { width, height } = settings.viewport;
  const screen = settings.antiDetect && device ? device.screen : settings.viewport;
  workers.activate(
    () => true,
    { identity, mask, region, touchPoints: h5 ? MOBILE_TOUCH_POINTS : 0 },
    h5 ? { width, height, screenWidth: screen.width, screenHeight: screen.height, screenOrientation: height >= width ? { type: 'portraitPrimary', angle: 0 } : { type: 'landscapePrimary', angle: 90 } } : null,
  );
  const beside = place && (place.area.width - place.beside) / width >= MIN_BESIDE_SCALE ? place : null;
  return ChromeSession.open(chrome, browser, workers, context, identity, mask, h5, region, headless ? null : settings.viewport, beside);
}

async function browserUserAgent(browser: Browser): Promise<string> {
  const cdp = await browser.newBrowserCDPSession();
  try {
    return (await cdp.send('Browser.getVersion')).userAgent;
  } finally {
    await cdp.detach().catch(() => undefined);
  }
}

class ChromeSession implements BrowserSession {
  readonly kind = 'chrome' as const;
  pointerScale = 1;
  crashed = false;
  private mainTarget = '';
  /** 已应用身份的页面与它的 CDP 会话；会话需一直挂着，断开后覆盖即失效 */
  private readonly prepared = new WeakMap<Page, Promise<CDPSession>>();

  private constructor(
    private readonly chrome: ChromeProcess,
    private readonly browser: Browser,
    private readonly workers: WorkerMask,
    private readonly identity: BrowserIdentity,
    private readonly mask: FingerprintMask,
    private readonly mobile: boolean,
    private region: Region,
    /** 要按它调窗口大小；无头时没有窗口，为 null */
    private readonly fit: { width: number; height: number } | null,
    private readonly place: Placement | null,
    public page: Page,
  ) {
    this.watch();
  }

  static async open(
    chrome: ChromeProcess,
    browser: Browser,
    workers: WorkerMask,
    context: BrowserContext,
    identity: BrowserIdentity,
    mask: FingerprintMask,
    mobile: boolean,
    region: Region,
    fit: { width: number; height: number } | null,
    place: Placement | null,
  ): Promise<ChromeSession> {
    const { page, scale, window } = await ChromeSession.newWindow(context, workers, mobile, fit, place);
    const session = new ChromeSession(chrome, browser, workers, identity, mask, mobile, region, fit, place, page);
    session.pointerScale = scale;
    // 被测页 window.open 打开的新页面同样要模拟
    context.on('page', (p) => void session.prepare(p).catch(() => undefined));
    await session.usePage(page);
    if (place && window) place.done(window);
    // 与内置浏览器一致：主页面要开新窗口时在原页面打开，不多出一个浏览器窗口
    workers.takePopup = (opener, url) => {
      if (opener !== session.mainTarget) return false;
      void session.page.goto(url).catch(() => undefined);
      return true;
    };
    return session;
  }

  private async usePage(page: Page): Promise<void> {
    this.mainTarget = (await (await this.prepare(page)).send('Target.getTargetInfo')).targetInfo.targetId;
  }

  /**
   * 打开主页面，窗口正好包住它。手机竖屏比笔记本屏幕高，放不下时整体缩小显示（底部的筹码、余额才不会被截掉），
   * 网页看到的尺寸不变；返回缩放比例
   */
  private static async newWindow(context: BrowserContext, workers: WorkerMask, mobile: boolean, fit: { width: number; height: number } | null, place: Placement | null): Promise<{ page: Page; scale: number; window?: Rect }> {
    if (!fit) return { page: await context.newPage(), scale: 1 };
    const { takePopup } = workers;
    workers.takePopup = null;
    workers.measuring = true; // 模拟过尺寸的页面量不出窗口里实际能放多大，先不模拟；这时还是空白页
    let page: Page;
    let scale: number;
    let bar: number;
    let cdp: CDPSession;
    let windowId: number;
    try {
      page = await context.newPage();
      if (mobile) {
        // 普通窗口最窄 500，手机页面右边会空一大条；弹出式窗口没有这个限制
        const base = page;
        [page] = await Promise.all([context.waitForEvent('page', { timeout: SIDE_TIMEOUT_MS }), base.evaluate(({ width, height }) => void window.open('', '_blank', `popup,noopener,width=${width},height=${height}`), fit)]);
        await base.close();
      }
      cdp = await context.newCDPSession(page);
      ({ windowId } = await cdp.send('Browser.getWindowForTarget'));
      if (place) {
        // 先摆到位、撑满高度，再量能放多大
        const { area, beside } = place;
        await cdp.send('Browser.setWindowBounds', { windowId, bounds: { left: area.x, top: area.y, width: Math.min(fit.width, area.width - beside), height: area.height } });
      }
      const room = await page.evaluate(() => new Promise<{ width: number; height: number }>((r) => setTimeout(() => r({ width: innerWidth, height: innerHeight }), 300)));
      const { bounds } = await cdp.send('Browser.getWindowForTarget');
      bar = (bounds.height ?? room.height) - room.height;
      scale = Math.min(1, room.width / fit.width, room.height / fit.height);
      if (scale < 0.2) scale = 1; // 没量准
    } finally {
      workers.measuring = false;
      workers.takePopup = takePopup;
    }
    workers.scale = scale;
    // 尺寸没变时 Playwright 不会重新设置，所以先差 1 像素再改回来
    await page.setViewportSize({ width: fit.width, height: fit.height + 1 });
    await page.setViewportSize(fit);
    await cdp.send('Browser.setWindowBounds', { windowId, bounds: { ...(place && { left: place.area.x, top: place.area.y }), width: Math.ceil(fit.width * scale), height: Math.ceil(fit.height * scale) + bar } });
    const { bounds: b } = await cdp.send('Browser.getWindowForTarget');
    await cdp.detach();
    return { page, scale, window: { x: b.left ?? 0, y: b.top ?? 0, width: b.width ?? 0, height: b.height ?? 0 } };
  }

  private prepare(page: Page): Promise<CDPSession> {
    let ready = this.prepared.get(page);
    if (!ready) {
      ready = (async () => {
        const cdp = await page.context().newCDPSession(page);
        await setIdentity(cdp, this.identity, this.region);
        await applyRegion(cdp, this.region);
        if (this.mobile) await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: MOBILE_TOUCH_POINTS });
        // 网站指定大小弹出的窗口：页面已按设定的尺寸模拟（见 WorkerMask.fixMetrics），窗口本身也改过来
        const want = this.page.viewportSize();
        const now = page.viewportSize();
        if (this.mobile && want && now && (now.width !== want.width || now.height !== want.height)) await page.setViewportSize(want);
        return cdp;
      })();
      this.prepared.set(page, ready);
    }
    return ready;
  }

  cdpSession(): Promise<CDPSession> {
    return this.prepare(this.page);
  }

  async setRegion(region: Region): Promise<void> {
    this.region = region;
    this.workers.update({ identity: this.identity, mask: this.mask, region, touchPoints: this.mobile ? MOBILE_TOUCH_POINTS : 0 });
    for (const page of this.page.context().pages()) {
      const cdp = await this.prepare(page);
      await setIdentity(cdp, this.identity, region);
      await applyRegion(cdp, region);
    }
  }

  private watch(): void {
    const page = this.page;
    watchCrash(page, () => {
      if (this.page === page) this.crashed = true;
    });
  }

  async kill(): Promise<void> {
    this.crashed = true;
    // 卡死的渲染进程不会响应 beforeunload，由浏览器进程直接关闭标签页
    await this.page.close({ runBeforeUnload: false }).catch(() => undefined);
  }

  async recover(url: string): Promise<void> {
    const old = this.page;
    const { page, scale } = await ChromeSession.newWindow(old.context(), this.workers, this.mobile, this.fit, this.place);
    this.page = page;
    this.pointerScale = scale;
    await this.usePage(page);
    this.crashed = false;
    this.watch();
    await old.close({ runBeforeUnload: false }).catch(() => undefined);
    await gotoIfNeeded(this.page, url);
  }

  async seal(): Promise<void> {
    await sealPage(this.page, this.mask);
  }

  /**
   * 同一个 Chrome 里的收集页：隐藏着或最小化（见 SIDE_TARGET），身份、登录、代理与主页面相同，画面照常刷新。
   * 不另开无头浏览器：那是另一个浏览器，登录不通用，也更容易被认出来
   */
  async openSide(): Promise<SidePage> {
    const context = this.page.context();
    const { targetInfo } = await (await this.prepare(this.page)).send('Target.getTargetInfo');
    const cdp = await this.browser.newBrowserCDPSession(); // 一直挂着，断开后隐藏页面就被关掉
    const detach = () => cdp.detach().catch(() => undefined);
    this.workers.expectSide = SIDE_TARGET.type;
    try {
      const [page] = await Promise.all([
        context.waitForEvent('page', { timeout: SIDE_TIMEOUT_MS }),
        // hidden 是新参数，Playwright 的类型里还没有
        cdp.send('Target.createTarget', { url: 'about:blank', browserContextId: targetInfo.browserContextId, ...SIDE_TARGET.params } as Parameters<typeof cdp.send<'Target.createTarget'>>[1]),
      ]);
      await this.prepare(page);
      const close = async () => {
        await page.close({ runBeforeUnload: false }).catch(() => undefined);
        await detach();
      };
      return { page, seal: async () => void (await sealPage(page, this.mask)), close };
    } catch (e) {
      await detach();
      throw e;
    } finally {
      this.workers.expectSide = null;
    }
  }

  async close(): Promise<void> {
    await this.browser.close().catch(() => undefined);
    this.workers.close();
    await this.chrome.close();
  }
}

// ───────────────────────── 内嵌视图 ─────────────────────────

export interface EmbeddedTarget {
  /** 内嵌视图 webContents 的 CDP targetId */
  targetId: string;
  cdpEndpoint: string;
  /** 内核版本（如 156.0.8078.129） */
  chromeVersion: string;
  /** 视口自带的 UA（已去掉 Electron 与应用名），非 H5 模式据此生成桌面身份 */
  userAgent: string;
  /** 指纹噪声种子的来源（按账号固定） */
  seed: string;
  /**
   * 主进程操作内嵌视图：崩溃后重新加载、卡死时强制结束渲染进程；
   * 按身份设置请求附带的 Client Hints 请求头（Electron 不会按身份自动发送，也不响应 Accept-CH）
   */
  view: {
    reload(): Promise<void>;
    forceCrash(): void;
    setClientHints(identity: BrowserIdentity): void;
    /** 在同一存储分区开一个不显示的窗口（空白页），返回关闭它的函数 */
    openHidden(size: { width: number; height: number }): Promise<() => void>;
  };
}

interface Connection {
  browser: Browser;
  page: Page;
  cdp: CDPSession;
  /** Playwright 经它连接；Worker 的身份在首次 emulate 时设置 */
  workers: WorkerMask;
  /** 本视图的存储分区（浏览器上下文）：只接管其中的 Worker，应用自己的界面与计算窗口不受影响 */
  contextId: string | undefined;
}

async function connectTarget(target: EmbeddedTarget): Promise<Connection> {
  const workers = await WorkerMask.start(target.cdpEndpoint);
  let browser: Browser | undefined;
  try {
    browser = await chromium.connectOverCDP(workers.endpoint);
    const page = await findPage(browser, target.targetId);
    // 这条连接也连着应用自己的界面：没有人监听弹窗时 Playwright 会自动关掉，界面上的确认框等于一出来就被点了取消。留给用户自己点
    const leaveDialogs = (p: Page) => void p.on('dialog', () => undefined);
    for (const c of browser.contexts()) {
      for (const p of c.pages()) if (p !== page) leaveDialogs(p);
      // 之后打开的看板窗口也一样；它由界面打开，有 opener，收集数据的隐藏页面没有
      c.on('page', (p) => void p.opener().then((o) => o && leaveDialogs(p)).catch(() => undefined));
    }
    const cdp = await page.context().newCDPSession(page);
    const { targetInfo } = await cdp.send('Target.getTargetInfo');
    return { browser, page, cdp, workers, contextId: targetInfo.browserContextId };
  } catch (e) {
    await browser?.close().catch(() => undefined);
    workers.close();
    throw e;
  }
}

async function closeConnection(conn: Connection): Promise<void> {
  await conn.browser.close().catch(() => undefined);
  conn.workers.close();
}

export class EmbeddedSession implements BrowserSession {
  readonly kind = 'builtin' as const;
  pointerScale = 1;
  crashed = false;
  private h5 = false;
  private mouseAsTouch = true;
  private emulation: { settings: EmulatedSettings; scale: number } | null = null;
  /**
   * 当前页面注入的指纹改写；身份变化时替换。handle 在发起注入时就同步记下：
   * 布局变化会并发调用 emulate，晚到的调用据此跳过或排在前一次之后，不会重复注入
   */
  private fingerprint: { key: string; handle: Promise<Disposable | null> } | null = null;
  /** seal 之后收起页面通道的注入；指纹配置变化时随之替换。页面换掉（恢复）后要重新 seal */
  private sealed: { mask: FingerprintMask; handle: Promise<Disposable | null> } | null = null;
  private wantSeal = false;
  /** 报给页面的时区与语言 */
  private region: Region = {};

  private constructor(
    private readonly target: EmbeddedTarget,
    private conn: Connection,
  ) {
    this.watch();
  }

  get page(): Page {
    return this.conn.page;
  }

  private get cdp(): CDPSession {
    return this.conn.cdp;
  }

  async cdpSession(): Promise<CDPSession> {
    return this.cdp;
  }

  static async connect(target: EmbeddedTarget): Promise<EmbeddedSession> {
    return new EmbeddedSession(target, await connectTarget(target));
  }

  private watch(): void {
    const page = this.conn.page;
    watchCrash(page, () => {
      if (this.conn.page === page) this.crashed = true;
    });
  }

  async kill(): Promise<void> {
    this.crashed = true;
    this.target.view.forceCrash();
  }

  async recover(url: string): Promise<void> {
    const old = this.conn;
    await this.target.view.reload();
    // 旧连接里的 Page 已标记崩溃，重新连接拿到新的 Page（注入随旧 Page 失效，emulate 时重新注入）
    this.conn = await connectTarget(this.target);
    this.fingerprint = null;
    this.sealed = null;
    this.wantSeal = false;
    this.crashed = false;
    this.watch();
    await closeConnection(old);
    if (this.emulation) await this.emulate(this.emulation.settings, this.emulation.scale);
    await gotoIfNeeded(this.page, url);
  }

  /** 应用视口模拟；scale 为显示缩放（内嵌视图实际尺寸 = 视口 × scale） */
  async emulate(settings: EmulatedSettings, scale: number): Promise<void> {
    this.emulation = { settings, scale };
    const h5 = settings.pageMode === 'h5';
    const device = h5 ? mobileProfile(settings, this.target.chromeVersion) : null;
    await setScreen(this.cdp, settings, device, scale);
    this.pointerScale = scale;
    // 让用户在内嵌视图里的鼠标操作也按触摸处理（与 DevTools 设备模式一致）
    this.h5 = h5;
    await this.applyMouseAsTouch();
    const identity = device ?? desktopIdentity(this.target.userAgent, this.target.chromeVersion, hostOs());
    const region = this.region;
    await setIdentity(this.cdp, identity, region);
    await applyRegion(this.cdp, region);
    this.target.view.setClientHints(identity);
    // 布局变化会反复调用 emulate，指纹不变时不重复注入；新注入（或撤掉）从下一次加载文档起生效
    const mask = stealthMask(settings, identity, this.target.seed);
    const key = JSON.stringify(mask);
    if (this.fingerprint?.key !== key) {
      const prev = this.fingerprint?.handle;
      const page = this.page;
      const handle = (async () => {
        await prev?.then((h) => h?.dispose()).catch(() => undefined);
        return mask.stealth ? page.addInitScript(maskFingerprint, mask) : null;
      })();
      const entry = { key, handle };
      this.fingerprint = entry;
      // 注入失败时清掉记录，下次 emulate 重试
      await handle.catch((e: unknown) => {
        if (this.fingerprint === entry) this.fingerprint = null;
        throw e;
      });
    } else {
      await this.fingerprint.handle;
    }
    if (this.wantSeal) await this.reseal(mask);
    const { contextId } = this.conn;
    this.conn.workers.activate((t) => t.browserContextId === contextId, { identity, mask, region, touchPoints: h5 ? MOBILE_TOUCH_POINTS : 0 });
  }

  async seal(): Promise<void> {
    this.wantSeal = true;
    // 还没 emulate 过时等首次 emulate 再收起
    if (this.emulation) {
      const { settings } = this.emulation;
      await this.reseal(stealthMask(settings, this.identityOf(settings), this.target.seed));
    }
  }

  /** 收起注入的指纹配置与 mask 不同时替换（和 fingerprint 一样同步记下 handle，并发调用排队） */
  private async reseal(mask: FingerprintMask): Promise<void> {
    if (this.sealed && JSON.stringify(this.sealed.mask) === JSON.stringify(mask)) return void (await this.sealed.handle);
    const prev = this.sealed?.handle;
    const page = this.page;
    const entry = {
      mask,
      handle: (async () => {
        await prev?.then((h) => h?.dispose()).catch(() => undefined);
        return sealPage(page, mask);
      })(),
    };
    this.sealed = entry;
    await entry.handle.catch((e: unknown) => {
      if (this.sealed === entry) this.sealed = null;
      throw e;
    });
  }

  /** 走主页面的同一条调试连接：另开连接会附加到主页面上，让它的身份覆盖失效 */
  async openSide(): Promise<SidePage> {
    if (!this.emulation) throw new Error(t('浏览器还没准备好', 'The browser is not ready yet'));
    const { settings } = this.emulation;
    const [page, closeWindow] = await Promise.all([this.page.context().waitForEvent('page', { timeout: SIDE_TIMEOUT_MS }), this.target.view.openHidden(settings.viewport)]);
    try {
      const cdp = await page.context().newCDPSession(page); // 一直挂着，断开后覆盖即失效
      const identity = this.identityOf(settings);
      await setScreen(cdp, settings, settings.pageMode === 'h5' ? mobileProfile(settings, this.target.chromeVersion) : null, 1);
      await setIdentity(cdp, identity, this.region);
      await applyRegion(cdp, this.region);
      const mask = stealthMask(settings, identity, this.target.seed);
      if (mask.stealth) await page.addInitScript(maskFingerprint, mask);
      return { page, seal: async () => void (await sealPage(page, mask)), close: async () => closeWindow() };
    } catch (e) {
      closeWindow();
      throw e;
    }
  }

  private identityOf(settings: EmulatedSettings): BrowserIdentity {
    return settings.pageMode === 'h5' ? mobileProfile(settings, this.target.chromeVersion) : desktopIdentity(this.target.userAgent, this.target.chromeVersion, hostOs());
  }

  /** 时区与语言随身份一起应用；还没开始模拟时（视图未布局）等首次 emulate 时应用 */
  async setRegion(region: Region): Promise<void> {
    this.region = region;
    if (this.emulation) await this.emulate(this.emulation.settings, this.emulation.scale);
  }

  /** H5 模式下是否把用户的鼠标操作模拟成触摸；采集/编辑标记时需关闭 */
  async setMouseAsTouch(enabled: boolean): Promise<void> {
    this.mouseAsTouch = enabled;
    await this.applyMouseAsTouch();
  }

  private applyMouseAsTouch() {
    return this.cdp.send('Emulation.setEmitTouchEventsForMouse', { enabled: this.h5 && this.mouseAsTouch, configuration: 'mobile' });
  }

  /** 只断开 Playwright 连接；内嵌视图由主进程销毁 */
  async close(): Promise<void> {
    await this.cdp.detach().catch(() => undefined);
    await closeConnection(this.conn);
  }
}

async function findPage(browser: Browser, targetId: string): Promise<Page> {
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline) {
    for (const context of browser.contexts()) {
      for (const page of context.pages()) {
        const s = await context.newCDPSession(page);
        try {
          const { targetInfo } = await s.send('Target.getTargetInfo');
          if (targetInfo.targetId === targetId) return page;
        } finally {
          await s.detach().catch(() => undefined);
        }
      }
    }
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error(t('未能连接到内嵌浏览器页面', "Couldn't connect to the embedded browser page"));
}
