/**
 * 用户脚本注入端到端（本机 Chrome 无头）：页面加载前拦截 WebSocket、立即执行返回值、去重与替换。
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
import { SCRIPT_TEMPLATES } from '../src/lib/scriptTemplates';
import { startFixtures, type FixtureServers } from './fixtures/server';

let fx: FixtureServers;
beforeAll(async () => {
  fx = await startFixtures();
});
afterAll(() => fx.close());

let session: BrowserSession;
let host: ScriptHost;
let logs: LogEntry[];
let config: AppConfig;
let runner: FlowRunner;

const wsTemplate = SCRIPT_TEMPLATES.find((t) => t.label === 'WebSocket 收发日志')!;

beforeEach(async () => {
  config = AppConfigSchema.parse({
    browser: { pageMode: 'web' },
    variables: [{ id: 'v', name: 'host', value: fx.host }],
    scripts: [
      { id: 'ws', name: 'WS', timing: 'beforeLoad', code: wsTemplate.code },
      { id: 'state', name: '读状态', timing: 'now', code: "await new Promise((r) => setTimeout(r, 10));\nreturn { title: document.getElementById('state').textContent };" },
    ],
    flows: [
      {
        id: 'f',
        name: 'WS 流程',
        steps: [
          { id: 'inject', type: 'injectScript', scriptId: 'ws' },
          { id: 'open', type: 'navigate', url: '{{host}}/ws.html' },
          { id: 'wait', type: 'wait', condition: { kind: 'script', expression: "window.received.includes('echo:hello')" } },
          { id: 'read', type: 'injectScript', scriptId: 'state' },
        ],
      },
    ],
  });
  session = await launchChrome(config.browser, { headless: true });
  logs = [];
  const push = (level: LogEntry['level'], message: string) => logs.push({ time: Date.now(), level, message });
  host = await ScriptHost.attach(session.page, await PageBridge.attach(session.page), push);
  runner = new FlowRunner({
    getSession: () => session,
    getScriptHost: () => host,
    getConfig: () => config,
    screenshotDir: await mkdtemp(join(tmpdir(), 'test-shot-')),
    onLog: (e) => logs.push(e),
    onState: () => undefined,
  });
});

afterEach(() => session.close());

const lines = (s: string) => logs.filter((l) => l.message.includes(s));

it('页面加载前注入：记录 WebSocket 连接、发送、收到，立即执行脚本返回值写入日志', async () => {
  await runner.start('f');
  const text = logs.map((l) => l.message).join('\n');
  expect(text).toContain('[脚本「WS」] WS 连接 ws://127.0.0.1:');
  expect(text).toContain('[脚本「WS」] WS 发送 hello');
  expect(text).toContain('[脚本「WS」] WS 收到 echo:hello');
  expect(text).toContain('「注入脚本「读状态」」完成，{"title":"echo:hello"}');
  // 页面自身逻辑不受影响
  expect(await session.page.evaluate('window.received')).toEqual(['echo:hello']);
});

it('重复执行流程不叠加拦截；修改脚本后替换旧版本', async () => {
  await runner.start('f');
  await runner.start('f');
  expect(lines('WS 发送 hello')).toHaveLength(2); // 每次打开页面一次，而不是 1 + 2

  config = { ...config, scripts: config.scripts.map((s) => (s.id === 'ws' ? { ...s, code: s.code.replace("'WS 发送'", "'WS 发出'") } : s)) };
  logs.length = 0;
  await runner.start('f');
  expect(lines('WS 发出 hello')).toHaveLength(1);
  expect(lines('WS 发送 hello')).toHaveLength(0);
});

it('立即执行脚本出错时步骤失败', async () => {
  config = { ...config, scripts: [...config.scripts, { id: 'bad', name: '坏脚本', timing: 'now', scope: 'top', framePath: [], autoInject: false, onData: '', code: 'throw new Error("boom")' }] };
  config.flows[0]!.steps = [config.flows[0]!.steps[1]!, StepSchema.parse({ id: 'x', type: 'injectScript', scriptId: 'bad' })];
  await expect(runner.start('f')).rejects.toThrow(/boom/);
});

it('脚本里自己声明 auto、bridge 时遮住接口对象，不报重复声明（立即执行与加载前注入都一样）', async () => {
  const code = "const auto = 1; const bridge = 2; window.shadowed = auto + bridge; return auto + bridge;";
  config = {
    ...config,
    scripts: [
      ...config.scripts,
      { id: 'now', name: '立即', timing: 'now', scope: 'top', framePath: [], autoInject: false, onData: '', code },
      { id: 'load', name: '加载前', timing: 'beforeLoad', scope: 'top', framePath: [], autoInject: false, onData: '', code },
    ],
  };
  config.flows[0]!.steps = [
    StepSchema.parse({ id: 'load', type: 'injectScript', scriptId: 'load' }),
    config.flows[0]!.steps[1]!,
    StepSchema.parse({ id: 'now', type: 'injectScript', scriptId: 'now' }),
  ];
  await runner.start('f');
  expect(logs.map((l) => l.message).join('\n')).toContain('「注入脚本「立即」」完成，3');
  expect(await session.page.evaluate('window.shadowed')).toBe(3);
  expect(lines('脚本出错')).toHaveLength(0);
});

it('自动注入：打开页面前同步，取消后移除', async () => {
  await host.syncAuto([{ ...config.scripts[0]!, autoInject: true }]);
  await session.page.goto(`${fx.host}/ws.html`);
  await session.page.waitForFunction("window.received.includes('echo:hello')");
  expect(lines('WS 发送 hello')).toHaveLength(1);
  await host.syncAuto([]);
  logs.length = 0;
  await session.page.reload();
  await session.page.waitForFunction("window.received.includes('echo:hello')");
  expect(lines('WS 发送')).toHaveLength(0);
});
