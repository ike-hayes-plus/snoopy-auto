/**
 * 注入脚本与标记管理端到端（本机 Chrome 无头）：
 * 取色器、canvas 点选、iframe 内画框、拖动/八向缩放、门禁状态、运行时锁定。
 */
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { ComponentStatuses, OverlayEvent } from '../shared/overlay';
import type { AppConfig } from '../shared/types';
import { OverlayController } from '../electron/browser/overlay';
import { PageBridge } from '../electron/browser/page-bridge';
import { launchChrome, type BrowserSession } from '../electron/browser/sessions';
import { FlowRunner } from '../electron/runner/flow-runner';
import { demoConfig } from './fixtures/demo-config';
import { startFixtures, type FixtureServers } from './fixtures/server';

let fx: FixtureServers;
beforeAll(async () => {
  fx = await startFixtures();
});
afterAll(() => fx.close());

let session: BrowserSession;
let overlay: OverlayController;
let config: AppConfig;
let events: OverlayEvent[];
let status: ComponentStatuses;

beforeEach(async () => {
  config = demoConfig(fx.host);
  config.browser.pageMode = 'web';
  session = await launchChrome(config.browser, { headless: true });
  events = [];
  status = {};
  overlay = await OverlayController.attach(session, await PageBridge.attach(session.page), () => config, {
    event: (e) => events.push(e),
    status: (s) => (status = s),
  });
  await session.page.goto(`${fx.host}/index.html`);
  await session.page.frameLocator('#game-frame').locator('#game').waitFor();
  await warmIframeInput();
});

/**
 * 跨域 iframe 在独立进程里，刚加载完时 Chrome 的命中测试数据可能还没就绪，
 * 第一次鼠标事件会被路由给父页面。先移入鼠标直到 iframe 收到事件（真实用户总会先悬停）。
 */
async function warmIframeInput() {
  const game = session.page.frames().find((f) => f.url().includes('/game.html'))!;
  await game.evaluate(() => addEventListener('pointermove', () => ((window as { moved?: boolean }).moved = true), true));
  const b = await canvasBox();
  for (let i = 0; i < 40; i++) {
    await session.page.mouse.move(b.x + 20 + (i % 2), b.y + 20);
    if (await game.evaluate(() => (window as { moved?: boolean }).moved === true)) break;
    await new Promise((r) => setTimeout(r, 50));
  }
  await session.page.mouse.move(0, 0);
}

afterEach(async () => {
  overlay.dispose();
  await session.close();
});

const page = () => session.page;
/** canvas 在页面中的位置（iframe 位于 20,136，边框 2 + 内边距 3） */
const canvasBox = async () => {
  const f = (await page().locator('#game-frame').boundingBox())!;
  return { x: f.x + 5, y: f.y + 5 };
};
const nextEvent = async (type: OverlayEvent['type']) => {
  for (let i = 0; i < 50; i++) {
    const e = events.find((x) => x.type === type);
    if (e) return e;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error(`未收到事件 ${type}，已收到 ${JSON.stringify(events)}`);
};

describe('门禁状态', () => {
  it('绑定页面内且元素就绪为 ready；不在绑定页面为 otherPage', async () => {
    await overlay.sync();
    expect(status).toMatchObject({ claim: 'ready', user: 'ready', submit: 'ready', ad: 'notFound' });
    config = { ...config, canvasRegions: config.canvasRegions.map((r) => ({ ...r, binding: { ...r.binding, pattern: '/other' } })) };
    await overlay.sync();
    expect(status.claim).toBe('otherPage');
    await page().screenshot({ path: join(tmpdir(), 'snoopy-overlay-markers.png') });
  });
});

describe('采集', () => {
  it('取色器：悬停高亮、点击捕获选择器，且不触发页面行为', async () => {
    await overlay.setMode('pickDom');
    const b = (await page().locator('#submit').boundingBox())!;
    await page().mouse.move(b.x + 5, b.y + 5);
    await page().mouse.click(b.x + 5, b.y + 5);
    const e = await nextEvent('domPicked');
    expect(e).toMatchObject({ selector: '#submit', framePath: [], text: '登录' });
    expect(e.pageUrl).toContain('/index.html');
    expect(await page().evaluate('window.loggedIn')).toBeNull();
    expect(overlay.pickMode).toBe('idle');
  });

  it('点选 iframe 里的宿主 canvas，自动得到 iframe 路径', async () => {
    await overlay.setMode('pickCanvas');
    const b = await canvasBox();
    await page().mouse.click(b.x + 10, b.y + 10);
    const e = await nextEvent('canvasPicked');
    expect(e).toMatchObject({ selector: '#game', framePath: ['#game-frame'], size: { width: 300, height: 400 } });
  });

  it('在 iframe 里的 canvas 上画框，得到比例坐标且页面收不到点击', async () => {
    await overlay.setMode('drawRegion');
    const b = await canvasBox();
    await page().mouse.move(b.x + 30, b.y + 40);
    await page().mouse.down();
    await page().mouse.move(b.x + 90, b.y + 80, { steps: 3 });
    await page().mouse.move(b.x + 150, b.y + 120, { steps: 3 });
    await page().screenshot({ path: join(tmpdir(), 'snoopy-overlay-drawing.png') });
    await page().mouse.up();
    const e = await nextEvent('regionDrawn');
    if (e.type !== 'regionDrawn') throw new Error();
    expect(e.framePath).toEqual(['#game-frame']);
    expect(e.selector).toBe('#game');
    expect(e.rect.x).toBeCloseTo(0.1, 2);
    expect(e.rect.y).toBeCloseTo(0.1, 2);
    expect(e.rect.w).toBeCloseTo(0.4, 2);
    expect(e.rect.h).toBeCloseTo(0.2, 2);
    const hits = await page().frames().find((f) => f.url().includes('game.html'))!.evaluate('window.hits');
    expect(hits).toEqual([]);
  });

  it('Esc 取消采集', async () => {
    await overlay.setMode('pickDom');
    await page().keyboard.press('Escape');
    await nextEvent('pickCancelled');
    expect(overlay.pickMode).toBe('idle');
  });
});

describe('编辑区域', () => {
  it('拖动整体平移，拖动角手柄缩放', async () => {
    await overlay.setEditingRegion('claim');
    const b = await canvasBox();
    // 区域像素：x75 y300 w150 h40；从区域内部拖动 (+30, +40)
    await page().mouse.move(b.x + 100, b.y + 310);
    await page().mouse.down();
    await page().mouse.move(b.x + 130, b.y + 350, { steps: 4 });
    await page().mouse.up();
    const moved = await nextEvent('regionEdited');
    if (moved.type !== 'regionEdited') throw new Error();
    expect(moved).toMatchObject({ id: 'claim', framePath: ['#game-frame'] });
    expect(moved.rect.x).toBeCloseTo(0.35, 2);
    expect(moved.rect.y).toBeCloseTo(0.85, 2);
    expect(moved.rect.w).toBeCloseTo(0.5, 2);

    // 模拟界面保存配置
    config.canvasRegions[0]!.rect = moved.rect;
    await overlay.sync();
    events.length = 0;
    // 右下角手柄在 (255, 380)，拖 (+20, +10)
    await page().mouse.move(b.x + 255, b.y + 380);
    await page().mouse.down();
    await page().mouse.move(b.x + 275, b.y + 390, { steps: 4 });
    await page().mouse.up();
    const resized = await nextEvent('regionEdited');
    if (resized.type !== 'regionEdited') throw new Error();
    expect(resized.rect.x).toBeCloseTo(0.35, 2);
    expect(resized.rect.w * 300).toBeCloseTo(170, 0);
    expect(resized.rect.h * 400).toBeCloseTo(50, 0);
    await page().screenshot({ path: join(tmpdir(), 'snoopy-overlay-editing.png') });
  });

  it('流程运行时锁定编辑，标记框不挡住真实点击', async () => {
    await overlay.setEditingRegion('claim');
    const runner = new FlowRunner({
      getSession: () => session,
      getConfig: () => config,
      screenshotDir: await mkdtemp(join(tmpdir(), 'snoopy-shot-')),
      onLog: () => undefined,
      onState: (s) => void overlay.setLocked(s.status !== 'idle'),
    });
    await runner.start('main');
    expect(await page().evaluate('window.claims')).toBe(1);
  });
});
