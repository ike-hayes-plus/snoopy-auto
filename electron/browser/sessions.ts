/**
 * 浏览器会话：执行器只依赖 Playwright Page，两种浏览器在此适配。
 *
 * - builtin：页面内嵌在 Electron 窗口中央的 WebContentsView，Playwright 通过本进程的
 *   远程调试端口（仅 127.0.0.1）连接；H5 模式经 CDP 模拟移动设备并按比例缩放显示。
 * - chrome：Playwright 以 channel 'chrome' 启动本机已安装的 Chrome，独立窗口。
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
  close(): Promise<void>;
}

// ───────────────────────── 外部 Chrome ─────────────────────────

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
  const page = await context.newPage();
  return {
    kind: 'chrome',
    page,
    pointerScale: 1,
    close: () => browser.close(),
  };
}

// ───────────────────────── 内嵌视图 ─────────────────────────

export interface EmbeddedTarget {
  /** 内嵌视图 webContents 的 CDP targetId */
  targetId: string;
  cdpEndpoint: string;
  /** 非 H5 模式恢复用的 UA */
  defaultUserAgent: string;
}

export class EmbeddedSession implements BrowserSession {
  readonly kind = 'builtin' as const;
  pointerScale = 1;
  private h5 = false;
  private mouseAsTouch = true;

  private constructor(
    private readonly browser: Browser,
    readonly page: Page,
    private readonly cdp: CDPSession,
    private readonly defaultUserAgent: string,
  ) {}

  static async connect(target: EmbeddedTarget): Promise<EmbeddedSession> {
    const browser = await chromium.connectOverCDP(target.cdpEndpoint);
    try {
      const page = await findPage(browser, target.targetId);
      const cdp = await page.context().newCDPSession(page);
      return new EmbeddedSession(browser, page, cdp, target.defaultUserAgent);
    } catch (e) {
      await browser.close().catch(() => undefined);
      throw e;
    }
  }

  /** 应用视口模拟；scale 为显示缩放（内嵌视图实际尺寸 = 视口 × scale） */
  async emulate(settings: BrowserSettings, scale: number): Promise<void> {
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
    await this.cdp.send('Emulation.setUserAgentOverride', { userAgent: h5 ? IPHONE_UA : this.defaultUserAgent });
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
    await this.browser.close().catch(() => undefined);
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
