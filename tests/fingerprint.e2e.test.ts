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

  it('弹出的新窗口：第一个请求就带着模拟的 UA，与脚本里看到的一致', async () => {
    const session = await open('a');
    try {
      for (let i = 0; i < 5; i++) {
        const [popup] = await Promise.all([session.page.waitForEvent('popup'), session.page.evaluate((n) => void window.open(`/ua?${n}`), i)]);
        await popup.waitForLoadState();
        expect(await popup.evaluate(() => document.title)).toBe(await session.page.evaluate(() => navigator.userAgent));
        await popup.close();
      }
    } finally {
      await session.close();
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
