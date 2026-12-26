/**
 * 运行数据端到端（本机 Chrome 无头）：WebSocket 消息经脚本写入运行数据，流程等待、判断、引用、取用删除。
 */
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it } from 'vitest';
import type { LogEntry } from '../shared/ipc';
import { AppConfigSchema, StepSchema, type AppConfig } from '../shared/types';
import { ScriptHost } from '../core/browser/scripts';
import { PageBridge } from '../core/browser/page-bridge';
import { launchChrome, type BrowserSession } from '../core/browser/sessions';
import { FlowRunner } from '../core/runner/flow-runner';
import { RuntimeData } from '../core/runtime-data';
import { startFixtures, type FixtureServers } from './fixtures/server';

let fx: FixtureServers;
beforeAll(async () => {
  fx = await startFixtures();
});
afterAll(() => fx.close());

let session: BrowserSession;
let data: RuntimeData;
let logs: LogEntry[];
let config: AppConfig;
let runner: FlowRunner;
const text = () => logs.map((l) => l.message).join('\n');

/** 回声服务把页面发出的 JSON 原样以 "echo:" 前缀发回，模拟服务器推送 */
const WS_DATA = `const Native = window.WebSocket;
window.WebSocket = class extends Native {
  constructor(url, protocols) {
    super(url, protocols);
    this.addEventListener('message', (event) => {
      const text = String(event.data);
      if (!text.startsWith('echo:{')) return;
      const msg = JSON.parse(text.slice(5));
      if (msg.type === 'newRound') auto.set('round', { id: msg.id, status: 'open', endsAt: Date.now() + msg.countdown * 1000 }, { ttl: msg.countdown * 1000 });
      if (msg.type === 'settle') auto.set('settle', { id: msg.id, win: msg.win });
      if (msg.type === 'bad') auto.set('a.b', 1).catch(() => {});
    });
  }
};`;

beforeEach(async () => {
  config = AppConfigSchema.parse({
    browser: { pageMode: 'web' },
    variables: [{ id: 'v', name: 'host', value: fx.host }],
    scripts: [
      { id: 'ws', name: 'WS 数据', timing: 'beforeLoad', code: WS_DATA },
      { id: 'read', name: '读数据', timing: 'now', code: "const r = await auto.get('round'); return { id: r.id };" },
    ],
    flows: [
      {
        id: 'f',
        name: '提交',
        steps: [
          { id: 'inject', type: 'injectScript', scriptId: 'ws' },
          { id: 'open', type: 'navigate', url: '{{host}}/ws.html' },
          { id: 'ready', type: 'wait', condition: { kind: 'script', expression: "window.received.includes('echo:hello')" } },
          { id: 'round', name: '等新开局', type: 'waitData', key: 'round', timeoutMs: 5000 },
          { id: 'open?', type: 'assert', condition: { kind: 'data', key: 'round', path: 'status', op: 'equals', value: 'open' } },
          { id: 'time', type: 'assert', condition: { kind: 'script', expression: 'data.round.endsAt - Date.now() > 500' } },
          { id: 'hash', type: 'navigate', url: '{{host}}/ws.html#round-{{data.round.id}}' },
          { id: 'hash?', type: 'assert', condition: { kind: 'script', expression: "location.hash === '#round-7'" } },
          { id: 'copy', type: 'injectScript', scriptId: 'read', saveAs: 'copy' },
          { id: 'settle', name: '等结算', type: 'waitData', key: 'settle', path: 'win', op: 'equals', value: 'true', consume: true, timeoutMs: 5000 },
        ],
      },
    ],
  });
  session = await launchChrome(config.browser, { headless: true });
  logs = [];
  data = new RuntimeData();
  const push = (level: LogEntry['level'], message: string) => logs.push({ time: Date.now(), level, message });
  const host = await ScriptHost.attach(session.page, await PageBridge.attach(session.page), push, data);
  runner = new FlowRunner({
    getSession: () => session,
    getScriptHost: () => host,
    getData: () => data,
    getConfig: () => config,
    screenshotDir: await mkdtemp(join(tmpdir(), 'test-shot-')),
    onLog: (e) => logs.push(e),
    onState: () => undefined,
  });
});

afterEach(async () => {
  data.dispose();
  await session.close();
});

const send = (msg: unknown) => session.page.evaluate((m) => (window as unknown as { ws: WebSocket }).ws.send(JSON.stringify(m)), msg);

/** 等第 n 步开始执行 */
async function waitStep(n: number) {
  const { id } = config.flows[0]!.steps[n - 1]!;
  for (const end = Date.now() + 8000; runner.getState().stepStatuses[id] !== 'running'; ) {
    if (Date.now() > end) throw new Error(`等待步骤 ${n} 开始超时：\n${text()}`);
    await new Promise((r) => setTimeout(r, 20));
  }
}

it('WebSocket 数据驱动流程：只认新数据、跳过不满足的更新、引用、取用后删除', async () => {
  // 步骤开始前已有的旧开局数据不算
  data.set('round', { id: 6, status: 'open', endsAt: Date.now() + 60_000 });
  const run = runner.start('f');
  await waitStep(4);
  await new Promise((r) => setTimeout(r, 200));
  expect(text()).not.toContain('收到数据「round」');
  await send({ type: 'newRound', id: 7, countdown: 3 });

  await waitStep(10);
  await send({ type: 'settle', id: 7, win: false }); // 不满足，继续等
  await send({ type: 'settle', id: 7, win: true });
  await run;

  expect(text()).toContain('收到数据「round」{"id":7');
  expect(text()).toContain('已存入运行数据「copy」');
  expect(data.get('copy')?.value).toEqual({ id: 7 });
  expect(text()).toContain('收到数据「settle」true（用完已删除）');
  expect(data.get('settle')).toBeUndefined();
  // 开局数据带失效时间
  expect(data.get('round')?.expiresAt).toBeGreaterThan(Date.now());
  expect(text()).toContain('流程「提交」执行完成');
  // 动态里只列关键的，不带流程、步骤的前缀
  const briefs = logs.map((l) => (l.brief === undefined ? l.message : l.brief)).filter((b) => b !== null);
  expect(briefs[0]).toBe('开始执行流程「提交」');
  expect(briefs.at(-1)).toBe('流程「提交」执行完成');
  expect(briefs.some((b) => /已存入运行数据「copy」/.test(b))).toBe(true);
  expect(briefs.join('\n')).not.toMatch(/步骤 \d|等新开局|\[提交/);
});

it('等待超时时说明原因；数据名不合法时提示', async () => {
  config.flows[0]!.steps = config.flows[0]!.steps.slice(0, 3).concat([
    StepSchema.parse({ id: 'w', type: 'waitData', key: 'settle', path: 'win', op: 'equals', value: 'true', timeoutMs: 800 }),
  ]);
  const run = runner.start('f');
  await waitStep(4);
  await send({ type: 'settle', id: 1, win: false });
  await send({ type: 'bad' });
  await expect(run).rejects.toThrow(/数据「settle」已更新但不满足条件（当前值 false）/);
  expect(text()).toContain('[脚本「WS 数据」] 数据名「a.b」不合法');
});
