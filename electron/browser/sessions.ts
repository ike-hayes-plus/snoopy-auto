/**
 * 浏览器会话：执行器只依赖 Playwright Page，两种浏览器在此适配。
 *
 * - builtin：页面内嵌在 Electron 窗口中央的 WebContentsView，Playwright 通过本进程的
 *   远程调试端口（仅 127.0.0.1）连接；H5 模式经 CDP 模拟移动设备并按比例缩放显示。
 * - chrome：Playwright 以 channel 'chrome' 启动本机已安装的 Chrome，独立窗口。
 *
 * Playwright 的 Page 一旦崩溃就永久不可用（reload / goto 都会失败），恢复时换成新的 Page：
 * 外部 Chrome 在同一上下文新开页面（保留登录状态）；内嵌视图重新加载后重新连接。
 */
import { chromium, type Browser, type CDPSession, type Page } from 'playwright-core';
import type { BrowserSettings } from '../../shared/types';

export const IPHONE_UA =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1';

export interface BrowserSession {
  readonly kind: BrowserSettings['kind'];
  readonly page: Page;
  /**
   * 页面 CSS 像素 → CDP 输入坐标的倍数。内嵌视图缩放显示时，Chromium 按缩放后的视图像素
   * 解释 Input.dispatch* 坐标，需乘以显示缩放；外部 Chrome 恒为 1。
   */
  readonly pointerScale: number;
  /** 当前页面已崩溃（等待 recover） */
  readonly crashed: boolean;
  /** 强制结束当前页面（页面卡死时），之后需 recover */
  kill(): Promise<void>;
  /** 换上新页面并打开 url；之后 page 为新对象，页面上挂的监听、注入都需重新挂 */
  recover(url: string): Promise<void>;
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

/** Playwright 启动 Chrome 时默认已关闭后台定时器节流与遮挡降频 */
export async function launchChrome(settings: BrowserSettings, opts: { headless?: boolean } = {}): Promise<BrowserSession> {
  const h5 = settings.pageMode === 'h5';
  const browser = await chromium.launch({ channel: 'chrome', headless: opts.headless ?? false });
  const context = await browser.newContext({
    viewport: settings.viewport,
    isMobile: h5,
    hasTouch: h5,
    deviceScaleFactor: h5 ? 3 : 1,
    userAgent: h5 ? IPHONE_UA : undefined,
  });
  return new ChromeSession(browser, await context.newPage());
}

class ChromeSession implements BrowserSession {
  readonly kind = 'chrome' as const;
  readonly pointerScale = 1;
  crashed = false;

  constructor(
    private readonly browser: Browser,
    public page: Page,
  ) {
    this.watch();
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
    this.page = await old.context().newPage();
    this.crashed = false;
    this.watch();
    await old.close({ runBeforeUnload: false }).catch(() => undefined);
    await gotoIfNeeded(this.page, url);
  }

  close(): Promise<void> {
    return this.browser.close();
  }
}

// ───────────────────────── 内嵌视图 ─────────────────────────

export interface EmbeddedTarget {
  /** 内嵌视图 webContents 的 CDP targetId */
  targetId: string;
  cdpEndpoint: string;
  /** 非 H5 模式恢复用的 UA */
  defaultUserAgent: string;
  /** 主进程操作内嵌视图：崩溃后重新加载、卡死时强制结束渲染进程 */
  view: { reload(): Promise<void>; forceCrash(): void };
}

interface Connection {
  browser: Browser;
  page: Page;
  cdp: CDPSession;
}

async function connectTarget(target: EmbeddedTarget): Promise<Connection> {
  const browser = await chromium.connectOverCDP(target.cdpEndpoint);
  try {
    const page = await findPage(browser, target.targetId);
    const cdp = await page.context().newCDPSession(page);
    return { browser, page, cdp };
  } catch (e) {
    await browser.close().catch(() => undefined);
    throw e;
  }
}

export class EmbeddedSession implements BrowserSession {
  readonly kind = 'builtin' as const;
  pointerScale = 1;
  crashed = false;
  private h5 = false;
  private mouseAsTouch = true;
  private emulation: { settings: BrowserSettings; scale: number } | null = null;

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
    // 旧连接里的 Page 已标记崩溃，重新连接拿到新的 Page
    this.conn = await connectTarget(this.target);
    this.crashed = false;
    this.watch();
    await old.browser.close().catch(() => undefined);
    if (this.emulation) await this.emulate(this.emulation.settings, this.emulation.scale);
    await gotoIfNeeded(this.page, url);
  }

  /** 应用视口模拟；scale 为显示缩放（内嵌视图实际尺寸 = 视口 × scale） */
  async emulate(settings: BrowserSettings, scale: number): Promise<void> {
    this.emulation = { settings, scale };
    const h5 = settings.pageMode === 'h5';
    const { width, height } = settings.viewport;
    await this.cdp.send('Emulation.setDeviceMetricsOverride', {
      width,
      height,
      deviceScaleFactor: h5 ? 3 : 0,
      mobile: h5,
      scale,
    });
    this.pointerScale = scale;
    await this.cdp.send('Emulation.setTouchEmulationEnabled', { enabled: h5, maxTouchPoints: h5 ? 5 : undefined });
    // 让用户在内嵌视图里的鼠标操作也按触摸处理（与 DevTools 设备模式一致）
    this.h5 = h5;
    await this.applyMouseAsTouch();
    await this.cdp.send('Emulation.setUserAgentOverride', { userAgent: h5 ? IPHONE_UA : this.target.defaultUserAgent });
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
    await this.conn.browser.close().catch(() => undefined);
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
  throw new Error('未能连接到内嵌浏览器页面');
}
