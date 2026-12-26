/** 流程运行中直接关掉窗口：先停流程、关浏览器、收好数据，窗口才消失；不留报错。需先 pnpm build */
import { mkdtemp, readdir, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import electronPath from 'electron';
import { _electron } from 'playwright-core';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { FlowSchema } from '../shared/types';
import { demoConfig } from './fixtures/demo-config';
import { startFixtures, type FixtureServers } from './fixtures/server';
import { appEnv } from './helpers/app-env';

let fx: FixtureServers;
beforeAll(async () => void (fx = await startFixtures()));
afterAll(() => fx?.close());

it('流程运行中直接关掉窗口：流程停下、浏览器关好再退出，没有报错', async () => {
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
  const base = demoConfig(fx.host);
  const config = { ...base, browser: { ...base.browser, url: '{{host}}/index.html' }, flows: [FlowSchema.parse({ id: 'long', name: '一直等', steps: [{ id: 's', type: 'sleep', durationMs: 60_000 }] })], activeFlowId: 'long' };
  await ui.evaluate(async (c) => {
    const s = (window as any).api;
    await s.saveConfig(c);
    await s.openBrowser();
    void s.runFlow('long');
  }, config);
  await expect.poll(() => ui.evaluate(() => (window as any).api.getRunnerState().then((r: { status: string }) => r.status))).toBe('running');
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((w) => !w.webContents.getURL().startsWith('about:'))!.close()).catch(() => undefined);
  expect(await exited).toBe(0);
  expect(errors).not.toMatch(/Unhandled|destroyed/);
  const dir = join(dataDir, 'logs');
  const log = (await Promise.all((await readdir(dir)).map((f) => readFile(join(dir, f), 'utf8')))).join('');
  expect(log).toMatch(/已停止[\s\S]*浏览器已关闭/);
}, 60_000);
