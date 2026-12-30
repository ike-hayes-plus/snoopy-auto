/**
 * Electron 内嵌浏览器端到端：经 preload API 保存配置、打开内置浏览器、运行流程。
 * 需先 pnpm build。
 */
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { createServer, type IncomingHttpHeaders } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import electronPath from 'electron';
import { _electron, type ElectronApplication, type Page } from 'playwright-core';
import { afterAll, beforeAll, expect, it } from 'vitest';
import type { LogEntry, RunnerState } from '../shared/ipc';
import { DomComponentSchema, FlowSchema } from '../shared/types';
import { startCrossFrame } from './fixtures/cross-frame';
import { demoConfig } from './fixtures/demo-config';
import { PAGE, SW } from './fixtures/fingerprint-page';
import { startFixtures, type FixtureServers } from './fixtures/server';
import { appEnv } from './helpers/app-env';
import { layerPage } from './helpers/layer';

let fx: FixtureServers;
let app: ElectronApplication;
let ui: Page;

beforeAll(async () => {
  fx = await startFixtures();
  app = await _electron.launch({
    executablePath: electronPath as unknown as string,
    args: [join(import.meta.dirname, '..'), `--user-data-dir=${await mkdtemp(join(tmpdir(), 'test-electron-'))}`],
    env: appEnv({ DATA_DIR: await mkdtemp(join(tmpdir(), 'test-data-')) }),
  });
  ui = await app.firstWindow();
  await ui.waitForFunction(() => 'api' in window);
  await ui.evaluate(() => {
    const w = window as unknown as { logs: unknown[]; api: { onLogs(cb: (e: unknown[]) => void): void } };
    w.logs = [];
    w.api.onLogs((e) => w.logs.push(...e));
  });
}, 60_000);

afterAll(async () => {
  await app?.close();
  await fx?.close();
});

it('内置浏览器（H5 模拟 + 缩放显示）跑通 iframe canvas 流程', async () => {
  const config = demoConfig(fx.host);
  config.browser.url = '{{host}}/index.html';
  config.browser.fitHeight = false;
  await ui.evaluate(async (c) => {
    const s = (window as any).api;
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
  await writeFile(join(tmpdir(), 'test-electron-e2e.log'), text);
  expect(state.error, text).toBeUndefined();
  expect(state.stepStatuses).toMatchObject({ s7: 'done', s8: 'done' });
  expect(text).toContain('已关闭弹窗「广告」');

  const browser = await ui.evaluate(() => (window as any).api.getBrowserState());
  expect(browser).toMatchObject({ open: true, kind: 'builtin' });
  expect(browser.url).toContain('/index.html');

  // 视图尺寸 = 390×844 × (600/844)，居中放入中央区域。启动时窗口会按屏幕调整一次大小，界面随后上报真实区域，可能盖掉前面设的：再设一次
  await ui.evaluate(() => (window as any).api.setViewArea({ x: 400, y: 80, width: 640, height: 600 }));
  const size = () =>
    app.evaluate(({ BrowserWindow }) => {
      const { width, height } = BrowserWindow.getAllWindows().find((w) => !w.webContents.getURL().startsWith('about:'))!.contentView.children[0]!.getBounds();
      return { width, height };
    });
  await expect.poll(size).toEqual({ width: Math.round(390 * (600 / 844)), height: 600 });
  await saveWindowShot('electron-h5.png');
}, 60_000);

it.each(['h5', 'web'] as const)('内置浏览器开反检测（拟人输入 + 缩放显示，%s 模式）跑通主流程', async (pageMode) => {
  const base = demoConfig(fx.host);
  const config = { ...base, browser: { ...base.browser, url: '{{host}}/index.html', pageMode, fitHeight: false, antiDetect: true } };
  await ui.evaluate(async (c) => {
    const s = (window as any).api;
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
    const s = (window as any).api;
    (window as any).logs.length = 0;
    await s.saveConfig(c);
    await s.openBrowser();
    await s.runFlow('main');
  }, config);
  const state = await waitIdle();
  const logs: LogEntry[] = await ui.evaluate(() => (window as any).logs);
  expect(state.error, logs.map((l) => l.message).join('\n')).toBeUndefined();
  expect(state.stepStatuses).toMatchObject({ s7: 'done', s8: 'done' });
  // 配置是直接存的，界面还按原来的机型留位置，运行中上报的区域会盖掉前面设的：再设一次
  await ui.evaluate(() => (window as any).api.setViewArea({ x: 400, y: 80, width: 640, height: 600 }));
  await expect.poll(() => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((w) => !w.webContents.getURL().startsWith('about:'))!.contentView.children[0]!.getBounds().width)).toBe(640);
  await saveWindowShot('electron-web.png');
}, 60_000);

it('内置浏览器：下拉选择、直接与经按钮上传文件', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'test-upload-'));
  await writeFile(join(dir, 'a.txt'), 'A');
  const config = demoConfig(fx.host);
  config.domComponents.push(...['city', 'plain', 'pick'].map((id) => DomComponentSchema.parse({ id, name: id, selector: `#${id}` })));
  config.flows = [
    FlowSchema.parse({
      id: 'form',
      steps: [
        { id: 'f1', type: 'navigate', url: `${fx.host}/form.html` },
        { id: 'f2', type: 'select', componentId: 'city', option: '上海' },
        { id: 'f3', type: 'upload', componentId: 'plain', files: join(dir, 'a.txt') },
        { id: 'f4', type: 'upload', componentId: 'pick', files: join(dir, 'a.txt') },
      ],
    }),
  ];
  await ui.evaluate(async (c) => {
    const s = (window as any).api;
    await s.closeBrowser();
    await s.saveConfig(c);
    await s.openBrowser();
    await s.runFlow('form');
  }, config);
  expect(await waitIdle()).toMatchObject({ stepStatuses: { f2: 'done', f3: 'done', f4: 'done' } });
  const got = () =>
    app.evaluate(({ BrowserWindow }) => (BrowserWindow.getAllWindows().find((w) => !w.webContents.getURL().startsWith('about:'))!.contentView.children[0] as Electron.WebContentsView).webContents.executeJavaScript('window.got'));
  await expect.poll(got).toEqual({ city: 'sh', plain: ['a.txt:A'], hidden: ['a.txt:A'] });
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
    const s = (window as any).api;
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
  expect(text()).not.toContain('步骤 3「等待'); // 等待通过只写进日志文件，不在面板显示

  const color: string = await ui.evaluate(() => (window as any).api.sampleRegionColor('claim'));
  expect(color).toMatch(/^#(f[0-9a-f])(9[0-9a-f]|8[0-9a-f]|a[0-9a-f])(0[0-9a-f]|1[0-9a-f])$/);

  // 空闲时页面崩溃：自动恢复（重新加载视图并重新连接），之后流程照常运行
  await app.evaluate(({ BrowserWindow }) => (BrowserWindow.getAllWindows().find((w) => !w.webContents.getURL().startsWith('about:'))!.contentView.children[0] as Electron.WebContentsView).webContents.forcefullyCrashRenderer());
  for (const end = Date.now() + 15_000; !text().includes('页面已恢复') && Date.now() < end; ) {
    await new Promise((r) => setTimeout(r, 200));
    logs = await ui.evaluate(() => (window as any).logs);
  }
  expect(text()).toContain('页面崩溃，正在恢复页面');
  expect(text()).toContain('页面已恢复');

  await ui.evaluate(() => (window as any).api.runFlow('rel'));
  state = await waitIdle();
  logs = await ui.evaluate(() => (window as any).logs);
  expect(state.error, text()).toBeUndefined();
  expect(state.stepStatuses).toMatchObject({ r3: 'done', r5: 'done' });
  await saveWindowShot('electron-recovered.png');
}, 90_000);

it('H5 按所选机型切换 User-Agent 与像素比', async () => {
  const base = demoConfig(fx.host);
  const pageEval = (js: string) =>
    app.evaluate(({ BrowserWindow }, code) => (BrowserWindow.getAllWindows().find((w) => !w.webContents.getURL().startsWith('about:'))!.contentView.children[0] as Electron.WebContentsView).webContents.executeJavaScript(code), js);
  const chromeMajor: string = (await app.evaluate(() => process.versions.chrome)).split('.')[0]!;
  const device = async (viewport: { width: number; height: number }) => {
    await ui.evaluate(async (c) => {
      const s = (window as any).api;
      await s.saveConfig(c);
      await s.navigate(`${c.browser.url}?r=${Math.random()}`);
    }, { ...base, browser: { ...base.browser, url: `${fx.host}/index.html`, viewport } });
    return JSON.parse(await pageEval('JSON.stringify({ ua: navigator.userAgent, dpr: devicePixelRatio, w: innerWidth })')) as { ua: string; dpr: number; w: number };
  };
  await ui.evaluate(() => (window as any).api.openBrowser());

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

it('又开了一个本应用（端口文件被它改写）后，内置浏览器照样能打开', async () => {
  const dir = await app.evaluate(({ app: a }) => a.getPath('userData'));
  const file = join(dir, 'DevToolsActivePort');
  const before = await readFile(file, 'utf8');
  await writeFile(file, '1\n/devtools/browser/x');
  try {
    const base = demoConfig(fx.host);
    await ui.evaluate(async (c) => {
      await (window as any).api.saveConfig(c);
      await (window as any).api.openBrowser();
    }, { ...base, browser: { ...base.browser, url: `${fx.host}/index.html` } });
    expect((await ui.evaluate(() => (window as any).api.getBrowserState())).open).toBe(true);
  } finally {
    await writeFile(file, before);
  }
}, 60_000);

it('内置浏览器：跨域 iframe 里的 UA 与触摸点数和外层页面一致', async () => {
  const base = demoConfig(fx.host);
  await ui.evaluate(async (c) => {
    const s = (window as any).api;
    await s.saveConfig(c);
    await s.openBrowser();
  }, { ...base, browser: { ...base.browser, url: `${fx.host}/index.html` } });
  const src = `${fx.host.includes('127.0.0.1') ? fx.host.replace('127.0.0.1', 'localhost') : fx.host.replace('localhost', '127.0.0.1')}/text.html?cross`;
  const [outer, inner] = await app.evaluate(async ({ BrowserWindow }, url) => {
    const wc = (BrowserWindow.getAllWindows().find((w) => !w.webContents.getURL().startsWith('about:'))!.contentView.children[0] as Electron.WebContentsView).webContents;
    const read = '({ ua: navigator.userAgent, platform: navigator.platform, touch: navigator.maxTouchPoints })';
    await wc.executeJavaScript(`new Promise((r) => document.body.append(Object.assign(document.createElement('iframe'), { src: ${JSON.stringify(url)}, onload: () => r(1) })))`);
    const frame = wc.mainFrame.framesInSubtree.find((f) => f.url === url)!;
    return [await wc.executeJavaScript(read), await frame.executeJavaScript(read)];
  }, src);
  expect(outer.ua).toContain('Mobile');
  expect(outer.touch).toBeGreaterThan(0);
  expect(inner).toEqual(outer);
}, 60_000);

it('内置浏览器：跨域 iframe 里的尺寸正确，流程点击落在目标上', async () => {
  const base = demoConfig(fx.host);
  const src = `${fx.host.includes('127.0.0.1') ? fx.host.replace('127.0.0.1', 'localhost') : fx.host.replace('localhost', '127.0.0.1')}/text.html?cross`;
  await ui.evaluate(async (c) => {
    const s = (window as any).api;
    await s.saveConfig(c);
    await s.openBrowser();
  }, {
    ...base,
    observeMode: false,
    browser: { ...base.browser, url: `${fx.host}/index.html` },
    popup: { ...base.popup, rules: [] },
    domComponents: [{ id: 'in', name: '内层按钮', selector: '#in', framePath: ['#cross'] }],
    flows: [{ id: 'tap', name: '点内层', steps: [{ id: 't', type: 'click', target: { kind: 'dom', componentId: 'in' }, timeoutMs: 5000 }] }],
  });
  const inner = (js: string) =>
    app.evaluate(async ({ BrowserWindow }, [url, code]) => {
      const wc = (BrowserWindow.getAllWindows().find((w) => !w.webContents.getURL().startsWith('about:'))!.contentView.children[0] as Electron.WebContentsView).webContents;
      if (!wc.mainFrame.framesInSubtree.some((f) => f.url === url)) {
        await wc.executeJavaScript(`document.body.innerHTML = ''; new Promise((r) => document.body.append(Object.assign(document.createElement('iframe'), { id: 'cross', src: ${JSON.stringify(url)}, style: 'position:absolute;left:30px;top:150px;width:300px;height:600px;border:0', onload: () => r(1) })))`);
      }
      return wc.mainFrame.framesInSubtree.find((f) => f.url === url)!.executeJavaScript(code!);
    }, [src, js]);
  await inner(`document.body.innerHTML = '<button id="in" style="position:absolute;left:100px;top:450px;width:20px;height:20px">b</button>'; addEventListener('click', (e) => (window.at = [e.clientX, e.clientY, e.target.id])); 1`);
  expect(await inner('[innerWidth, innerHeight]')).toEqual([300, 600]);
  await ui.evaluate(() => (window as any).api.runFlow('tap'));
  await expect.poll(() => inner('window.at && window.at[2]')).toBe('in');
  const [x, y] = (await inner('window.at')) as [number, number];
  expect(Math.max(Math.abs(x - 110), Math.abs(y - 460))).toBeLessThanOrEqual(6);
}, 60_000);

it('页面高度跟着窗口走：按 100% 显示、机型不变；流程运行中不变，跑完再跟上', async () => {
  const base = demoConfig(fx.host);
  const wait = FlowSchema.parse({ id: 'wait', name: '等', steps: [{ id: 'w', type: 'wait', timeoutMs: 8000, condition: { kind: 'script', expression: '(window.since ??= Date.now()) + 4000 < Date.now()' } }] });
  await ui.evaluate(async (c) => {
    const s = (window as any).api;
    await s.saveConfig(c);
    await s.openBrowser();
  }, { ...base, flows: [wait], browser: { ...base.browser, antiDetect: true, viewport: { width: 360, height: 800 }, url: `${fx.host}/index.html` } });
  const area = (height: number) => ui.evaluate((h) => (window as any).api.setViewArea({ x: 400, y: 52, width: 640, height: h }), height);
  const now = () =>
    app.evaluate(async ({ BrowserWindow }) => {
      const view = BrowserWindow.getAllWindows().find((w) => !w.webContents.getURL().startsWith('about:'))!.contentView.children[0] as Electron.WebContentsView;
      const { width, height } = view.getBounds();
      return { bounds: [width, height], page: await view.webContents.executeJavaScript('[innerWidth, innerHeight]'), screen: await view.webContents.executeJavaScript('[screen.width, screen.height]'), android: /Android/.test(await view.webContents.executeJavaScript('navigator.userAgent')) };
    });
  const at = (height: number, shown = height) => ({ bounds: [Math.round((360 * shown) / height), shown], page: [360, height], screen: [360, 800], android: true });
  await area(700);
  await expect.poll(now).toEqual(at(700));
  await area(900);
  await expect.poll(now).toEqual(at(800));
  await area(700);
  await expect.poll(now).toEqual(at(700));
  await ui.evaluate(() => (window as any).api.runFlow('wait'));
  await area(760);
  await new Promise((r) => setTimeout(r, 300));
  expect(await now()).toEqual(at(700));
  await area(560); // 放不下才缩小，页面自己的大小不变
  await expect.poll(now).toEqual(at(700, 560));
  await area(760);
  expect((await waitIdle()).error).toBeUndefined();
  await expect.poll(now).toEqual(at(760));
}, 60_000);

it('内置浏览器缩小显示时，画面和预留的位置一样大，不会在右边、底部多出一条', async () => {
  const base = demoConfig(fx.host);
  await ui.evaluate(async (c) => {
    const s = (window as any).api;
    await s.saveConfig(c);
    await s.openBrowser();
  }, { ...base, browser: { ...base.browser, responsive: false, fitHeight: false, viewport: { width: 390, height: 1400 }, url: `${fx.host}/index.html` } });
  const sizes = () =>
    app.evaluate(async ({ BrowserWindow }) => {
      const view = BrowserWindow.getAllWindows().find((w) => !w.webContents.getURL().startsWith('about:'))!.contentView.children[0] as Electron.WebContentsView;
      const shot = (await view.webContents.capturePage()).getSize();
      const { width, height } = view.getBounds();
      return { shot: [shot.width, shot.height], bounds: [width, height], page: await view.webContents.executeJavaScript('[innerWidth, innerHeight]') };
    });
  await expect.poll(async () => (await sizes()).bounds[1]).toBeLessThan(1400);
  const s = await sizes();
  expect(s.page).toEqual([390, 1400]);
  // 高分屏上截图按屏幕倍数放大
  const scale = s.shot[0]! / s.bounds[0]!;
  expect([1, await app.evaluate(({ screen }) => screen.getPrimaryDisplay().scaleFactor)]).toContain(scale);
  expect(s.shot).toEqual(s.bounds.map((x) => x * scale));
}, 60_000);

it('「返回上一页」：第一页不能返回；站内跳转与弹窗转到当前页后都能返回', async () => {
  const base = demoConfig(fx.host);
  await ui.evaluate(async (c) => {
    const s = (window as any).api;
    await s.saveConfig(c);
    await s.openBrowser();
  }, { ...base, browser: { ...base.browser, url: `${fx.host}/index.html` } });
  const page = (js: string) =>
    app.evaluate(({ BrowserWindow }, code) => (BrowserWindow.getAllWindows().find((w) => !w.webContents.getURL().startsWith('about:'))!.contentView.children[0] as Electron.WebContentsView).webContents.executeJavaScript(code, true), js);
  const path = () => page('location.pathname + location.hash').catch(() => '');
  const back = ui.getByRole('button', { name: '返回上一页' });
  await expect.poll(path).toBe('/index.html');
  expect(await back.isDisabled()).toBe(true);
  await page("location.hash = 'a'; 1");
  await expect.poll(() => back.isEnabled()).toBe(true);
  await page("void window.open('/text.html')");
  await expect.poll(path).toBe('/text.html');
  await back.click();
  await expect.poll(path).toBe('/index.html#a');
  await back.click();
  await expect.poll(path).toBe('/index.html');
  await expect.poll(() => back.isDisabled()).toBe(true);
  await ui.screenshot({ path: join(tmpdir(), 'back-button.png') });
}, 60_000);

it('清除网站数据：本地存储与 Cookie 被删除并重新加载页面', async () => {
  const pageEval = (js: string) =>
    app.evaluate(({ BrowserWindow }, code) => (BrowserWindow.getAllWindows().find((w) => !w.webContents.getURL().startsWith('about:'))!.contentView.children[0] as Electron.WebContentsView).webContents.executeJavaScript(code), js);
  const base = demoConfig(fx.host);
  await ui.evaluate(async (c) => {
    const s = (window as any).api;
    await s.saveConfig(c);
    await s.openBrowser();
  }, { ...base, browser: { ...base.browser, url: `${fx.host}/index.html` } });
  await pageEval("localStorage.setItem('cdn', 'bad'); document.cookie = 'k=v; max-age=3600'; 1");
  expect(await pageEval("[localStorage.getItem('cdn'), document.cookie]")).toEqual(['bad', 'k=v']);
  await ui.evaluate(() => (window as any).api.clearBrowserData());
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
        const s = (window as any).api;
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
    await ui.evaluate(() => (window as any).api.selfCheck());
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

it.each([
  ['iPhone', 'h5', { width: 390, height: 844 }],
  ['Android', 'h5', { width: 360, height: 800 }],
  ['Web 模式', 'web', { width: 1000, height: 700 }], // 不能比屏幕大（GitHub 的机器是 1024×768），不然自检会指出来
] as const)('内置浏览器开反检测（%s）：自检全部通过，跨站框架里也一样', async (_label, pageMode, viewport) => {
  const cross = await startCrossFrame();
  const inPage = (code: string) =>
    app.evaluate(({ BrowserWindow }, js) => (BrowserWindow.getAllWindows().find((w) => !w.webContents.getURL().startsWith('about:'))!.contentView.children[0] as Electron.WebContentsView).webContents.executeJavaScript(js), code);
  try {
    const base = demoConfig(fx.host);
    await ui.evaluate(
      async (c) => {
        const s = (window as any).api;
        await s.closeBrowser();
        await s.saveConfig(c);
        await s.openBrowser();
      },
      { ...base, browser: { ...base.browser, kind: 'builtin', pageMode, responsive: false, viewport, url: cross.url, antiDetect: true } },
    );
    const { page, frame } = await inPage('window.both');
    expect(frame).toEqual(page);
    expect(frame).toMatchObject({ webdriver: false, leaks: [] });
    await ui.evaluate(() => (window as any).api.selfCheck());
    const rows: { name: string; ok: boolean | null; detail: string }[] = await inPage('window.selfCheck');
    expect(rows.filter((x) => x.ok === false).map((x) => `${x.name}：${x.detail}`)).toEqual([]);
    expect(rows.filter((x) => x.ok).length).toBeGreaterThan(15);
  } finally {
    cross.close();
  }
}, 60_000);

it('英文界面：新数据目录下主界面、「更多」菜单、管理对话框里没有中文', async () => {
  await app.close();
  const en = await _electron.launch({
    executablePath: electronPath as unknown as string,
    args: [join(import.meta.dirname, '..'), `--user-data-dir=${await mkdtemp(join(tmpdir(), 'test-electron-'))}`],
    env: appEnv({ DATA_DIR: await mkdtemp(join(tmpdir(), 'test-data-')), LANG: 'en' }),
  });
  try {
    const w = await en.firstWindow();
    const layer = await layerPage(en);
    const chinese = async (page = w) => [...new Set((await page.locator('body').innerText()).match(/[\u4e00-\u9fff]+/g) ?? [])];
    await w.getByRole('button', { name: 'More' }).waitFor();
    expect(await chinese()).toEqual([]);
    await w.getByRole('button', { name: 'More' }).click();
    // 切换语言的菜单项故意两种语言都写
    await layer.getByRole('menu').waitFor();
    expect((await chinese(layer)).filter((s) => s !== '语言')).toEqual([]);
    await layer.keyboard.press('Escape');
    await w.getByRole('button', { name: 'Manage' }).click();
    await layer.getByText('All packs', { exact: true }).waitFor();
    expect(await chinese(layer)).toEqual([]);
  } finally {
    await en.close();
  }
}, 60_000);

async function waitIdle(): Promise<RunnerState> {
  for (const deadline = Date.now() + 30_000; ; ) {
    const state: RunnerState = await ui.evaluate(() => (window as any).api.getRunnerState());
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
