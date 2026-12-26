/** 记住登录端到端：要反复启动应用，同一时间只能开一个，所以单独一个文件。需先 pnpm build。 */
import { mkdtemp, readdir, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import electronPath from 'electron';
import { _electron } from 'playwright-core';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { UserScriptSchema } from '../shared/types';
import { demoConfig } from './fixtures/demo-config';
import { startFixtures, type FixtureServers } from './fixtures/server';
import { appEnv } from './helpers/app-env';

let fx: FixtureServers;
beforeAll(async () => void (fx = await startFixtures()));
afterAll(() => fx?.close());

it('记住登录：会话 Cookie 与 sessionStorage 关掉应用再开还在；网站自己清掉的不会被放回；清除网站数据后没有', async () => {
  const dataDir = await mkdtemp(join(tmpdir(), 'test-data-'));
  const base = demoConfig(fx.host);
  const config = { ...base, browser: { ...base.browser, antiDetect: true, url: `${fx.host}/index.html` } };
  const open = async () => {
    const a = await _electron.launch({ executablePath: electronPath as unknown as string, args: [join(import.meta.dirname, '..'), `--user-data-dir=${join(dataDir, 'electron')}`], env: appEnv({ DATA_DIR: dataDir }) });
    const w = await a.firstWindow();
    await w.waitForFunction(() => 'api' in window);
    const call = (name: string, arg?: unknown) => w.evaluate(([n, x]) => (window as any).api[n as string](x), [name, arg]);
    const page = (js: string) =>
      a.evaluate(({ webContents }, [code, host]) => webContents.getAllWebContents().find((c) => c.getURL().startsWith(host!))!.executeJavaScript(code!), [js, fx.host]);
    await call('saveConfig', config);
    await call('openBrowser');
    return { a, call, page };
  };
  const STATE = "[sessionStorage.getItem('token'), document.cookie]";

  let s = await open();
  await s.call('clearBrowserData'); // 分区在用户目录里，上次跑的可能还在
  await expect.poll(() => s.page(STATE).catch(() => null)).toEqual([null, '']);
  await s.page("sessionStorage.setItem('token', 'secret-token'); document.cookie = 'sid=secret-sid'; 1");
  await s.call('closeBrowser');
  const [file] = await readdir(join(dataDir, 'logins'));
  expect(await readFile(join(dataDir, 'logins', file!), 'utf8')).toMatch(/^enc:/);
  const portFile = await s.a.evaluate(({ app }) => `${app.getPath('userData')}/DevToolsActivePort`);
  await s.a.close();

  // 刚关掉马上重开：上次的调试端口还留在文件里，不能拿来用
  await writeFile(portFile, '1\n/devtools/browser/stale');
  s = await open();
  expect(await s.page(STATE)).toEqual(['secret-token', 'sid=secret-sid']);
  // 网站退出登录后刷新：不放回
  await s.page("sessionStorage.clear(); setTimeout(() => location.reload()); 1");
  await new Promise((r) => setTimeout(r, 1000));
  expect(await s.page(STATE)).toEqual([null, 'sid=secret-sid']);
  await s.page("sessionStorage.setItem('token', 'again'); 1");
  await s.call('clearBrowserData');
  await s.call('closeBrowser');
  await s.call('openBrowser');
  expect(await s.page(STATE)).toEqual([null, '']);
  await s.a.close();
}, 90_000);

it('内置浏览器与外部 Chrome 共用登录：来回换、重开都不用重新登录；一边退出，另一边也是退出的', async () => {
  const dataDir = await mkdtemp(join(tmpdir(), 'test-data-'));
  const base = demoConfig(fx.host);
  const read = UserScriptSchema.parse({ id: 'read', name: '读', timing: 'now', code: "return [sessionStorage.getItem('token'), localStorage.getItem('user'), document.cookie.split('; ').sort().join('; ')];" });
  const signIn = UserScriptSchema.parse({ id: 'in', name: '登录', timing: 'now', code: "sessionStorage.setItem('token', 't1'); localStorage.setItem('user', 'u1'); document.cookie = 'sid=s1'; document.cookie = 'keep=k1; max-age=3600';" });
  const signOut = UserScriptSchema.parse({ id: 'out', name: '退出', timing: 'now', code: "sessionStorage.clear(); localStorage.clear(); document.cookie = 'sid=; max-age=0'; document.cookie = 'keep=; max-age=0';" });
  const a = await _electron.launch({ executablePath: electronPath as unknown as string, args: [join(import.meta.dirname, '..'), `--user-data-dir=${join(dataDir, 'electron')}`], env: appEnv({ DATA_DIR: dataDir }) });
  const w = await a.firstWindow();
  await w.waitForFunction(() => 'api' in window);
  const call = (name: string, arg?: unknown) => w.evaluate(([n, x]) => (window as any).api[n as string](x), [name, arg]);
  /** 关掉现在的，用这种浏览器打开，读出页面看到的登录 */
  const open = async (kind: 'builtin' | 'chrome') => {
    await call('closeBrowser');
    await call('saveConfig', { ...base, scripts: [read, signIn, signOut], browser: { ...base.browser, kind, antiDetect: true, url: `${fx.host}/index.html` } });
    await call('openBrowser');
    return call('runScript', 'read');
  };
  const IN = ['t1', 'u1', 'keep=k1; sid=s1'];
  const OUT = [null, null, ''];

  expect(await open('chrome')).toEqual(OUT);
  await call('runScript', 'in');
  expect(await open('chrome')).toEqual(IN);
  expect(await open('builtin')).toEqual(IN);
  expect(await open('builtin')).toEqual(IN);
  await call('runScript', 'out');
  expect(await open('chrome')).toEqual(OUT);
  // 内置浏览器分区里还存着旧的时，以外部 Chrome 最后的为准
  await open('builtin');
  await call('runScript', 'in');
  expect(await open('chrome')).toEqual(IN);
  await call('runScript', 'out');
  expect(await open('builtin')).toEqual(OUT);
  // 清除网站数据：外部 Chrome 里的也清掉
  await open('chrome');
  await call('runScript', 'in');
  await call('clearBrowserData');
  expect(await open('chrome')).toEqual(OUT);
  await a.close();
}, 120_000);
