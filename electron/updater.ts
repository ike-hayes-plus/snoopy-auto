/**
 * 自动更新。按安装方式分三种：
 * - Mac：读 latest-mac.yml，后台下载本机芯片的 zip，校验 sha512、解压并检查签名与版本；
 *   用户点“重启更新”或正常退出时，由一个脚本在应用退出后替换 .app（不依赖 Apple 证书，见 update-core.ts）。
 * - Windows 安装版：electron-updater 下载安装包，退出时静默安装。
 * - Windows 免安装版：只提示有新版本，点了打开下载页。
 * 开发版（未打包）不检查；<前缀>_UPDATE_URL 可指定版本信息的地址（测试用），<前缀>_UPDATE_APP 指定要替换的应用。
 */
import { spawn } from 'node:child_process';
import { chmodSync, createWriteStream, writeFileSync } from 'node:fs';
import { access, constants, mkdir, rm } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { Writable } from 'node:stream';
import { app, net, shell } from 'electron';
import type { AppUpdater } from 'electron-updater';
import { envVar, RELEASES_URL } from '../shared/brand';
import type { LogLevel, UpdateState } from '../shared/ipc';
import { t } from '../shared/i18n';
import { isNewer, MAC_INSTALL_SCRIPT, macBundleOf, macZip, parseFeed, sha512, unpackMacApp } from './update-core';

const FEED = (process.env[envVar('UPDATE_URL')] || `${RELEASES_URL}/latest/download`).replace(/\/+$/, '');
const FIRST_CHECK_MS = 15_000;
const CHECK_EVERY_MS = 6 * 3600_000;

type Kind = 'off' | 'mac' | 'nsis' | 'manual';

function kindOf(): Kind {
  if (!app.isPackaged && !process.env[envVar('UPDATE_URL')]) return 'off';
  if (process.platform === 'darwin') return 'mac';
  // 免安装版由 electron-builder 的启动器设置这个环境变量
  if (process.platform === 'win32' && !process.env.PORTABLE_EXECUTABLE_DIR) return 'nsis';
  return 'manual';
}

export class Updater {
  private readonly kind = kindOf();
  private state: UpdateState;
  private busy = false;
  /** Mac：解压好、等着换上去的新应用 */
  private macApp: string | null = null;
  private macInstalled = false;
  private nsisUpdater: AppUpdater | null = null;

  constructor(
    private readonly dataDir: string,
    private readonly emit: (s: UpdateState) => void,
    private readonly log: (level: LogLevel, message: string) => void,
  ) {
    this.state = { mode: this.kind === 'off' ? 'off' : this.kind === 'manual' ? 'manual' : 'auto', current: app.getVersion(), status: 'idle' };
  }

  get view(): UpdateState {
    return this.state;
  }

  /** 启动后稍等检查一次，之后定时检查；Mac 正常退出时装上已下载的新版本 */
  start(): void {
    if (this.kind === 'off') return;
    void rm(this.updatesDir, { recursive: true, force: true });
    setTimeout(() => void this.check(false), FIRST_CHECK_MS).unref();
    setInterval(() => void this.check(false), CHECK_EVERY_MS).unref();
    app.on('will-quit', () => {
      if (this.kind === 'mac' && this.macApp) this.installMacOnQuit(false);
    });
  }

  /** manual：用户点的“检查更新”，结果写日志；自动检查只在发现新版本或出错时写 */
  async check(manual: boolean): Promise<UpdateState> {
    if (this.kind === 'off' || this.busy) return this.state;
    this.busy = true;
    const keep = this.state.status === 'ready' ? this.state : null;
    if (!keep) this.set({ status: 'checking', version: undefined, percent: undefined, error: undefined });
    try {
      if (this.kind === 'nsis') await this.checkNsis(keep, manual);
      else await this.checkFeed(keep, manual);
    } catch (e) {
      const error = (e as Error).message;
      this.log('warn', t(`检查更新失败：${error}`, `Update check failed: ${error}`));
      // 已经下载好的新版本不受影响
      if (keep) this.set({ ...keep, checkedAt: Date.now() });
      else this.set({ status: 'error', error, percent: undefined, checkedAt: Date.now() });
    } finally {
      this.busy = false;
    }
    return this.state;
  }

  /** 重启并换成新版本 */
  async install(): Promise<void> {
    if (this.state.status !== 'ready') throw new Error(t('还没有下载好的新版本', 'No new version has been downloaded yet'));
    if (this.kind === 'nsis') return this.nsisUpdater!.quitAndInstall(true, true);
    await this.macTarget(); // 先确认能替换，不能就别退出
    this.installMacOnQuit(true);
    app.quit();
  }

  openDownloadPage(): Promise<void> {
    return shell.openExternal(this.state.version ? `${RELEASES_URL}/tag/v${this.state.version}` : `${RELEASES_URL}/latest`);
  }

  // ───────────── 内部 ─────────────

  private set(patch: Partial<UpdateState>): void {
    this.state = { ...this.state, ...patch };
    this.emit(this.state);
  }

  private get updatesDir(): string {
    return join(this.dataDir, 'updates');
  }

  private async checkFeed(keep: UpdateState | null, manual: boolean): Promise<void> {
    const res = await net.fetch(`${FEED}/${this.kind === 'mac' ? 'latest-mac.yml' : 'latest.yml'}`, { cache: 'no-store' });
    if (!res.ok) throw new Error(t(`获取版本信息失败（HTTP ${res.status}）`, `Failed to fetch version info (HTTP ${res.status})`));
    const feed = parseFeed(await res.text());
    const now = Date.now();
    if (!isNewer(feed.version, this.state.current)) {
      if (manual) this.log('info', t(`已是最新版本 ${this.state.current}`, `Already up to date (${this.state.current})`));
      return this.set({ status: 'idle', version: undefined, checkedAt: now });
    }
    if (keep?.version === feed.version) return this.set({ ...keep, checkedAt: now });
    if (this.kind === 'manual') {
      this.log('info', t(`发现新版本 ${feed.version}（当前 ${this.state.current}），请到下载页下载`, `New version ${feed.version} available (current ${this.state.current}); get it from the download page`));
      return this.set({ status: 'available', version: feed.version, checkedAt: now });
    }

    // Mac：下载、校验、解压
    const file = macZip(feed, process.arch);
    this.log('info', t(`发现新版本 ${feed.version}（当前 ${this.state.current}），开始下载`, `New version ${feed.version} available (current ${this.state.current}), downloading`));
    this.set({ status: 'downloading', version: feed.version, percent: 0, error: undefined, checkedAt: now });
    this.macApp = null;
    const dir = join(this.updatesDir, feed.version);
    await rm(dir, { recursive: true, force: true });
    await mkdir(dir, { recursive: true });
    const zip = join(dir, 'update.zip');
    await this.download(new URL(file.url, `${FEED}/`).href, zip, file.size);
    if ((await sha512(zip)) !== file.sha512) throw new Error(t('下载的更新包校验不通过（文件不完整或被改过），稍后会重新下载', 'The downloaded update failed verification (incomplete or modified); it will be downloaded again later'));
    this.macApp = await unpackMacApp(zip, dir, feed.version);
    await rm(zip, { force: true });
    this.log('info', t(`新版本 ${feed.version} 已下载，点“重启更新”或下次退出时安装`, `Version ${feed.version} downloaded; click "Restart to update" or it installs next time you quit`));
    this.set({ status: 'ready', percent: 100 });
  }

  private async download(url: string, file: string, size?: number): Promise<void> {
    const res = await net.fetch(url, { cache: 'no-store' });
    if (!res.ok || !res.body) throw new Error(t(`下载更新包失败（HTTP ${res.status}）`, `Failed to download the update (HTTP ${res.status})`));
    const total = Number(res.headers.get('content-length')) || size || 0;
    let got = 0;
    let shown = 0;
    const out = Writable.toWeb(createWriteStream(file));
    await res.body
      .pipeThrough(
        new TransformStream<Uint8Array, Uint8Array>({
          transform: (chunk, ctl) => {
            got += chunk.byteLength;
            const percent = total ? Math.min(99, Math.floor((got / total) * 100)) : 0;
            if (percent > shown) this.set({ percent: (shown = percent) });
            ctl.enqueue(chunk);
          },
        }),
      )
      .pipeTo(out);
  }

  /** 要替换的应用；放在不能替换的位置、没有写权限时说明原因 */
  private async macTarget(): Promise<string> {
    const target = process.env[envVar('UPDATE_APP')] || (app.isPackaged ? macBundleOf(process.execPath) : null);
    if (!target) throw new Error(t('开发版不能安装更新', "Development builds can't install updates"));
    try {
      await access(dirname(target), constants.W_OK);
    } catch {
      throw new Error(
        t(
          `没有权限替换 ${target}：请把应用放到「应用程序」文件夹，或用管理员账号登录后再更新`,
          `No permission to replace ${target}: move the app to the Applications folder, or log in with an administrator account and update again`,
        ),
      );
    }
    return target;
  }

  /** 应用退出后由脚本替换；relaunch 为换好后重新打开 */
  private installMacOnQuit(relaunch: boolean): void {
    if (this.macInstalled || !this.macApp) return;
    const target = process.env[envVar('UPDATE_APP')] || (app.isPackaged ? safe(() => macBundleOf(process.execPath)) : null);
    if (!target) return;
    this.macInstalled = true;
    const script = join(this.updatesDir, 'install.sh');
    // 退出阶段：同步写好脚本再启动（异步的写入可能来不及完成进程就结束了）
    try {
      writeFileSync(script, MAC_INSTALL_SCRIPT);
      chmodSync(script, 0o755);
      spawn('/bin/sh', [script, String(process.pid), target, this.macApp, relaunch ? '1' : '0'], { detached: true, stdio: 'ignore' }).unref();
    } catch (e) {
      this.macInstalled = false;
      this.log('error', t(`安装更新失败：${(e as Error).message}`, `Failed to install the update: ${(e as Error).message}`));
    }
  }

  private async checkNsis(keep: UpdateState | null, manual: boolean): Promise<void> {
    const u = await this.nsis();
    const r = await u.checkForUpdates();
    const now = Date.now();
    if (!r?.isUpdateAvailable) {
      if (manual) this.log('info', t(`已是最新版本 ${this.state.current}`, `Already up to date (${this.state.current})`));
      return this.set({ status: 'idle', version: undefined, checkedAt: now });
    }
    const version = r.updateInfo.version;
    if (keep?.version === version) return this.set({ ...keep, checkedAt: now });
    this.log('info', t(`发现新版本 ${version}（当前 ${this.state.current}），开始下载`, `New version ${version} available (current ${this.state.current}), downloading`));
    this.set({ status: 'downloading', version, percent: 0, error: undefined, checkedAt: now });
    await u.downloadUpdate();
    this.log('info', t(`新版本 ${version} 已下载，点“重启更新”或下次退出时安装`, `Version ${version} downloaded; click "Restart to update" or it installs next time you quit`));
    this.set({ status: 'ready', percent: 100 });
  }

  private async nsis(): Promise<AppUpdater> {
    if (this.nsisUpdater) return this.nsisUpdater;
    const m = await import('electron-updater');
    const u = ((m as unknown as { default?: typeof m }).default ?? m).autoUpdater;
    u.autoDownload = false;
    u.autoInstallOnAppQuit = true;
    u.logger = null;
    u.on('download-progress', (p: { percent: number }) => {
      const percent = Math.min(99, Math.floor(p.percent));
      if (percent > (this.state.percent ?? 0)) this.set({ percent });
    });
    return (this.nsisUpdater = u);
  }
}

const safe = <T>(fn: () => T): T | null => {
  try {
    return fn();
  } catch {
    return null;
  }
};
