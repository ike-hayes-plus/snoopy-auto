/**
 * 主进程状态中枢：配置、浏览器会话、内嵌视图布局与流程执行器。IPC 层只做参数校验后转发到这里。
 */
import { readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { app, WebContentsView, type BrowserWindow } from 'electron';
import type { BrowserState, LoadConfigResult, LogEntry, RunnerState, ViewArea } from '../shared/ipc';
import type { ComponentStatuses, OverlayEvent, PickMode } from '../shared/overlay';
import { createDefaultConfig, type AppConfig } from '../shared/types';
import { interpolate } from '../shared/variables';
import { OverlayController } from './browser/overlay';
import { ScriptHost } from './browser/scripts';
import { EmbeddedSession, launchChrome, type BrowserSession } from './browser/sessions';
import { loadConfig, saveConfig } from './config-store';
import { FlowRunner } from './runner/flow-runner';

export interface ControllerEvents {
  log(entry: LogEntry): void;
  runnerState(state: RunnerState): void;
  browserState(state: BrowserState): void;
  overlayEvent(e: OverlayEvent): void;
  componentStatus(s: ComponentStatuses): void;
}

const TARGET_PARTITION = 'persist:snoopy-target';

export class AppController {
  private config: AppConfig = createDefaultConfig();
  private session: BrowserSession | null = null;
  private overlay: OverlayController | null = null;
  private scripts: ScriptHost | null = null;
  private view: WebContentsView | null = null;
  private viewArea: ViewArea | null = null;
  readonly runner: FlowRunner;

  constructor(
    private readonly win: BrowserWindow,
    readonly dataDir: string,
    private readonly events: ControllerEvents,
  ) {
    this.runner = new FlowRunner({
      getSession: () => this.session,
      getScriptHost: () => this.scripts,
      getConfig: () => this.config,
      screenshotDir: join(dataDir, 'screenshots'),
      onLog: (e) => events.log(e),
      onState: (s) => {
        events.runnerState(s);
        void this.overlay?.setLocked(s.status !== 'idle');
      },
    });
    win.on('resize', () => void this.layout());
  }

  log(level: LogEntry['level'], message: string): void {
    this.events.log({ time: Date.now(), level, message });
  }

  // ───────────── 配置 ─────────────

  async loadConfig(): Promise<LoadConfigResult> {
    const r = await loadConfig(this.dataDir);
    this.config = r.config;
    if (r.issue) this.log('warn', r.issue);
    return { config: r.config, dataDir: this.dataDir, issue: r.issue };
  }

  async saveConfig(input: unknown): Promise<AppConfig> {
    const prev = this.config.browser;
    this.config = await saveConfig(this.dataDir, input);
    const next = this.config.browser;
    if (this.session && (prev.pageMode !== next.pageMode || prev.viewport.width !== next.viewport.width || prev.viewport.height !== next.viewport.height)) {
      await this.layout();
    }
    void this.overlay?.sync();
    void this.scripts?.syncAuto(this.config.scripts);
    return this.config;
  }

  // ───────────── 浏览器 ─────────────

  browserState(): BrowserState {
    const page = this.session?.page;
    if (!page || page.isClosed()) return { open: false };
    return {
      open: true,
      kind: this.session!.kind,
      url: page.url(),
      scale: this.session instanceof EmbeddedSession ? this.session.pointerScale : undefined,
    };
  }

  private emitBrowserState(): void {
    this.events.browserState(this.browserState());
  }

  async openBrowser(): Promise<void> {
    if (this.runner.getState().status !== 'idle') throw new Error('流程运行中，不能切换浏览器');
    await this.closeBrowser();
    const settings = this.config.browser;
    this.session = settings.kind === 'chrome' ? await launchChrome(settings) : await this.openEmbedded();

    this.overlay = await OverlayController.attach(this.session, () => this.config, {
      event: (e) => this.events.overlayEvent(e),
      status: (s) => this.events.componentStatus(s),
    });

    this.scripts = await ScriptHost.attach(this.session.page, (level, message) => this.log(level, message));
    await this.scripts.syncAuto(this.config.scripts);

    const page = this.session.page;
    page.on('framenavigated', (f) => {
      if (f === page.mainFrame()) this.emitBrowserState();
    });
    page.on('close', () => {
      // 外部 Chrome 窗口被用户关闭
      if (this.session?.page === page) void this.closeBrowser();
    });
    this.log('info', `浏览器已启动（${settings.kind === 'chrome' ? '外部 Chrome' : '内置浏览器'}，${settings.pageMode === 'h5' ? 'H5' : 'Web'} 模式，${settings.viewport.width}×${settings.viewport.height}）`);
    this.emitBrowserState();
    if (settings.url.trim()) await this.navigate(settings.url);
  }

  private async openEmbedded(): Promise<EmbeddedSession> {
    const view = new WebContentsView({
      webPreferences: { sandbox: true, contextIsolation: true, partition: TARGET_PARTITION },
    });
    view.setBackgroundColor('#ffffff');
    // 被测页 window.open 时在同一视图中打开
    view.webContents.setWindowOpenHandler(({ url }) => {
      void this.session?.page.goto(url).catch(() => undefined);
      return { action: 'deny' };
    });
    this.win.contentView.addChildView(view);
    this.view = view;
    await view.webContents.loadURL('about:blank');

    try {
      const dbg = view.webContents.debugger;
      dbg.attach('1.3');
      const { targetInfo } = (await dbg.sendCommand('Target.getTargetInfo')) as { targetInfo: { targetId: string } };
      dbg.detach();

      const session = await EmbeddedSession.connect({
        targetId: targetInfo.targetId,
        cdpEndpoint: await devToolsEndpoint(),
        defaultUserAgent: view.webContents.getUserAgent().replace(/\s*Electron\/\S+/, '').replace(/\s*snoopy-auto\/\S+/, ''),
      });
      this.session = session;
      await this.layout();
      return session;
    } catch (e) {
      this.destroyView();
      throw e;
    }
  }

  async closeBrowser(): Promise<void> {
    const session = this.session;
    if (!session) return;
    if (this.runner.getState().status !== 'idle') await this.runner.stop();
    this.session = null;
    this.overlay?.dispose();
    this.overlay = null;
    this.scripts = null;
    await session.close().catch(() => undefined);
    this.destroyView();
    this.log('info', '浏览器已关闭');
    this.emitBrowserState();
  }

  private destroyView(): void {
    if (!this.view) return;
    this.win.contentView.removeChildView(this.view);
    this.view.webContents.close();
    this.view = null;
  }

  async navigate(rawUrl: string): Promise<void> {
    const page = this.session?.page;
    if (!page) throw new Error('浏览器未打开');
    const r = interpolate(rawUrl, this.config.variables);
    if (r.missing.length) throw new Error(`变量未定义：${r.missing.join('、')}`);
    await page.goto(r.text, { waitUntil: 'domcontentloaded' });
  }

  async setPickMode(mode: PickMode): Promise<void> {
    if (!this.overlay) throw new Error('请先打开浏览器');
    if (mode !== 'idle' && this.runner.getState().status !== 'idle') throw new Error('流程运行中，不能采集');
    await this.overlay.setMode(mode);
  }

  async setEditingRegion(id: string | null): Promise<void> {
    await this.overlay?.setEditingRegion(id);
  }

  /** 在当前页面执行一次脚本（脚本编辑器中的“试运行”） */
  async runScript(id: string): Promise<void> {
    const script = this.config.scripts.find((s) => s.id === id);
    if (!script) throw new Error('脚本不存在，请先保存');
    if (!this.scripts) throw new Error('请先打开浏览器');
    const result = await this.scripts.apply(script, 10_000);
    this.log('info', script.timing === 'beforeLoad' ? `已注入脚本「${script.name}」（当前页已执行，刷新或打开新页面也会生效）` : `脚本「${script.name}」执行完成${result === undefined ? '' : `，返回：${JSON.stringify(result)?.slice(0, 500)}`}`);
  }

  /** 界面弹窗打开时隐藏原生页面视图（原生视图总在界面之上，会挡住弹窗） */
  setViewHidden(hidden: boolean): void {
    this.view?.setVisible(!hidden);
  }

  setViewArea(area: ViewArea): void {
    this.viewArea = area;
    void this.layout();
  }

  /** 按视口尺寸等比缩放并居中放入中央区域 */
  private async layout(): Promise<void> {
    if (!this.view || !(this.session instanceof EmbeddedSession)) return;
    const [winW, winH] = this.win.getContentSize() as [number, number];
    const area = this.viewArea ?? { x: 0, y: 0, width: winW, height: winH };
    const { width: vw, height: vh } = this.config.browser.viewport;
    const scale = Math.min(area.width / vw, area.height / vh, 1);
    this.view.setBounds({
      x: Math.round(area.x + (area.width - vw * scale) / 2),
      y: Math.round(area.y + (area.height - vh * scale) / 2),
      width: Math.round(vw * scale),
      height: Math.round(vh * scale),
    });
    await this.session.emulate(this.config.browser, scale).catch((e) => this.log('warn', `视口模拟失败：${(e as Error).message}`));
    this.emitBrowserState();
  }
}

/** 读取本进程远程调试端口（启动参数 --remote-debugging-port=0 时由 Chromium 写入 DevToolsActivePort） */
async function devToolsEndpoint(): Promise<string> {
  const file = join(app.getPath('userData'), 'DevToolsActivePort');
  // 忽略上次运行残留的文件
  const startedAt = Date.now() - process.uptime() * 1000 - 2000;
  for (let i = 0; i < 50; i++) {
    try {
      if ((await stat(file)).mtimeMs < startedAt) throw new Error('stale');
      const port = (await readFile(file, 'utf8')).split('\n')[0]?.trim();
      if (port) return `http://127.0.0.1:${port}`;
    } catch {
      // 尚未写入
    }
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error('未能获取内置浏览器调试端口');
}
