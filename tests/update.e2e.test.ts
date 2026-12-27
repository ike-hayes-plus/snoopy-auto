/**
 * 自动更新（Mac）：本地起一个假的发布服务器，放版本信息文件和一个临时签名的“新版本”应用 zip。
 * 检查 → 已是最新 / 校验不通过 / 下载解压好 → 重启更新后应用被替换成新版本。需先 pnpm build。
 */
import { execFile } from 'node:child_process';
import { copyFile, mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import electronPath from 'electron';
import { _electron, type ElectronApplication, type Page } from 'playwright-core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { UpdateState } from '../shared/ipc';
import { sha512 } from '../electron/update-core';
import { appEnv } from './helpers/app-env';

const run = promisify(execFile);
const ZIP = `app-mac-${process.arch}.zip`;

/** 临时签名的假应用：Info.plist 写版本号，可执行文件用 /usr/bin/true */
async function fakeApp(dir: string, version: string): Promise<string> {
  const app = join(dir, 'app.app');
  await mkdir(join(app, 'Contents', 'MacOS'), { recursive: true });
  await writeFile(
    join(app, 'Contents', 'Info.plist'),
    `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>CFBundleExecutable</key><string>app</string>
<key>CFBundleIdentifier</key><string>test.app.update</string>
<key>CFBundlePackageType</key><string>APPL</string>
<key>CFBundleShortVersionString</key><string>${version}</string>
</dict></plist>`,
  );
  await copyFile('/usr/bin/true', join(app, 'Contents', 'MacOS', 'app'));
  await run('/usr/bin/codesign', ['--force', '--deep', '--sign', '-', app]);
  return app;
}

const versionOf = async (app: string) => (await readFile(join(app, 'Contents', 'Info.plist'), 'utf8')).match(/ShortVersionString<\/key><string>([^<]+)/)![1];

describe.runIf(process.platform === 'darwin')('自动更新（Mac）', () => {
  let dir: string;
  let server: Server;
  let feed = '';
  let zip = Buffer.alloc(0);
  let app: ElectronApplication;
  let ui: Page;
  let dataDir: string;
  let target: string;

  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), 'test-update-e2e-'));
    const built = await fakeApp(join(dir, 'build'), '9.9.9');
    await run('/usr/bin/ditto', ['-c', '-k', '--keepParent', built, join(dir, ZIP)]);
    zip = await readFile(join(dir, ZIP));
    // 要被替换的“已安装的应用”
    target = await fakeApp(join(dir, 'Applications'), '0.2.1');

    server = createServer((req, res) => {
      if (req.url === '/latest-mac.yml') return res.end(feed);
      if (req.url === `/${ZIP}`) return res.end(zip);
      res.statusCode = 404;
      res.end();
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
    dataDir = await mkdtemp(join(tmpdir(), 'test-data-'));
    app = await _electron.launch({
      executablePath: electronPath as unknown as string,
      // 单独的 Electron 目录：应用同时只开一个，本机正开着应用时测试里的会马上退出
      args: [join(import.meta.dirname, '..'), `--user-data-dir=${await mkdtemp(join(tmpdir(), 'test-electron-'))}`],
      env: appEnv({ DATA_DIR: dataDir, UPDATE_URL: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, UPDATE_APP: target }),
    });
    ui = await app.firstWindow();
    await ui.getByText('环境与变量配置').waitFor();
  }, 60_000);

  afterAll(async () => {
    await app?.close().catch(() => undefined);
    server?.close();
  });

  const setFeed = async (version: string, hash?: string) => {
    feed = `version: ${version}\nfiles:\n  - url: ${ZIP}\n    sha512: ${hash ?? (await sha512(join(dir, ZIP)))}\n    size: ${zip.length}\n`;
  };
  const check = () => ui.evaluate(() => (window as any).api.checkForUpdates());
  const state = (): Promise<UpdateState> => ui.evaluate(() => (window as any).api.getUpdateState());
  /** 等检查结束（自动检查可能正在进行） */
  const settled = async () => {
    await expect.poll(async () => (await state()).status, { timeout: 30_000 }).not.toMatch(/checking|downloading/);
    return state();
  };

  it('没有更新的版本：已是最新', async () => {
    await setFeed('0.0.1');
    await check();
    // 当前版本即本仓库 package.json 的版本（每次发版都会变）
    const { version } = JSON.parse(await readFile(join(process.cwd(), 'package.json'), 'utf8')) as { version: string };
    expect(await settled()).toMatchObject({ mode: 'auto', current: version, status: 'idle' });
    expect((await state()).checkedAt).toBeGreaterThan(0);
  });

  it('下载的更新包校验不通过：报错，不会装', async () => {
    await setFeed('9.9.9', 'bad==');
    await check();
    const s = await settled();
    expect(s.status).toBe('error');
    expect(s.error).toContain('校验不通过');
  });

  it('下载、校验、解压好后提示重启更新；重启后应用被换成新版本', async () => {
    await setFeed('9.9.9');
    await check();
    expect(await settled()).toMatchObject({ status: 'ready', version: '9.9.9', percent: 100 });
    expect(await versionOf(join(dataDir, 'updates', '9.9.9', 'app.app'))).toBe('9.9.9');
    const button = ui.getByRole('button', { name: /重启更新到 9\.9\.9/ });
    await button.waitFor();

    const exited = new Promise<void>((r) => app.process().once('exit', () => r()));
    await button.click();
    await exited;
    await expect.poll(() => versionOf(target).catch(() => ''), { timeout: 15_000 }).toBe('9.9.9');
  }, 60_000);
});
