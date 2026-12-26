/**
 * 指纹端到端：本机 Chrome（无头）按机型模拟时，页面、JS 新建的 iframe、专用 / 共享 / Service Worker
 * 报出同一套身份；开了反检测时显卡也一致（Service Worker 重启后也一样）、webdriver 为 false、
 * Canvas / Audio 噪声按种子固定且纯色区域不变；没开时这些都保持浏览器原样。
 */
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { launchChrome, type BrowserSession } from '../core/browser/sessions';
import { clickAt, locateTarget } from '../core/runner/targets';
import { AppConfigSchema, BrowserSettingsSchema } from '../shared/types';
import { PAGE, SW } from './fixtures/fingerprint-page';

let server: Server;
let base = '';
beforeAll(async () => {
  server = createServer((req, res) => {
    if (req.url === '/sw.js') return res.writeHead(200, { 'content-type': 'text/javascript' }).end(SW);
    // 标题为请求带的 UA
    if (req.url?.startsWith('/ua')) return res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(`<title>${req.headers['user-agent']}</title>`);
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(PAGE);
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
});
afterAll(() => new Promise<void>((r) => server.close(() => r())));

async function open(seed: string, viewport = { width: 360, height: 800 }, antiDetect = true): Promise<BrowserSession> {
  const session = await launchChrome(BrowserSettingsSchema.parse({ kind: 'chrome', pageMode: 'h5', viewport, antiDetect }), { headless: true, seed });
  await session.page.goto(base);
  return session;
}

describe('外部 Chrome 指纹', () => {
  it('默认不开反检测：机型身份照常模拟，webdriver、显卡、Canvas 读数保持原样', async () => {
    const read = async (seed: string) => {
      const session = await open(seed, undefined, false);
      try {
        const r = await session.page.evaluate(() => (window as unknown as { measure(): Promise<Record<string, any>> }).measure());
        const n = await session.page.evaluate(() => (window as unknown as { noise(): Promise<{ canvas: string }> }).noise());
        return { r, n };
      } finally {
        await session.close();
      }
    };
    const a = await read('a');
    const b = await read('b');
    for (const scope of ['page', 'iframe', 'worker', 'shared', 'service']) {
      expect(a.r[scope].ua, scope).toContain('Android 10; K');
      expect(a.r[scope].renderer, scope).not.toBe('Mali-G78');
    }
    expect(a.r.webdriver).toBe(true);
    // 不同账号读出的 Canvas 完全一样：没有加噪声
    expect(b.n.canvas).toBe(a.n.canvas);
  }, 90_000);

  it('页面、iframe、各类 Worker 报同一套身份与显卡（Android 机型）', async () => {
    const session = await open('a');
    try {
      const r = await session.page.evaluate(() => (window as unknown as { measure(): Promise<Record<string, unknown>> }).measure());
      const expected = { ua: expect.stringContaining('Android 10; K'), platform: 'Linux armv81', uaPlatform: 'Android', renderer: 'Mali-G78' };
      for (const scope of ['page', 'iframe', 'worker', 'shared', 'service']) expect(r[scope], scope).toEqual(expected);
      expect(r.webdriver).toBe(false);
      expect(r.native).toBe('function getParameter() { [native code] }|getParameter');
      expect(r.stackTop).toBe('probeCaller');
    } finally {
      await session.close();
    }
  }, 60_000);

  it('提交表单开的新窗口（带着数据，不能换到原页面打开）：第一个请求就带着模拟的 UA，与脚本里看到的一致', async () => {
    const session = await open('a');
    try {
      for (let i = 0; i < 5; i++) {
        const [popup] = await Promise.all([session.page.waitForEvent('popup'), session.page.evaluate((n) => {
          const f = Object.assign(document.createElement('form'), { method: 'post', target: '_blank', action: `/ua?${n}` });
          document.body.append(f);
          f.submit();
        }, i)]);
        await popup.waitForURL(/\/ua/);
        expect(await popup.evaluate(() => document.title)).toBe(await session.page.evaluate(() => navigator.userAgent));
        await popup.close();
      }
    } finally {
      await session.close();
    }
  }, 60_000);

  it.each(['h5', 'web'] as const)('网站开新窗口（%s）：在原页面打开、只请求一次；收集页隐藏着、照常刷新画面', async (pageMode) => {
    const asked: string[] = [];
    const s = createServer((q, r) => (asked.push(q.url!), void r.setHeader('content-type', 'text/html').end('<meta name="viewport" content="width=device-width"><p>x</p>')));
    await new Promise<void>((r) => s.listen(0, () => r()));
    const { port } = s.address() as AddressInfo;
    const viewport = pageMode === 'h5' ? { width: 390, height: 844 } : { width: 1280, height: 720 };
    const session = await launchChrome(BrowserSettingsSchema.parse({ kind: 'chrome', pageMode, viewport }), { headless: true });
    const { page } = session;
    const pages = () => page.context().pages().length;
    try {
      const home = `http://127.0.0.1:${port}/`;
      const link = "document.body.append(Object.assign(document.createElement('a'), { href: '/c', target: '_blank', id: 'l' })), l.click()";
      for (const [path, js] of [['/a', "window.open('/a', '_blank', 'width=1200,height=700')"], ['/b', "window.open('/b', '_blank', 'noopener')"], ['/c', link], ['/f', "const w = window.open('', '_blank', 'width=900,height=600'); setTimeout(() => (w.location.href = '/f'), 100)"]] as const) {
        await page.goto(home);
        await page.evaluate(`void setTimeout(() => { ${js} })`);
        await page.waitForURL(`**${path}`);
        expect(asked.filter((u) => u === path)).toHaveLength(1);
        await expect.poll(pages).toBe(1);
      }
      // 跨站框架里开的也一样
      await page.goto(home);
      await page.evaluate((src) => new Promise((r) => document.body.append(Object.assign(document.createElement('iframe'), { src, onload: r }))), `http://localhost:${port}/frame`);
      await page.frames()[1]!.evaluate("void setTimeout(() => window.open('/d'))");
      await page.waitForURL('**/d');
      expect(asked.filter((u) => u === '/d')).toHaveLength(1);
      await expect.poll(pages).toBe(1);

      const side = await session.openSide();
      const browser = await page.context().browser()!.newBrowserCDPSession();
      const targets = (await browser.send('Target.getTargets')).targetInfos.filter((x) => x.type === 'page' && x.browserContextId);
      expect(targets).toHaveLength(process.platform === 'darwin' ? 1 : 2); // Mac 上隐藏着，Chrome 不把它算作标签页；Windows 上是最小化的窗口
      await side.page.goto(home);
      expect(await side.page.evaluate('[innerWidth, innerHeight, document.visibilityState]')).toEqual([viewport.width, viewport.height, 'visible']);
      const id = () => side.page.evaluate('[navigator.userAgent, navigator.platform, navigator.maxTouchPoints, devicePixelRatio].join()');
      expect(await id()).toBe(await page.evaluate('[navigator.userAgent, navigator.platform, navigator.maxTouchPoints, devicePixelRatio].join()'));
      expect(await side.page.evaluate('new Promise((r) => { let n = 0; const f = () => (++n < 10 ? requestAnimationFrame(f) : r(n)); f(); setTimeout(() => r(n), 3000); })')).toBe(10);
      await side.close();
      await expect.poll(pages).toBe(1);
      expect(page.isClosed()).toBe(false);

      // 恢复后换了页面，仍在新的主页面里打开
      await session.recover(home);
      await session.page.evaluate("void setTimeout(() => window.open('/e'))");
      await session.page.waitForURL('**/e');
    } finally {
      await session.close();
      s.closeAllConnections();
      s.close();
    }
  }, 60_000);

  it('跨域 iframe：请求、脚本里的 UA 与触摸点数、时区都和外层页面一致', async () => {
    const session = await open('a');
    try {
      await session.setRegion({ timezone: 'Asia/Tokyo' });
      const url = base.replace('127.0.0.1', 'localhost') + 'ua';
      const read = () => ({ ua: navigator.userAgent, platform: navigator.platform, touch: navigator.maxTouchPoints, tz: new Intl.DateTimeFormat().resolvedOptions().timeZone });
      for (let i = 0; i < 3; i++) {
        await session.page.goto(base);
        await session.page.evaluate((src) => new Promise((r) => document.body.append(Object.assign(document.createElement('iframe'), { src, onload: r }))), url);
        const frame = session.page.frames().find((f) => f.url() === url)!;
        const outer = await session.page.evaluate(read);
        expect(outer).toMatchObject({ ua: expect.stringContaining('Android 10; K'), tz: 'Asia/Tokyo' });
        expect(outer.touch).toBeGreaterThan(0);
        expect(await frame.evaluate(read)).toEqual(outer);
        expect(await frame.title().catch(() => frame.evaluate(() => document.title))).toBe(outer.ua);
      }
    } finally {
      await session.close();
    }
  }, 60_000);

  it('网站指定大小弹出窗口、再提交表单进去：仍是设定的手机尺寸，第一段脚本看到的就对', async () => {
    const server = createServer((_q, r) => void r.setHeader('content-type', 'text/html').end('<meta name="viewport" content="width=device-width"><script>window.first = [innerWidth, innerHeight, screen.width, screen.height, navigator.maxTouchPoints, screen.orientation.type]</script>'));
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
    const url = `http://127.0.0.1:${(server.address() as { port: number }).port}/`;
    const session = await launchChrome(BrowserSettingsSchema.parse({ kind: 'chrome', pageMode: 'h5', viewport: { width: 390, height: 844 }, antiDetect: true }), { headless: true });
    try {
      await session.page.goto(url);
      const main = await session.page.evaluate('window.first');
      const [popup] = await Promise.all([session.page.context().waitForEvent('page'), session.page.evaluate((u) => {
        window.open('', 'pop', 'width=1200,height=700');
        const f = Object.assign(document.createElement('form'), { method: 'post', target: 'pop', action: u });
        document.body.append(f);
        f.submit();
      }, url)]);
      await popup.waitForURL(url);
      expect(main).toEqual([390, 844, 390, 844, 5, 'portrait-primary']);
      expect(await popup.evaluate('window.first')).toEqual(main);
      await expect.poll(() => popup.viewportSize()).toEqual({ width: 390, height: 844 });
      expect(await popup.evaluate('[innerWidth, innerHeight]')).toEqual([390, 844]);
    } finally {
      await session.close();
      server.close();
    }
  });

  // 要真的开窗口：没有屏幕的机器上跳过
  it.skipIf(process.platform === 'linux' && !process.env.DISPLAY)('窗口放不下整个页面：缩小到整页都看得见，网页看到的尺寸不变，点按落在目标上', async () => {
    const viewport = { width: 390, height: 1500 };
    const session = await launchChrome(BrowserSettingsSchema.parse({ kind: 'chrome', pageMode: 'h5', viewport }), { headless: false });
    try {
      const { page } = session;
      await page.context().route('http://fit.localhost/', (r) => r.fulfill({ contentType: 'text/html', body: '<meta name="viewport" content="width=device-width"><body style="margin:0"><script>hits = []; addEventListener("click", (e) => hits.push([Math.round(e.clientX), Math.round(e.clientY)]))</script>' }));
      for (const round of [1, 2]) {
        if (round === 1) await page.goto('http://fit.localhost/');
        else await session.recover('http://fit.localhost/');
        const k = session.pointerScale;
        // 窗口贴着页面，右边不留空
        const { bounds } = await (await session.page.context().newCDPSession(session.page)).send('Browser.getWindowForTarget');
        expect(Math.abs(bounds.width! - 390 * k)).toBeLessThan(60);
        expect(k).toBeLessThan(0.9);
        expect(await session.page.evaluate('[innerWidth, innerHeight, document.visibilityState]')).toEqual([390, 1500, 'visible']);
        await session.page.waitForTimeout(500);
        await session.page.touchscreen.tap(360 * k, 1470 * k);
        await expect.poll(() => session.page.evaluate('hits.length')).toBe(1);
        const [x, y] = await session.page.evaluate<[number, number]>('hits[0]');
        expect(Math.abs(x - 360)).toBeLessThanOrEqual(3);
        expect(Math.abs(y - 1470)).toBeLessThanOrEqual(3);
      }
      expect(session.page.context().pages()).toHaveLength(1);
    } finally {
      await session.close();
    }
  }, 60_000);

  it.skipIf(process.platform === 'linux' && !process.env.DISPLAY)('和应用并排：窗口在左上角、不超出给它的高度，重开页面还在那里；太宽并排不下的不摆', async () => {
    const area = { x: 40, y: 60, width: 1200, height: 600 };
    const placed: { x: number; y: number; width: number; height: number }[] = [];
    const place = { area, beside: 780, done: (w: (typeof placed)[number]) => void placed.push(w) };
    const session = await launchChrome(BrowserSettingsSchema.parse({ kind: 'chrome', pageMode: 'h5', viewport: { width: 390, height: 844 } }), { headless: false, place });
    try {
      const now = async () => (await (await session.page.context().newCDPSession(session.page)).send('Browser.getWindowForTarget')).bounds;
      expect(placed).toHaveLength(1);
      for (const round of [1, 2]) {
        if (round === 2) await session.recover('about:blank');
        const b = await now();
        expect([b.left, b.top]).toEqual([40, 60]);
        expect(b.height).toBeLessThanOrEqual(602);
        expect(b.height).toBeGreaterThan(560);
        expect(Math.abs(b.width! - 390 * session.pointerScale)).toBeLessThan(60);
        await session.page.setContent('<meta name="viewport" content="width=device-width">');
        await expect.poll(() => session.page.evaluate('[innerWidth, innerHeight]')).toEqual([390, 844]);
      }
      expect(placed[0]!.width).toBe((await now()).width);
    } finally {
      await session.close();
    }
    const wide = await launchChrome(BrowserSettingsSchema.parse({ kind: 'chrome', pageMode: 'web', viewport: { width: 1280, height: 720 } }), { headless: false, place });
    await wide.close();
    expect(placed).toHaveLength(1);
  }, 60_000);

  it('跨域 iframe：里面的尺寸正确，触摸落在目标上，不按像素比缩小', async () => {
    const session = await open('a', undefined, false);
    const { page } = session;
    try {
      const url = base.replace('127.0.0.1', 'localhost') + 'ua';
      await page.setContent(`<meta name="viewport" content="width=device-width"><iframe id="f" src="${url}" style="position:absolute;left:30px;top:150px;width:300px;height:600px;border:0"></iframe>`);
      const frame = page.frames().find((f) => f.url() === url)!;
      await frame.waitForLoadState();
      await frame.evaluate(() => {
        document.body.innerHTML = '<button id="b" style="position:absolute;left:100px;top:450px;width:40px;height:40px">b</button>';
        addEventListener('click', (e) => ((window as any).at = [e.clientX, e.clientY, (e.target as Element).id]));
      });
      expect(await frame.evaluate(() => [innerWidth, innerHeight, devicePixelRatio])).toEqual([300, 600, 3]);
      const config = AppConfigSchema.parse({ domComponents: [{ id: 'b', name: 'b', selector: '#b', framePath: ['#f'] }], browser: { pageMode: 'h5', antiDetect: false } });
      const ctx = { page, config, pointerScale: () => 1 } as any;
      const at = await locateTarget(ctx, { kind: 'dom', componentId: 'b' });
      if (!at.ok) throw new Error(at.reason);
      await clickAt(ctx, at.value);
      await expect.poll(() => frame.evaluate(() => (window as any).at)).toEqual([120, 470, 'b']);
    } finally {
      await session.close();
    }
  }, 60_000);

  it('页面自己替换了 Function.prototype.toString（core-js 的做法）：不会互相调用到栈溢出，改写过的函数仍显示原生代码', async () => {
    const session = await open('a');
    try {
      const r = await session.page.evaluate(() => {
        // 与 core-js 的 inspectSource 相同：先存下当时的 toString，替换后的实现再调它
        const replace = (proto: Function) => {
          const original = proto.toString;
          proto.toString = function toString(this: unknown) {
            return original.call(this as Function);
          };
        };
        const frame = document.body.appendChild(document.createElement('iframe'));
        const inner = frame.contentWindow as unknown as typeof globalThis;
        replace(Function.prototype);
        replace(inner.Function.prototype);
        class A {
          static toString() {
            return 'A!';
          }
        }
        class B extends A {}
        const read = (f: Function) => Function.prototype.toString.call(f);
        return {
          plain: read(function plain() {}),
          patched: read(WebGLRenderingContext.prototype.getParameter),
          inner: read(inner.WebGLRenderingContext.prototype.getParameter),
          classB: read(B),
        };
      });
      expect(r.plain).toMatch(/^function plain\(\)/);
      expect(r.patched).toBe('function getParameter() { [native code] }');
      expect(r.inner).toBe('function getParameter() { [native code] }');
      expect(r.classB).toMatch(/^class B/);
    } finally {
      await session.close();
    }
  }, 60_000);

  it('Service Worker 闲置被停掉、重新启动后仍报模拟的身份与显卡', async () => {
    const session = await open('a');
    try {
      const ask = () =>
        session.page.evaluate(async () => {
          const reg = await navigator.serviceWorker.register('/sw.js');
          await navigator.serviceWorker.ready;
          return await new Promise((r, j) => {
            navigator.serviceWorker.onmessage = (e) => r(e.data);
            reg.active!.postMessage(1);
            setTimeout(() => j(new Error('timeout')), 5000);
          });
        });
      const expected = { ua: expect.stringContaining('Android 10; K'), platform: 'Linux armv81', uaPlatform: 'Android', renderer: 'Mali-G78' };
      expect(await ask()).toEqual(expected);
      const cdp = await session.page.context().newCDPSession(session.page);
      await cdp.send('ServiceWorker.enable');
      await cdp.send('ServiceWorker.stopAllWorkers');
      expect(await ask()).toEqual(expected);
    } finally {
      await session.close();
    }
  }, 60_000);

  it('iPhone 机型：页面与各类 Worker 都没有 navigator.userAgentData（Safari 没有 Client Hints）', async () => {
    const session = await open('a', { width: 390, height: 844 });
    try {
      const r = await session.page.evaluate(() => (window as unknown as { measure(): Promise<Record<string, unknown>> }).measure());
      const expected = { ua: expect.stringContaining('iPhone'), platform: 'iPhone', uaPlatform: null, renderer: 'Apple GPU' };
      for (const scope of ['page', 'worker', 'shared', 'service']) expect(r[scope], scope).toEqual(expected);
    } finally {
      await session.close();
    }
  }, 60_000);

  it('Canvas / Audio 噪声：同一种子固定，不同种子不同，纯色区域不变', async () => {
    const noise = async (seed: string) => {
      const session = await open(seed);
      try {
        return await session.page.evaluate(() => (window as unknown as { noise(): Promise<{ canvas: string; canvasAgain: string; solid: boolean; audio: number; rawDiff: number }> }).noise());
      } finally {
        await session.close();
      }
    };
    const a1 = await noise('a');
    const a2 = await noise('a');
    const b = await noise('b');
    expect(a1.canvas).toBe(a1.canvasAgain);
    expect(a1.solid).toBe(true);
    expect(a1.rawDiff).toBeGreaterThan(0);
    expect(a2.canvas).toBe(a1.canvas);
    expect(a2.audio).toBe(a1.audio);
    expect(b.canvas).not.toBe(a1.canvas);
    expect(b.audio).not.toBe(a1.audio);
  }, 90_000);
});
