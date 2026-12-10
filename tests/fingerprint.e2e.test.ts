/**
 * 指纹端到端：本机 Chrome（无头）按机型模拟时，页面、JS 新建的 iframe、专用 / 共享 / Service Worker
 * 报出同一套身份与显卡（Service Worker 重启后也一样）；webdriver 为 false；Canvas / Audio 噪声按种子固定且纯色区域不变。
 */
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { launchChrome, type BrowserSession } from '../electron/browser/sessions';
import { BrowserSettingsSchema } from '../shared/types';
import { PAGE, SW } from './fixtures/fingerprint-page';

let server: Server;
let base = '';
beforeAll(async () => {
  server = createServer((req, res) => {
    if (req.url === '/sw.js') return res.writeHead(200, { 'content-type': 'text/javascript' }).end(SW);
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(PAGE);
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
});
afterAll(() => new Promise<void>((r) => server.close(() => r())));

async function open(seed: string, viewport = { width: 360, height: 800 }): Promise<BrowserSession> {
  const session = await launchChrome(BrowserSettingsSchema.parse({ kind: 'chrome', pageMode: 'h5', viewport }), { headless: true, seed });
  await session.page.goto(base);
  return session;
}

describe('外部 Chrome 指纹', () => {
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

  it('iPhone 机型：Worker 里也没有 Client Hints', async () => {
    const session = await open('a', { width: 390, height: 844 });
    try {
      const r = await session.page.evaluate(() => (window as unknown as { measure(): Promise<Record<string, unknown>> }).measure());
      const expected = { ua: expect.stringContaining('iPhone'), platform: 'iPhone', uaPlatform: '', renderer: 'Apple GPU' };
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
