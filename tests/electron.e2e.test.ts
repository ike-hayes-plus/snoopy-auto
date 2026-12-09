/**
 * Electron 内嵌浏览器端到端：经 preload API 保存配置、打开内置浏览器、运行流程。
 * 需先 pnpm build。
 */
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import electronPath from 'electron';
import { _electron, type ElectronApplication, type Page } from 'playwright-core';
import { afterAll, beforeAll, expect, it } from 'vitest';
import type { LogEntry, RunnerState } from '../shared/ipc';
import { demoConfig } from './fixtures/demo-config';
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
    const w = window as unknown as { logs: unknown[]; snoopy: { onLog(cb: (e: unknown) => void): void } };
    w.logs = [];
    w.snoopy.onLog((e) => w.logs.push(e));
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
    const v = BrowserWindow.getAllWindows()[0]!.contentView.children[0] as Electron.WebContentsView;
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
    const v = BrowserWindow.getAllWindows()[0]!.contentView.children[0]!;
    return v.getBounds();
  });
  expect(bounds.height).toBe(600);
  expect(bounds.width).toBe(Math.round(390 * (600 / 844)));
  await saveWindowShot('snoopy-electron-h5.png');
}, 60_000);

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
  const bounds = await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.contentView.children[0]!.getBounds());
  expect(bounds.width).toBe(640);
  await saveWindowShot('snoopy-electron-web.png');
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
    (await (BrowserWindow.getAllWindows()[0]!.contentView.children[0] as Electron.WebContentsView).webContents.capturePage())
      .toPNG()
      .toString('base64'),
  );
  await writeFile(join(tmpdir(), name), Buffer.from(b64, 'base64'));
}
