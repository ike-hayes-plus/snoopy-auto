/**
 * 注入脚本与标记管理端到端（本机 Chrome 无头）：
 * 取色器、canvas 点选、iframe 内画框、拖动/八向缩放、门禁状态、运行时锁定。
 */
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { ComponentStatuses, OverlayEvent } from '../shared/overlay';
import { createDefaultConfig, type AppConfig } from '../shared/types';
import { applyRecorded, startRecording } from '../src/lib/recording';
import { OverlayController } from '../core/browser/overlay';
import { PageBridge } from '../core/browser/page-bridge';
import { launchChrome, type BrowserSession } from '../core/browser/sessions';
import { FlowRunner } from '../core/runner/flow-runner';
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
    await page().screenshot({ path: join(tmpdir(), 'page-overlay-markers.png') });
  });
});

it('短暂高亮：画在组件和 iframe 里的画布区域上，到时间自己消失，不挡点击；页面上没有的不显示', async () => {
  config = { ...config, showMarkers: false };
  await overlay.sync();
  const hosts = () => Promise.all(page().frames().map((f) => f.locator('page-overlay').count()));
  expect(await hosts()).toEqual([0, 0]);
  await overlay.highlight([{ name: '没有这个', text: '1', color: '#22c55e' }, { name: '广告弹窗', text: '1', color: '#22c55e' }], 1500);
  expect(await hosts()).toEqual([0, 0]);

  const b = (await page().locator('#submit').boundingBox())!;
  const clip = { x: b.x - 10, y: b.y - 40, width: b.width + 20, height: b.height + 50 };
  const before = await page().screenshot({ clip });
  await overlay.highlight([{ name: '登录按钮', text: '意向 160', color: '#f59e0b' }, { name: '领奖按钮', text: '实盘 20', color: '#22c55e' }], 4000); // 慢机器上截两张图要一两秒
  expect(await hosts()).toEqual([1, 1]);
  await page().screenshot({ path: join(tmpdir(), 'page-overlay-flash.png') });
  expect((await page().screenshot({ clip })).equals(before)).toBe(false);
  await expect.poll(hosts, { timeout: 10_000 }).toEqual([0, 0]);

  // 点在高亮上：页面照常收到点击，高亮立即消失
  const both = [{ name: '登录按钮', text: '', color: '#f59e0b' }, { name: '领奖按钮', text: '', color: '#22c55e' }];
  const game = page().frames().find((f) => f.url().includes('/game.html'))!;
  await game.evaluate(() => document.querySelector('canvas')!.addEventListener('pointerdown', () => ((window as { hit?: boolean }).hit = true)));
  const c = await canvasBox();
  const r = config.canvasRegions[0]!.rect;
  const clickRegion = () => page().mouse.click(c.x + (r.x + r.w / 2) * 300, c.y + (r.y + r.h / 2) * 400);
  await overlay.highlight(both, 10_000);
  await page().mouse.click(b.x + b.width / 2, b.y + b.height / 2);
  expect(await page().evaluate('window.loggedIn')).not.toBeNull();
  await clickRegion();
  expect(await game.evaluate(() => (window as { hit?: boolean }).hit)).toBe(true);
  expect(await hosts()).toEqual([0, 0]);

  // 流程运行中是程序在点，高亮不提前消失
  await overlay.setLocked(true);
  await overlay.highlight(both, 10_000);
  await clickRegion();
  expect(await hosts()).toEqual([1, 1]);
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
    await page().screenshot({ path: join(tmpdir(), 'page-overlay-drawing.png') });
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

describe('录制', () => {
  const recorded = () => events.filter((e) => e.type === 'recorded').map(({ type: _t, pageUrl: _u, ...rest }) => rest);

  it('页面照常响应；记下点击、输入（失焦或回车时）、回车、iframe 里 canvas 的点击点；跳转后接着录', async () => {
    await overlay.setMode('record');
    await page().locator('#user').click();
    await page().keyboard.type('alice');
    await page().locator('#pass').click();
    await page().keyboard.type('pw');
    await page().keyboard.press('Enter');
    await page().locator('#submit').click();
    // 页面照常响应：登录拿到输入的值，随后弹出广告
    expect(await page().evaluate('window.loggedIn')).toEqual({ u: 'alice', p: 'pw' });
    await page().locator('#ad-close').click();
    const b = await canvasBox();
    await page().mouse.click(b.x + 100, b.y + 75);
    await expect.poll(() => recorded().length).toBe(8);
    // 输入在失焦时提交，先于下一次点击
    expect(recorded()).toEqual([
      { action: 'click', selector: '#user', label: 'user', framePath: [] },
      { action: 'input', selector: '#user', label: 'user', value: 'alice', secret: false, framePath: [] },
      { action: 'click', selector: '#pass', label: 'pass', framePath: [] },
      { action: 'input', selector: '#pass', label: 'pass', value: 'pw', secret: true, framePath: [] },
      { action: 'key', key: 'Enter', framePath: [] },
      { action: 'click', selector: '#submit', label: '登录', framePath: [] },
      { action: 'click', selector: '#ad-close', label: '关闭', framePath: [] },
      expect.objectContaining({ action: 'canvasClick', selector: '#game', framePath: ['#game-frame'], size: { width: 300, height: 400 } }),
    ]);
    expect(overlay.pickMode).toBe('record');

    // 刷新页面后，新文档也在录制（点输入框：点“登录”会弹出盖住整页的广告，机器慢时挡住后面的点击）
    events = [];
    await page().reload();
    await page().locator('#user').waitFor();
    await expect
      .poll(async () => {
        await page().locator('#user').click();
        return recorded().length;
      })
      .toBeGreaterThan(0);
    expect(recorded()[0]).toMatchObject({ action: 'click', selector: '#user' });

    // 停止后不再记
    await overlay.setMode('idle');
    events = [];
    await page().locator('#user').click();
    await new Promise((r) => setTimeout(r, 300));
    expect(recorded()).toEqual([]);
  }, 30_000);

  it('下拉框记选项、不记点开的点击；上传记文件名和是谁打开的窗口', async () => {
    await page().goto(`${fx.host}/form.html`);
    await expect.poll(() => page().locator('#city option').count()).toBe(5);
    await overlay.setMode('record');
    const dir = await mkdtemp(join(tmpdir(), 'test-upload-'));
    const choose = async (selector: string, name: string) => {
      const [c] = await Promise.all([page().waitForEvent('filechooser'), page().locator(selector).click()]);
      await writeFile(join(dir, name), 'x');
      await c.setFiles(join(dir, name));
    };
    await page().locator('#city').focus();
    await page().keyboard.press('T');
    await page().locator('#next').click();
    await choose('#plain', 'a.txt');
    await choose('#pick', 'b.txt');
    await choose('#lab', 'c.txt');
    await expect.poll(() => recorded().filter((r) => r.action === 'upload').length).toBe(3);
    expect(recorded().map(({ framePath: _f, label: _l, ...r }: any) => r)).toEqual([
      { action: 'select', selector: '#city', option: 'Tokyo' },
      { action: 'click', selector: '#next' },
      { action: 'upload', selector: '#plain', files: ['a.txt'] },
      { action: 'click', selector: '#pick' },
      { action: 'upload', selector: '#hidden', files: ['b.txt'], opener: '#pick' },
      { action: 'click', selector: '#lab' },
      { action: 'upload', selector: '#byLabel', files: ['c.txt'], opener: '#lab' },
    ]);
  }, 30_000);

  it('录下的操作生成流程，回放能完成同样的操作', async () => {
    const recordedConfig = createDefaultConfig();
    recordedConfig.browser.pageMode = 'web';
    startRecording(recordedConfig, page().url());
    await overlay.setMode('record');
    await page().locator('#user').click();
    await page().keyboard.type('alice');
    await page().locator('#pass').click();
    await page().keyboard.type('pw');
    await page().locator('#submit').click();
    await page().locator('#ad-close').click();
    await expect.poll(() => events.filter((e) => e.type === 'recorded').length).toBe(6);
    await overlay.setMode('idle');
    for (const e of events) if (e.type === 'recorded') applyRecorded(recordedConfig, e);
    expect(recordedConfig.flows[0]!.steps.map((s) => s.type)).toEqual(['navigate', 'input', 'input', 'click', 'click']);

    // 换到空白页，用生成的配置从头回放
    await page().goto('about:blank');
    config = recordedConfig;
    const runner = new FlowRunner({
      getSession: () => session,
      getConfig: () => config,
      screenshotDir: await mkdtemp(join(tmpdir(), 'test-shot-')),
      onLog: () => undefined,
      onState: (s) => void overlay.setLocked(s.status !== 'idle'),
    });
    await runner.start(config.flows[0]!.id);
    expect(runner.getState()).toMatchObject({ status: 'idle' });
    expect(await page().evaluate('window.loggedIn')).toEqual({ u: 'alice', p: 'pw' });
    expect(await page().locator('#ad').getAttribute('class')).toBe('');
  }, 30_000);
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
    await page().screenshot({ path: join(tmpdir(), 'page-overlay-editing.png') });
  });

  it('流程运行时锁定编辑，标记框不挡住真实点击', async () => {
    await overlay.setEditingRegion('claim');
    const runner = new FlowRunner({
      getSession: () => session,
      getConfig: () => config,
      screenshotDir: await mkdtemp(join(tmpdir(), 'test-shot-')),
      onLog: () => undefined,
      onState: (s) => void overlay.setLocked(s.status !== 'idle'),
    });
    await runner.start('main');
    expect(await page().evaluate('window.claims')).toBe(1);
  });
});
