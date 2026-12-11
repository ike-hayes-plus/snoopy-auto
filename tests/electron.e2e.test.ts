/**
 * Electron 内嵌浏览器端到端：经 preload API 保存配置、打开内置浏览器、运行流程。
 * 需先 pnpm build。
 */
import { mkdtemp, writeFile } from 'node:fs/promises';
import { createServer, type IncomingHttpHeaders } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import electronPath from 'electron';
import { _electron, type ElectronApplication, type Page } from 'playwright-core';
import { afterAll, beforeAll, expect, it } from 'vitest';
import type { LogEntry, RunnerState } from '../shared/ipc';
import { demoConfig } from './fixtures/demo-config';
import { PAGE, SW } from './fixtures/fingerprint-page';
import { startFixtures, type FixtureServers } from './fixtures/server';

let fx: FixtureServers;
let app: ElectronApplication;
let ui: Page;

beforeAll(async () => {
  fx = await startFixtures();
  app = await _electron.launch({
    executablePath: electronPath as unknown as string,
    args: [join(import.meta.dirname, '..')],
    env: { ...process.env, SNOOPY_DATA_DIR: await mkdtemp(join(tmpdir(), 'snoopy-data-')) },
  });
  ui = await app.firstWindow();
  await ui.waitForFunction(() => 'snoopy' in window);
  await ui.evaluate(() => {
    const w = window as unknown as { logs: unknown[]; snoopy: { onLogs(cb: (e: unknown[]) => void): void } };
    w.logs = [];
    w.snoopy.onLogs((e) => w.logs.push(...e));
  });
}, 60_000);

afterAll(async () => {
  await app?.close();
  await fx?.close();
});

it('内置浏览器（H5 模拟 + 缩放显示）跑通 iframe canvas 流程', async () => {
  const config = demoConfig(fx.host);
  config.browser.url = '{{host}}/index.html';
  await ui.evaluate(async (c) => {
    const s = (window as any).snoopy;
    await s.saveConfig(c);
    // 中央区域高度不足 844，触发缩放
    s.setViewArea({ x: 400, y: 80, width: 640, height: 600 });
    await s.openBrowser();
    await s.runFlow('main');
  }, config);

  const state = await waitIdle();
  const logs: LogEntry[] = await ui.evaluate(() => (window as any).logs);
  const pageInfo = await app.evaluate(async ({ BrowserWindow }) => {
    const v = BrowserWindow.getAllWindows().find((w) => !w.webContents.getURL().startsWith('about:'))!.contentView.children[0] as Electron.WebContentsView;
    return v.webContents.executeJavaScript('JSON.stringify({ events: window.events, w: innerWidth, h: innerHeight, dpr: devicePixelRatio, btn: document.getElementById("submit").getBoundingClientRect() })');
  });
  const text = logs.map((l) => `${l.level} ${l.message}`).join('\n') + '\n' + pageInfo;
  await writeFile(join(tmpdir(), 'snoopy-electron-e2e.log'), text);
  expect(state.error, text).toBeUndefined();
  expect(state.stepStatuses).toMatchObject({ s7: 'done', s8: 'done' });
  expect(text).toContain('已关闭弹窗「广告」');

  const browser = await ui.evaluate(() => (window as any).snoopy.getBrowserState());
  expect(browser).toMatchObject({ open: true, kind: 'builtin' });
  expect(browser.url).toContain('/index.html');

  // 视图尺寸 = 390×844 × (600/844)，居中放入中央区域
  const bounds = await app.evaluate(({ BrowserWindow }) => {
    const v = BrowserWindow.getAllWindows().find((w) => !w.webContents.getURL().startsWith('about:'))!.contentView.children[0]!;
    return v.getBounds();
  });
  expect(bounds.height).toBe(600);
  expect(bounds.width).toBe(Math.round(390 * (600 / 844)));
  await saveWindowShot('snoopy-electron-h5.png');
}, 60_000);

it.each(['h5', 'web'] as const)('内置浏览器开反检测（拟人输入 + 缩放显示，%s 模式）跑通主流程', async (pageMode) => {
  const base = demoConfig(fx.host);
  const config = { ...base, browser: { ...base.browser, url: '{{host}}/index.html', pageMode, antiDetect: true } };
  await ui.evaluate(async (c) => {
    const s = (window as any).snoopy;
    await s.closeBrowser();
    await s.saveConfig(c);
    s.setViewArea({ x: 400, y: 80, width: 640, height: 600 });
    await s.openBrowser();
    await s.runFlow('main');
  }, config);
  const state = await waitIdle();
  const logs: LogEntry[] = await ui.evaluate(() => (window as any).logs);
  const pageInfo = await app.evaluate(async ({ BrowserWindow }) => {
    const v = BrowserWindow.getAllWindows().find((w) => !w.webContents.getURL().startsWith('about:'))!.contentView.children[0] as Electron.WebContentsView;
    const frames = v.webContents.mainFrame.framesInSubtree;
    const game = frames.find((f) => f.url.includes('game'));
    return JSON.stringify({ events: await v.webContents.executeJavaScript('window.events.slice(-12)'), hits: await game?.executeJavaScript('window.hits') });
  });
  const text = logs.map((l) => `${l.level} ${l.message}`).join('\n') + '\n' + pageInfo;
  expect(state.error, text).toBeUndefined();
  expect(state.stepStatuses).toMatchObject({ s7: 'done', s8: 'done' });
  expect(text).toContain('已关闭弹窗「广告」');
}, 90_000);

it('内置浏览器 Web 模式（鼠标点击 + 缩放显示）', async () => {
  const base = demoConfig(fx.host);
  const config = { ...base, browser: { ...base.browser, pageMode: 'web' as const, viewport: { width: 1280, height: 800 } } };
  await ui.evaluate(async (c) => {
    const s = (window as any).snoopy;
    (window as any).logs.length = 0;
    await s.saveConfig(c);
    await s.openBrowser();
    await s.runFlow('main');
  }, config);
  const state = await waitIdle();
  const logs: LogEntry[] = await ui.evaluate(() => (window as any).logs);
  expect(state.error, logs.map((l) => l.message).join('\n')).toBeUndefined();
  expect(state.stepStatuses).toMatchObject({ s7: 'done', s8: 'done' });
  const bounds = await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((w) => !w.webContents.getURL().startsWith('about:'))!.contentView.children[0]!.getBounds());
  expect(bounds.width).toBe(640);
  await saveWindowShot('snoopy-electron-web.png');
}, 60_000);

it('内置浏览器：区域颜色条件、对话框自动确定、页面崩溃后自动恢复', async () => {
  const base = demoConfig(fx.host);
  const orange = { kind: 'regionColor', regionId: 'claim', color: '#ff9900', tolerance: 40, minRatio: 0.5 };
  const config = {
    ...base,
    browser: { ...base.browser, url: '{{host}}/index.html' }, // H5 + 缩放显示
    flows: [
      {
        id: 'rel',
        name: '可靠性',
        steps: [
          { id: 'r1', type: 'navigate', url: '{{host}}/index.html' },
          { id: 'r2', type: 'assert', condition: { ...orange, negate: true } },
          { id: 'r3', type: 'wait', timeoutMs: 5000, condition: orange },
          { id: 'r4', type: 'wait', timeoutMs: 3000, condition: { kind: 'script', expression: "window.answer ?? (setTimeout(() => (window.answer = String(confirm('继续吗？'))), 0), false)" } },
          { id: 'r5', type: 'assert', condition: { kind: 'script', expression: "window.answer === 'true'" } },
        ],
      },
    ],
  };
  await ui.evaluate(async (c) => {
    const s = (window as any).snoopy;
    (window as any).logs.length = 0;
    await s.saveConfig(c);
    await s.openBrowser();
    await s.runFlow('rel');
  }, config);
  let state = await waitIdle();
  let logs: LogEntry[] = await ui.evaluate(() => (window as any).logs);
  const text = () => logs.map((l) => l.message).join('\n');
  expect(state.error, text()).toBeUndefined();
  expect(text()).toContain('页面弹出确认框「继续吗？」，已点确定');
  expect(text()).toMatch(/步骤 3 · 等待 Canvas「领奖按钮」 颜色接近 #ff9900（≥50%） 完成/);

  const color: string = await ui.evaluate(() => (window as any).snoopy.sampleRegionColor('claim'));
  expect(color).toMatch(/^#(f[0-9a-f])(9[0-9a-f]|8[0-9a-f]|a[0-9a-f])(0[0-9a-f]|1[0-9a-f])$/);

  // 空闲时页面崩溃：自动恢复（重新加载视图并重新连接），之后流程照常运行
  await app.evaluate(({ BrowserWindow }) => (BrowserWindow.getAllWindows().find((w) => !w.webContents.getURL().startsWith('about:'))!.contentView.children[0] as Electron.WebContentsView).webContents.forcefullyCrashRenderer());
  for (const end = Date.now() + 15_000; !text().includes('页面已恢复') && Date.now() < end; ) {
    await new Promise((r) => setTimeout(r, 200));
    logs = await ui.evaluate(() => (window as any).logs);
  }
  expect(text()).toContain('页面崩溃，正在恢复页面');
  expect(text()).toContain('页面已恢复');

  await ui.evaluate(() => (window as any).snoopy.runFlow('rel'));
  state = await waitIdle();
  logs = await ui.evaluate(() => (window as any).logs);
  expect(state.error, text()).toBeUndefined();
  expect(state.stepStatuses).toMatchObject({ r3: 'done', r5: 'done' });
  await saveWindowShot('snoopy-electron-recovered.png');
}, 90_000);

it('H5 按所选机型切换 User-Agent 与像素比', async () => {
  const base = demoConfig(fx.host);
  const pageEval = (js: string) =>
    app.evaluate(({ BrowserWindow }, code) => (BrowserWindow.getAllWindows().find((w) => !w.webContents.getURL().startsWith('about:'))!.contentView.children[0] as Electron.WebContentsView).webContents.executeJavaScript(code), js);
  const chromeMajor: string = (await app.evaluate(() => process.versions.chrome)).split('.')[0]!;
  const device = async (viewport: { width: number; height: number }) => {
    await ui.evaluate(async (c) => {
      const s = (window as any).snoopy;
      await s.saveConfig(c);
      await s.navigate(`${c.browser.url}?r=${Math.random()}`);
    }, { ...base, browser: { ...base.browser, url: `${fx.host}/index.html`, viewport } });
    return JSON.parse(await pageEval('JSON.stringify({ ua: navigator.userAgent, dpr: devicePixelRatio, w: innerWidth })')) as { ua: string; dpr: number; w: number };
  };
  await ui.evaluate(() => (window as any).snoopy.openBrowser());

  expect(await device({ width: 390, height: 844 })).toMatchObject({ ua: expect.stringContaining('iPhone OS'), dpr: 3, w: 390 });
  expect(await device({ width: 375, height: 667 })).toMatchObject({ ua: expect.stringContaining('iPhone OS'), dpr: 2, w: 375 });
  const android = await device({ width: 360, height: 800 });
  expect(android).toMatchObject({ dpr: 3, w: 360 });
  expect(android.ua).toContain('Android');
  expect(android.ua).toContain(`Chrome/${chromeMajor}.0.0.0 Mobile`);
  expect(await device({ width: 768, height: 1024 })).toMatchObject({ ua: expect.stringContaining('iPad; CPU OS'), dpr: 2, w: 768 });
  // 自定义尺寸按默认 iPhone
  expect(await device({ width: 500, height: 900 })).toMatchObject({ ua: expect.stringContaining('iPhone OS'), dpr: 3, w: 500 });
}, 60_000);

it('清除网站数据：本地存储与 Cookie 被删除并重新加载页面', async () => {
  const pageEval = (js: string) =>
    app.evaluate(({ BrowserWindow }, code) => (BrowserWindow.getAllWindows().find((w) => !w.webContents.getURL().startsWith('about:'))!.contentView.children[0] as Electron.WebContentsView).webContents.executeJavaScript(code), js);
  const base = demoConfig(fx.host);
  await ui.evaluate(async (c) => {
    const s = (window as any).snoopy;
    await s.saveConfig(c);
    await s.openBrowser();
  }, { ...base, browser: { ...base.browser, url: `${fx.host}/index.html` } });
  await pageEval("localStorage.setItem('cdn', 'bad'); document.cookie = 'k=v; max-age=3600'; 1");
  expect(await pageEval("[localStorage.getItem('cdn'), document.cookie]")).toEqual(['bad', 'k=v']);
  await ui.evaluate(() => (window as any).snoopy.clearBrowserData());
  for (const end = Date.now() + 5000; Date.now() < end; await new Promise((r) => setTimeout(r, 100))) {
    if ((await pageEval('document.readyState').catch(() => '')) === 'complete') break;
  }
  expect(await pageEval("[localStorage.getItem('cdn'), document.cookie]")).toEqual([null, '']);
}, 60_000);

it('内置浏览器指纹（Android 机型）：页面与各类 Worker 身份一致，Client Hints 请求头与 Accept-CH，反检测自检通过', async () => {
  // 本机地址算安全来源，会发 Client Hints；主文档用 Accept-CH 要两个高熵项
  const requests: { path: string; headers: IncomingHttpHeaders }[] = [];
  const server = createServer((req, res) => {
    requests.push({ path: req.url ?? '', headers: req.headers });
    if (req.url === '/sw.js') return res.writeHead(200, { 'content-type': 'text/javascript' }).end(SW);
    if (req.url === '/after') return res.writeHead(200).end('ok');
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'accept-ch': 'Sec-CH-UA-Platform-Version, Sec-CH-UA-Model' }).end(PAGE);
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
  try {
    const base = demoConfig(fx.host);
    await ui.evaluate(
      async (c) => {
        const s = (window as any).snoopy;
        await s.saveConfig(c);
        await s.openBrowser();
      },
      { ...base, browser: { ...base.browser, kind: 'builtin', pageMode: 'h5', responsive: false, viewport: { width: 360, height: 800 }, url, antiDetect: true } },
    );
    const r = await app.evaluate(
      ({ BrowserWindow }, code) => (BrowserWindow.getAllWindows().find((w) => !w.webContents.getURL().startsWith('about:'))!.contentView.children[0] as Electron.WebContentsView).webContents.executeJavaScript(code),
      "window.measure().then(async (r) => (await fetch('/after'), r))",
    );
    const expected = { ua: expect.stringContaining('Android 10; K'), platform: 'Linux armv81', uaPlatform: 'Android', renderer: 'Mali-G78' };
    for (const scope of ['page', 'iframe', 'worker', 'shared', 'service']) expect(r[scope], scope).toEqual(expected);
    expect(r.webdriver).toBe(false);
    expect(r.stackTop).toBe('probeCaller');

    const first = requests.find((q) => q.path === '/')!.headers;
    expect(first).toMatchObject({ 'sec-ch-ua-mobile': '?1', 'sec-ch-ua-platform': '"Android"', 'sec-ch-ua': expect.stringContaining('"Google Chrome"') });
    expect(first['sec-ch-ua-model']).toBeUndefined();
    const after = requests.find((q) => q.path === '/after')!.headers;
    expect(after).toMatchObject({ 'sec-ch-ua-platform-version': '"14.0.0"', 'sec-ch-ua-model': '"SM-G991B"' });
    expect(after['sec-ch-ua-arch']).toBeUndefined();

    // 反检测自检：内置浏览器挂着标记层、对话框处理、用户脚本时，痕迹与身份检查全部通过
    await ui.evaluate(() => (window as any).snoopy.selfCheck());
    const rows: { name: string; ok: boolean | null; detail: string }[] = await app.evaluate(
      ({ BrowserWindow }, code) => (BrowserWindow.getAllWindows().find((w) => !w.webContents.getURL().startsWith('about:'))!.contentView.children[0] as Electron.WebContentsView).webContents.executeJavaScript(code),
      'window.selfCheck',
    );
    expect(rows.filter((x) => x.ok === false).map((x) => `${x.name}：${x.detail}`)).toEqual([]);
    expect(rows.filter((x) => x.ok).length).toBeGreaterThan(15);
  } finally {
    server.closeAllConnections();
    server.close();
  }
}, 60_000);

async function waitIdle(): Promise<RunnerState> {
  for (const deadline = Date.now() + 30_000; ; ) {
    const state: RunnerState = await ui.evaluate(() => (window as any).snoopy.getRunnerState());
    if (state.status === 'idle' || Date.now() > deadline) return state;
    await new Promise((r) => setTimeout(r, 200));
  }
}

/** 截取内嵌视图实际显示的画面 */
async function saveWindowShot(name: string): Promise<void> {
  const b64 = await app.evaluate(async ({ BrowserWindow }) =>
    (await (BrowserWindow.getAllWindows().find((w) => !w.webContents.getURL().startsWith('about:'))!.contentView.children[0] as Electron.WebContentsView).webContents.capturePage())
      .toPNG()
      .toString('base64'),
  );
  await writeFile(join(tmpdir(), name), Buffer.from(b64, 'base64'));
}
