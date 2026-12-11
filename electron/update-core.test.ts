import { execFile, spawn } from 'node:child_process';
import { mkdir, mkdtemp, readdir, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { describe, expect, it } from 'vitest';
import { isNewer, MAC_INSTALL_SCRIPT, macBundleOf, macZip, parseFeed } from './update-core';

const run = promisify(execFile);

const FEED = `version: 0.2.2
files:
  - url: snoopy-auto-mac-arm64.zip
    sha512: abc==
    size: 10
  - url: snoopy-auto-mac-x64.zip
    sha512: def==
  - url: snoopy-auto-mac-arm64.dmg
    sha512: ghi==
path: snoopy-auto-mac-arm64.zip
releaseDate: '2026-12-11T00:00:00.000Z'
`;

describe('版本信息', () => {
  it('解析 latest-mac.yml，按芯片取 zip', () => {
    const feed = parseFeed(FEED);
    expect(feed.version).toBe('0.2.2');
    expect(macZip(feed, 'arm64')).toEqual({ url: 'snoopy-auto-mac-arm64.zip', sha512: 'abc==', size: 10 });
    expect(macZip(feed, 'x64').sha512).toBe('def==');
    expect(() => macZip(feed, 'ppc')).toThrow('没有 ppc 芯片');
    expect(() => parseFeed('version: abc')).toThrow('版本号格式不对');
    expect(() => parseFeed('<html>')).toThrow('格式不对');
  });

  it('比较版本号', () => {
    expect(isNewer('0.2.2', '0.2.1')).toBe(true);
    expect(isNewer('0.10.0', '0.9.9')).toBe(true);
    expect(isNewer('1.0.0', '0.99.99')).toBe(true);
    expect(isNewer('0.2.1', '0.2.1')).toBe(false);
    expect(isNewer('0.2.0', '0.2.1')).toBe(false);
    expect(isNewer('0.3.0-beta.1', '0.2.9')).toBe(true);
  });

  it('应用在可替换的位置才能更新', () => {
    expect(macBundleOf('/Applications/snoopy-auto.app/Contents/MacOS/snoopy-auto')).toBe('/Applications/snoopy-auto.app');
    expect(() => macBundleOf('/Volumes/snoopy-auto/snoopy-auto.app/Contents/MacOS/snoopy-auto')).toThrow('拖到「应用程序」');
    expect(() => macBundleOf('/private/var/folders/x/AppTranslocation/1/d/snoopy-auto.app/Contents/MacOS/snoopy-auto')).toThrow('拖到「应用程序」');
    expect(() => macBundleOf('/usr/local/bin/electron')).toThrow('找不到');
  });
});

describe.runIf(process.platform !== 'win32')('Mac 替换脚本', () => {
  const setup = async () => {
    const dir = await mkdtemp(join(tmpdir(), 'snoopy-update-'));
    const script = join(dir, 'install.sh');
    await writeFile(script, MAC_INSTALL_SCRIPT);
    const old = join(dir, 'Apps', 'a.app');
    await mkdir(old, { recursive: true });
    await writeFile(join(old, 'v'), 'old');
    const fresh = join(dir, 'updates', 'a.app');
    await mkdir(fresh, { recursive: true });
    await writeFile(join(fresh, 'v'), 'new');
    return { dir, script, old, fresh };
  };
  /** 一个很快退出的进程，模拟正在退出的应用 */
  const exiting = () => spawn('sleep', ['0.5']).pid!;

  it('等应用退出后换上新版本，旧版本删掉', async () => {
    const { dir, script, old, fresh } = await setup();
    const started = Date.now();
    await run('/bin/sh', [script, String(exiting()), old, fresh, '0']);
    expect(Date.now() - started).toBeGreaterThanOrEqual(400);
    expect(await readFile(join(old, 'v'), 'utf8')).toBe('new');
    expect(await readdir(join(dir, 'Apps'))).toEqual(['a.app']);
  });

  it('新版本不在了（换不上）：旧版本原样留着', async () => {
    const { dir, script, old } = await setup();
    await run('/bin/sh', [script, String(exiting()), old, join(dir, 'missing.app'), '0']);
    expect(await readFile(join(old, 'v'), 'utf8')).toBe('old');
    expect(await readdir(join(dir, 'Apps'))).toEqual(['a.app']);
  });
});
