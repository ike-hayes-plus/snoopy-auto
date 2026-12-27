/** 流程运行中直接关掉窗口：先停流程、关浏览器、收好数据，窗口才消失；不留报错。需先 pnpm build */
import { mkdtemp, readdir, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import electronPath from 'electron';
import { _electron } from 'playwright-core';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { FlowSchema, UserScriptSchema } from '../shared/types';
import { demoConfig } from './fixtures/demo-config';
import { startFixtures, type FixtureServers } from './fixtures/server';
import { appEnv } from './helpers/app-env';

let fx: FixtureServers;
beforeAll(async () => void (fx = await startFixtures()));
afterAll(() => fx?.close());

/** 启动应用，返回界面、退出码、关窗口的方法和全部日志 */
async function launch() {
  const dataDir = await mkdtemp(join(tmpdir(), 'test-data-'));
  const app = await _electron.launch({
    executablePath: electronPath as unknown as string,
    args: [join(import.meta.dirname, '..'), `--user-data-dir=${await mkdtemp(join(tmpdir(), 'test-electron-'))}`],
    env: appEnv({ DATA_DIR: dataDir }),
  });
  let errors = '';
  app.process().stderr!.on('data', (d) => (errors += d));
  const exited = new Promise<number | null>((r) => app.process().once('exit', r));
  const ui = await app.firstWindow();
  await ui.waitForFunction(() => 'api' in window);
  const close = () => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((w) => !w.webContents.getURL().startsWith('about:'))!.close()).catch(() => undefined);
  const logs = async () => (await Promise.all((await readdir(join(dataDir, 'logs'))).map((f) => readFile(join(dataDir, 'logs', f), 'utf8')))).join('');
  return { app, ui, close, logs, exited, errors: () => errors };
}

it('流程运行中直接关掉窗口：流程停下、浏览器关好再退出，没有报错', async () => {
  const { ui, close, logs, exited, errors } = await launch();
  const base = demoConfig(fx.host);
  const config = { ...base, browser: { ...base.browser, url: '{{host}}/index.html' }, flows: [FlowSchema.parse({ id: 'long', name: '一直等', steps: [{ id: 's', type: 'sleep', durationMs: 60_000 }] })], activeFlowId: 'long' };
  await ui.evaluate(async (c) => {
    const s = (window as any).api;
    await s.saveConfig(c);
    await s.openBrowser();
    void s.runFlow('long');
  }, config);
  await expect.poll(() => ui.evaluate(() => (window as any).api.getRunnerState().then((r: { status: string }) => r.status))).toBe('running');
  await close();
  expect(await exited).toBe(0);
  expect(errors()).not.toMatch(/Unhandled|destroyed/);
  expect(await logs()).toMatch(/已停止[\s\S]*浏览器已关闭/);
}, 60_000);

it('自动计算还在排队时关掉窗口：不会再开新的计算窗口，应用照常退出', async () => {
  const { app, ui, close, logs, exited, errors } = await launch();
  const base = demoConfig(fx.host);
  const config = {
    ...base,
    browser: { ...base.browser, url: '{{host}}/index.html' },
    scripts: [
      UserScriptSchema.parse({ id: 'push', name: '一直写', timing: 'beforeLoad', autoInject: true, code: "let n = 0; setInterval(() => auto.set('tick', { n: ++n }), 50);" }),
      UserScriptSchema.parse({ id: 'slow', name: '慢计算', timing: 'compute', onData: 'tick.n', code: "await new Promise((r) => setTimeout(r, 200)); log('算过 ' + data.tick.n);" }),
    ],
  };
  await ui.evaluate(async (c) => {
    const s = (window as any).api;
    await s.saveConfig(c);
    await s.openBrowser();
  }, config);
  await expect.poll(logs, { timeout: 15_000 }).toContain('算过 3');
  await close();
  const code = await Promise.race([exited, new Promise((r) => setTimeout(r, 15_000, '15 秒还没退出'))]);
  if (code !== 0) app.process().kill('SIGKILL');
  expect(code).toBe(0);
  expect(errors()).not.toMatch(/Unhandled|destroyed/);
  expect(await logs()).not.toMatch(/ (WARN|ERROR) .*(计算|研究库)/);
}, 60_000);

it('还有隐藏窗口没关掉：主窗口关了照样退出', async () => {
  const { app, close, exited } = await launch();
  await app.evaluate(({ BrowserWindow }) => new BrowserWindow({ show: false }).loadURL('about:blank'));
  await close();
  const code = await Promise.race([exited, new Promise((r) => setTimeout(r, 15_000, '15 秒还没退出'))]);
  if (code !== 0) app.process().kill('SIGKILL');
  expect(code).toBe(0);
}, 60_000);
