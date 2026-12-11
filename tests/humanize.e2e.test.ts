/**
 * 拟人输入端到端：本机 Chrome（无头）开着反检测跑点击、输入、按键、滚动步骤，页面记录收到的事件：
 * H5 触摸按住有时长、带触点半径；Web 鼠标先沿轨迹移动再点；落点不总在正中心；逐字键入有间隔；
 * 滚动来自滚轮 / 触摸手势。没开反检测时仍是原来的瞬时点击与 fill。
 */
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { launchChrome } from '../electron/browser/sessions';
import { FlowRunner } from '../electron/runner/flow-runner';
import type { LogEntry } from '../shared/ipc';
import { AppConfigSchema } from '../shared/types';

const PAGE = `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<style>body{margin:0;height:3000px;font:16px sans-serif} #btn{position:absolute;left:40px;top:120px;width:200px;height:60px} #name{position:absolute;left:40px;top:220px;width:240px;height:32px}</style>
<button id="btn">按钮</button><input id="name" value="旧的">
<script>
window.log = [];
const rec = (e) => {
  const t = e.touches ? (e.changedTouches[0] || {}) : e;
  window.log.push({ type: e.type, t: performance.now(), x: t.clientX, y: t.clientY, radiusX: t.radiusX, force: t.force, key: e.key, trusted: e.isTrusted });
};
for (const type of ['mousemove', 'mousedown', 'mouseup', 'click', 'touchstart', 'touchmove', 'touchend', 'keydown', 'keyup', 'wheel']) addEventListener(type, rec, { capture: true, passive: true });
</script>`;

let server: Server;
let url = '';
beforeAll(async () => {
  server = createServer((_req, res) => res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(PAGE));
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
});
afterAll(() => new Promise<void>((r) => server.close(() => r())));

interface Ev { type: string; t: number; x?: number; y?: number; radiusX?: number; force?: number; key?: string; trusted: boolean }

async function run(pageMode: 'h5' | 'web', antiDetect: boolean) {
  const config = AppConfigSchema.parse({
    browser: { kind: 'chrome', pageMode, antiDetect, viewport: { width: 390, height: 844 } },
    popup: { autoClose: false },
    domComponents: [
      { id: 'btn', name: '按钮', selector: '#btn' },
      { id: 'name', name: '名字', selector: '#name' },
    ],
    flows: [
      {
        id: 'f',
        name: '测试',
        steps: [
          { id: 's1', type: 'click', target: { kind: 'dom', componentId: 'btn' } },
          { id: 's2', type: 'input', componentId: 'name', value: '张三 ab' },
          { id: 's3', type: 'pressKey', key: 'Enter' },
          { id: 's4', type: 'scroll', distance: 400 },
        ],
      },
    ],
  });
  const session = await launchChrome(config.browser, { headless: true, seed: 's' });
  const logs: LogEntry[] = [];
  try {
    await session.page.goto(url);
    const runner = new FlowRunner({
      getSession: () => session,
      getConfig: () => config,
      screenshotDir: await mkdtemp(join(tmpdir(), 'snoopy-shot-')),
      onLog: (e) => logs.push(e),
      onState: () => undefined,
    });
    await runner.start('f');
    const log: Ev[] = await session.page.evaluate('window.log');
    const value: string = await session.page.inputValue('#name');
    const scrollY: number = await session.page.evaluate('scrollY');
    return { log, value, scrollY, text: logs.map((l) => l.message).join('\n') };
  } finally {
    await session.close();
  }
}

/** 按钮在 (40,120) 200×60，中心 (140,150) */
const onButton = (e: Ev) => e.x! >= 40 && e.x! <= 240 && e.y! >= 120 && e.y! <= 180;

describe('拟人输入（开了反检测）', () => {
  it('H5：触摸按住有时长、带半径；逐字键入；滚动来自触摸手势', async () => {
    const r = await run('h5', true);
    expect(r.text).toContain('执行完成');
    const start = r.log.find((e) => e.type === 'touchstart' && onButton(e))!;
    const end = r.log.find((e) => e.type === 'touchend' && e.t > start.t)!;
    expect(end.t - start.t).toBeGreaterThanOrEqual(50);
    expect(start.radiusX).toBeGreaterThan(3);
    // iPhone 机型没有压感
    expect(start.force).toBe(0);

    expect(r.value).toBe('张三 ab');
    const keys = r.log.filter((e) => e.type === 'keydown' && /^[ab]$/.test(e.key!));
    expect(keys.length).toBe(2);
    expect(keys[1]!.t - keys[0]!.t).toBeGreaterThanOrEqual(60);
    // 清空用退格
    expect(r.log.some((e) => e.type === 'keydown' && e.key === 'Backspace')).toBe(true);

    // 滚动：触摸手势产生 touchmove。Windows 无头 Chrome 合成的触摸手势不滚动，改用脚本滚动并提示
    expect(r.scrollY).toBeGreaterThan(200);
    if (process.platform === 'win32' && r.text.includes('改用脚本滚动')) return;
    expect(r.text).not.toContain('改用脚本滚动');
    expect(r.log.filter((e) => e.type === 'touchmove').length).toBeGreaterThan(2);
  }, 60_000);

  it('Web：鼠标先沿轨迹移到按钮再点击，按住有时长；滚动来自滚轮', async () => {
    const r = await run('web', true);
    expect(r.text).toContain('执行完成');
    const down = r.log.find((e) => e.type === 'mousedown' && onButton(e))!;
    const up = r.log.find((e) => e.type === 'mouseup' && e.t > down.t)!;
    const moves = r.log.filter((e) => e.type === 'mousemove' && e.t < down.t);
    expect(moves.length).toBeGreaterThanOrEqual(8);
    expect(up.t - down.t).toBeGreaterThanOrEqual(50);
    expect(r.value).toBe('张三 ab');
    expect(r.log.some((e) => e.type === 'wheel')).toBe(true);
    expect(r.scrollY).toBeGreaterThan(200);
  }, 60_000);

  it('落点随机：多次点击不总在正中心', async () => {
    const xs = new Set<number>();
    for (let i = 0; i < 3; i++) {
      const r = await run('web', true);
      const down = r.log.find((e) => e.type === 'mousedown' && onButton(e))!;
      xs.add(Math.round(down.x!));
    }
    expect(xs.size).toBeGreaterThan(1);
  }, 90_000);
});

describe('没开反检测', () => {
  it('Web：瞬时点击正中心、fill 直接写入、页面滚动没有滚轮事件', async () => {
    const r = await run('web', false);
    expect(r.text).toContain('执行完成');
    const down = r.log.find((e) => e.type === 'mousedown')!;
    expect(down.x).toBe(140);
    expect(down.y).toBe(150);
    expect(r.value).toBe('张三 ab');
    expect(r.log.some((e) => e.type === 'keydown' && e.key === 'a')).toBe(false);
    expect(r.log.some((e) => e.type === 'wheel')).toBe(false);
  }, 60_000);
});
