/**
 * 长时间运行可靠性（本机 Chrome 无头）：Canvas 区域颜色条件、原生对话框策略、页面崩溃 / 卡死恢复、失败截图。
 */
import { mkdtemp, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it } from 'vitest';
import type { LogEntry } from '../shared/ipc';
import type { AppConfig, Condition } from '../shared/types';
import { AppConfigSchema } from '../shared/types';
import { DialogGuard } from '../core/browser/dialogs';
import { OverlayController } from '../core/browser/overlay';
import { PageBridge } from '../core/browser/page-bridge';
import { launchChrome, type BrowserSession } from '../core/browser/sessions';
import { FlowRunner, HANG_GRACE_MS } from '../core/runner/flow-runner';
import { dominantColor, parseHex } from '../core/runner/region-color';
import { findRegion, regionShot } from '../core/runner/targets';
import { demoConfig } from './fixtures/demo-config';
import { startFixtures, type FixtureServers } from './fixtures/server';

let fx: FixtureServers;
beforeAll(async () => {
  fx = await startFixtures();
});
afterAll(() => fx.close());

let session: BrowserSession;
let bridge: PageBridge;
let dialogs: DialogGuard;
let config: AppConfig;
let logs: LogEntry[];
let runner: FlowRunner;
let shotDir: string;

const text = () => logs.map((l) => l.message).join('\n');
const pushLog = (level: LogEntry['level'], message: string) => logs.push({ time: Date.now(), level, message });

beforeEach(async () => {
  config = demoConfig(fx.host);
  config.browser.pageMode = 'web';
  session = await launchChrome(config.browser, { headless: true });
  logs = [];
  shotDir = await mkdtemp(join(tmpdir(), 'test-shot-'));
  const attach = async () => {
    bridge = await PageBridge.attach(session.page);
    dialogs = await DialogGuard.attach(session.page, bridge, () => config.dialogs, pushLog);
  };
  await attach();
  runner = new FlowRunner({
    getSession: () => session,
    getDialogs: () => dialogs,
    // 与主进程一致：换新页面后重新挂对话框处理
    recoverPage: async (reason) => {
      pushLog('warn', `${reason}，正在恢复页面…`);
      const url = session.page.url();
      if (!session.crashed) await session.kill();
      await session.recover(url);
      await attach();
      pushLog('info', '页面已恢复');
    },
    getConfig: () => config,
    screenshotDir: shotDir,
    onLog: (e) => logs.push(e),
    onState: () => undefined,
  });
});

afterEach(() => session.close());

function flow(steps: unknown[], extra: Record<string, unknown> = {}) {
  config = AppConfigSchema.parse({ ...config, flows: [{ id: 't', name: '测试', steps, ...extra }] });
}

const open = { id: 'open', type: 'navigate', url: '{{host}}/index.html' };
const orange: Condition = { kind: 'regionColor', regionId: 'claim', color: '#ff9900', tolerance: 40, minRatio: 0.5, negate: false };

it('区域颜色：倒计时期间灰色不成立，变成橙色后成立；取色时不受标记框影响', async () => {
  flow([
    open,
    // 倒计时 1.2s：刚打开时按钮是灰色
    { id: 'gray', type: 'assert', condition: { ...orange, negate: true } },
    { id: 'wait', type: 'wait', timeoutMs: 5000, condition: orange },
    { id: 'ready', type: 'assert', condition: { kind: 'script', framePath: ['#game-frame'], expression: "window.state === 'ready'" } },
  ]);
  await runner.start('t');
  expect(text()).toContain('流程「测试」执行完成');

  // 标记框显示在区域上（边框、标签、中心点），取色应隐藏标记层
  const overlay = await OverlayController.attach(session, bridge, () => config, { event: () => undefined, status: () => undefined });
  await overlay.sync();
  const env = { page: session.page, config };
  const shot = await regionShot(env, findRegion(env, 'claim'));
  overlay.dispose();
  if (!shot.ok) throw new Error(shot.reason);
  const [r, g, b] = parseHex(dominantColor(shot.value));
  expect(Math.max(Math.abs(r - 255), Math.abs(g - 153), Math.abs(b - 0))).toBeLessThan(12);
});

it('区域颜色：未满足时等待超时，日志给出占比', async () => {
  flow([open, { id: 'wait', type: 'wait', timeoutMs: 600, condition: { ...orange, color: '#00ff00' } }]);
  await expect(runner.start('t')).rejects.toThrow(/接近 #00ff00 的像素占 0%，需 ≥50%/);
});

const confirmStep = (id: string) => ({
    id,
    type: 'wait',
    timeoutMs: 3000,
    condition: { kind: 'script', expression: "window.answer ?? (setTimeout(() => (window.answer = String(confirm('继续吗？'))), 0), false)" },
  });

it('原生对话框：自动确定 / 自动取消', async () => {
  flow([open, confirmStep('c'), { id: 'a', type: 'assert', condition: { kind: 'script', expression: "window.answer === 'true'" } }]);
  await runner.start('t');
  expect(text()).toContain('页面弹出确认框「继续吗？」，已点确定');

  config.dialogs.policy = 'dismiss';
  await dialogs.sync();
  flow([open, confirmStep('c'), { id: 'a', type: 'assert', condition: { kind: 'script', expression: "window.answer === 'false'" } }]);
  await runner.start('t');
  expect(text()).toContain('页面弹出确认框「继续吗？」，已点取消');
});

it('原生对话框视为失败：步骤立即失败并按策略重试，失败时自动截图', async () => {
  config.dialogs.policy = 'fail';
  await dialogs.sync();
  flow([
    open,
    {
      id: 'w',
      type: 'wait',
      timeoutMs: 8000,
      onFailure: { policy: 'retry', retries: 1, retryIntervalMs: 100 },
      // 每 300ms 弹一次（最多 20 次）：首次与重试各被打断一次。只弹两次的话，机器慢时第二次可能落在重试开始之前、被当作旧记录清掉
      condition: { kind: 'script', expression: "(window.n ??= 0, window.t ??= setInterval(() => { if (window.n++ < 20) alert('网络错误'); }, 300)), false" },
    },
  ]);
  const started = Date.now();
  await expect(runner.start('t')).rejects.toThrow(/页面弹出提示框「网络错误」/);
  expect(Date.now() - started).toBeLessThan(5000); // 没有等到 8 秒超时
  expect(text()).toContain('重试（第 1/1 次）');
  const shots = (await readdir(shotDir)).filter((f) => f.startsWith('失败_'));
  expect(shots).toHaveLength(1);
  expect(logs.find((l) => l.message.includes('已保存失败截图'))?.file).toContain('失败_');
}, 20_000);

it('页面崩溃：恢复页面后重跑本轮', async () => {
  flow([open, { id: 'sleep', type: 'sleep', durationMs: 1500 }, { id: 'ok', type: 'assert', condition: { kind: 'script', expression: 'document.readyState !== "loading"' } }]);
  const run = runner.start('t');
  await waitFor(() => runner.getState().stepStatuses.sleep === 'running');
  const cdp = await session.page.context().newCDPSession(session.page);
  void cdp.send('Page.crash').catch(() => undefined);
  await run;
  expect(text()).toMatch(/页面崩溃，正在恢复页面/);
  expect(text()).toContain('重新执行本轮（第 1/3 次恢复）');
  expect(text()).toContain('流程「测试」执行完成');
  expect(session.page.url()).toContain('/index.html');
}, 30_000);

it('页面卡死：步骤超时后结束页面并恢复', async () => {
  flow([
    open,
    { id: 'sleep', type: 'sleep', durationMs: 800, timeoutMs: 1000 },
    { id: 'ok', type: 'assert', timeoutMs: 1000, condition: { kind: 'script', expression: 'true' } },
  ]);
  let hung = false;
  const run = runner.start('t');
  await waitFor(() => runner.getState().stepStatuses.sleep === 'running');
  if (!hung) {
    hung = true;
    await session.page.evaluate(() => void setTimeout(() => { for (;;) {} }, 0));
  }
  await run;
  expect(text()).toMatch(/页面无响应（步骤 \d+ 秒未结束），正在恢复页面/);
  expect(text()).toContain('流程「测试」执行完成');
}, 15_000 + HANG_GRACE_MS * 2);

async function waitFor(pred: () => boolean, ms = 10_000) {
  const end = Date.now() + ms;
  while (!pred()) {
    if (Date.now() > end) throw new Error(`等待超时：\n${text()}`);
    await new Promise((r) => setTimeout(r, 20));
  }
}

it('运行中修改配置：下一轮起生效，无需停止', async () => {
  flow([{ id: 'nap', type: 'sleep', durationMs: 300 }], { repeat: { mode: 'times', times: 5 } });
  const run = runner.start('t');
  await waitFor(() => runner.getState().stepStatuses.nap === 'running');
  // 第 1 轮进行中：改成只跑 2 轮，并加一个步骤
  const f = config.flows[0]!;
  config = AppConfigSchema.parse({
    ...config,
    flows: [{ ...f, repeat: { ...f.repeat, times: 2 }, steps: [...f.steps, { id: 'added', name: '新增步骤', type: 'sleep', durationMs: 10 }] }],
  });
  await run;
  expect(text()).toContain('[测试 · 第 2 轮] 配置已更新，本轮起使用新配置');
  expect(text()).not.toContain('第 1 轮] 步骤 2「新增步骤」');
  expect(text()).toContain('第 2 轮] 步骤 2「新增步骤」完成');
  expect(text()).not.toContain('第 3 轮]');
});
