/**
 * 主进程状态中枢：配置、浏览器会话、内嵌视图布局与流程执行器。IPC 层只做参数校验后转发到这里。
 */
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import { join, relative, isAbsolute } from 'node:path';
import { app, dialog, Notification, powerSaveBlocker, screen, session, shell, WebContentsView, type BrowserWindow } from 'electron';
import type { BrowserState, DataEntryView, DatasetInfo, LoadConfigResult, LogEntry, LogLevel, RunnerState, ViewArea, ViewZoom, WorkspaceState } from '../shared/ipc';
import type { ComponentStatuses, OverlayEvent, PickMode } from '../shared/overlay';
import { acceptedClientHints, clientHintHeaders, sendsClientHints, type BrowserIdentity } from '../shared/devices';
import { createDefaultConfig, type Account, type AppConfig, type UserScript } from '../shared/types';
import { interpolate, resolveAccount, variablesFor } from '../shared/variables';
import { DialogGuard } from './browser/dialogs';
import { OverlayController } from './browser/overlay';
import { ScriptHost } from './browser/scripts';
import { EmbeddedSession, launchChrome, type BrowserSession } from './browser/sessions';
import { ComputeHost } from './compute/host';
import { DatasetStore, toCsv } from './datasets';
import { KeepAliveTimer } from './keep-alive';
import { FlowRunner } from './runner/flow-runner';
import { RuntimeData } from './runtime-data';
import { Workspace } from './workspace';
import { dominantColor } from './runner/region-color';
import { findRegion, regionShot } from './runner/targets';
import { computeJob, describeResult } from './runner/steps';

export interface ControllerEvents {
  log(entry: LogEntry): void;
  runnerState(state: RunnerState): void;
  browserState(state: BrowserState): void;
  overlayEvent(e: OverlayEvent): void;
  componentStatus(s: ComponentStatuses): void;
  runtimeData(entries: DataEntryView[]): void;
  datasets(list: DatasetInfo[]): void;
}

const DATA_PUSH_MS = 200;

/** 内置浏览器的存储分区按方案隔离（登录状态、Cookie 互不影响） */
/** 内置浏览器的存储分区：按方案、账号隔离登录状态（未配置账号时沿用按方案的分区） */
const partitionFor = (schemeId: string, accountId: string | null) => (accountId ? `persist:snoopy-${schemeId}-${accountId}` : `persist:snoopy-${schemeId}`);

export class AppController {
  private config: AppConfig = createDefaultConfig();
  private session: BrowserSession | null = null;
  private overlay: OverlayController | null = null;
  private scripts: ScriptHost | null = null;
  private dialogs: DialogGuard | null = null;
  /** 运行数据：随浏览器打开创建、关闭清空 */
  runtimeData: RuntimeData | null = null;
  private dataPush: ReturnType<typeof setTimeout> | null = null;
  private recovering: Promise<void> | null = null;
  /** 运行期间阻止系统休眠 */
  private sleepBlocker: number | null = null;
  private view: WebContentsView | null = null;
  private viewArea: ViewArea | null = null;
  /** 启动后是否已按视口调整过窗口大小 */
  private windowFitted = false;
  /** 显示比例（界面偏好，不存入方案） */
  private viewZoom: ViewZoom = 'fit';
  /** 内置浏览器当前实际视口 */
  private viewSize: { width: number; height: number } | null = null;
  /** 内置浏览器各会话分区里，各来源用 Accept-CH 要求的高熵 Client Hints */
  private readonly acceptedHints = new WeakMap<Electron.Session, Map<string, Set<string>>>();
  readonly runner: FlowRunner;
  /** 会话保持：浏览器打开期间按配置定时执行 */
  readonly keepAlive = new KeepAliveTimer({
    getConfig: () => this.effectiveConfig(),
    getPage: () => this.session?.page ?? null,
    getScripts: () => this.scripts,
    getData: () => this.runtimeData,
    log: (level, message) => this.log(level, message),
  });
  private workspace: Workspace | null = null;
  /** 界面选择的账号（按方案记）；未选择时用配置中的 activeAccountId */
  private chosenAccount: { scheme: string; id: string } | null = null;
  /** 当前浏览器会话所属的账号（打开时确定，运行中自动换号会改变） */
  private sessionAccountId: string | null = null;
  private effective: { base: AppConfig; account: Account | null; cfg: AppConfig } | null = null;
  private datasetStore: DatasetStore | null = null;
  private datasetPush: ReturnType<typeof setTimeout> | null = null;
  /** 试运行中的计算脚本 */
  private tryAbort: AbortController | null = null;
  /** 计算脚本宿主（隐藏的沙箱进程，首次使用时创建）：流程与手动试运行各用一个，试运行时间长或被停止不影响流程 */
  private readonly computeHost = new ComputeHost(this.computeDeps());
  private readonly tryHost = new ComputeHost(this.computeDeps());
  private loadIssue: string | undefined;

  private get screenshotRoot(): string {
    return join(this.dataDir, 'screenshots');
  }

  /** 失败截图按方案分目录 */
  private get screenshotDir(): string {
    return join(this.screenshotRoot, this.workspace?.activeId ?? 'default');
  }

  private get ws(): Workspace {
    if (!this.workspace) throw new Error('配置尚未加载');
    return this.workspace;
  }

  constructor(
    private readonly win: BrowserWindow,
    readonly dataDir: string,
    private readonly events: ControllerEvents,
  ) {
    const ctl = this;
    this.runner = new FlowRunner({
      getSession: () => this.session,
      getScriptHost: () => this.scripts,
      getDialogs: () => this.dialogs,
      getData: () => this.runtimeData,
      recoverPage: (reason) => this.recoverPage(reason),
      getConfig: () => this.effectiveConfig(),
      getAccountId: () => this.account?.id ?? null,
      switchAccount: (id) => this.replaceSession(id),
      compute: (job, timeoutMs, signal) => this.computeHost.run({ ...job, account: this.account?.name ?? '' }, timeoutMs, signal),
      get screenshotDir() {
        return ctl.screenshotDir;
      },
      onLog: (e) => events.log(this.tagged(e)),
      notify: (title, body) => this.notify(title, body),
      onState: (s) => {
        events.runnerState(s);
        void this.overlay?.setLocked(s.status !== 'idle');
        this.blockSleep(s.status !== 'idle');
      },
    });
    win.on('resize', () => void this.layout());
  }

  log(level: LogEntry['level'], message: string): void {
    this.events.log(this.tagged({ time: Date.now(), level, message }));
  }

  /** 配置了账号时，日志加上当前账号前缀 */
  private tagged(e: LogEntry): LogEntry {
    const account = this.config.accounts.length ? this.account : null;
    return account ? { ...e, message: `[${account.name || '未命名账号'}] ${e.message}` } : e;
  }

  /**
   * 当前账号：浏览器开着时为会话所属账号（打开时还没有账号则为 null，沿用默认变量与按方案的登录状态），
   * 否则为界面选择的账号；没有配置账号时为 null
   */
  get account(): Account | null {
    if (this.session) return this.sessionAccountId ? resolveAccount(this.config.accounts, this.sessionAccountId) : null;
    const chosen = this.chosenAccount?.scheme === this.workspace?.activeId ? this.chosenAccount?.id : this.config.activeAccountId;
    return resolveAccount(this.config.accounts, chosen);
  }

  /** 按当前账号覆盖变量后的配置（执行器、标记层、会话保持用）；配置与账号不变时返回同一对象 */
  effectiveConfig(): AppConfig {
    const account = this.account;
    if (this.effective?.base !== this.config || this.effective.account !== account) {
      this.effective = { base: this.config, account, cfg: account ? { ...this.config, variables: variablesFor(this.config.variables, account) } : this.config };
    }
    return this.effective.cfg;
  }

  /**
   * 清除内置浏览器中当前方案（及当前账号）的网站数据：Cookie、本地存储、缓存等，登录状态会丢失。
   * 网站把错误状态存在本地（如缓存了失效的资源地址）导致页面打不开时使用；浏览器开着则清除后重新加载。
   */
  async clearBrowserData(): Promise<void> {
    if (this.runner.getState().status !== 'idle') throw new Error('流程运行中，不能清除浏览器数据');
    const account = this.account;
    const s = session.fromPartition(partitionFor(this.ws.activeId, account?.id ?? null));
    await s.clearStorageData();
    await s.clearCache();
    const scheme = this.ws.state().schemes.find((x) => x.id === this.ws.activeId)?.name ?? '';
    this.log('info', `已清除内置浏览器数据（方案「${scheme}」${account ? `、账号「${account.name || '未命名账号'}」` : ''}）：Cookie、本地存储与缓存`);
    if (this.view) this.view.webContents.reload();
  }

  /** 界面切换账号：浏览器开着则换成该账号的会话（运行中不可切换） */
  async switchAccount(id: string): Promise<void> {
    if (this.runner.getState().status !== 'idle') throw new Error('流程运行中，不能切换账号');
    const account = this.config.accounts.find((a) => a.id === id);
    if (!account) throw new Error('账号不存在');
    this.chosenAccount = { scheme: this.ws.activeId, id };
    if (this.session) await this.replaceSession(id);
    else this.emitBrowserState();
    this.log('info', `已切换到账号「${account.name || '未命名账号'}」`);
  }

  /** 合并推送运行数据变化到界面 */
  private pushRuntimeData(): void {
    if (this.dataPush) return;
    this.dataPush = setTimeout(() => {
      this.dataPush = null;
      this.events.runtimeData(this.runtimeData?.view() ?? []);
    }, DATA_PUSH_MS);
  }

  /** 当前方案的持久数据集（切换方案后指向新方案的目录） */
  get datasets(): DatasetStore {
    const dir = join(this.dataDir, 'datasets', this.workspace?.activeId ?? 'default');
    if (this.datasetStore?.dir !== dir) {
      this.datasetStore = new DatasetStore(dir, () => this.pushDatasets());
      this.pushDatasets();
    }
    return this.datasetStore;
  }

  /** 合并推送数据集变化到界面 */
  private pushDatasets(): void {
    if (this.datasetPush) return;
    this.datasetPush = setTimeout(() => {
      this.datasetPush = null;
      this.events.datasets(this.datasets.list());
    }, DATA_PUSH_MS);
  }

  async exportDataset(name: string): Promise<string | null> {
    const rows = this.datasets.rows(name, Number.MAX_SAFE_INTEGER);
    const r = await dialog.showSaveDialog(this.win, {
      title: '导出数据集',
      defaultPath: `${name}.csv`,
      filters: [{ name: 'CSV', extensions: ['csv'] }],
    });
    if (r.canceled || !r.filePath) return null;
    await writeFile(r.filePath, toCsv(rows));
    this.log('info', `已导出数据集「${name}」（${rows.length} 条）到 ${r.filePath}`);
    return r.filePath;
  }

  private blockSleep(on: boolean): void {
    if (on && this.sleepBlocker === null) this.sleepBlocker = powerSaveBlocker.start('prevent-app-suspension');
    if (!on && this.sleepBlocker !== null) {
      powerSaveBlocker.stop(this.sleepBlocker);
      this.sleepBlocker = null;
    }
  }

  // ───────────── 配置 ─────────────

  /** 首次调用时打开数据目录（必要时迁移旧配置）并加载当前方案；之后返回当前状态 */
  async loadConfig(): Promise<LoadConfigResult> {
    if (!this.workspace) {
      const opened = await Workspace.open(this.dataDir);
      this.workspace = opened.workspace;
      const r = await opened.workspace.load(opened.workspace.activeId);
      this.config = r.config;
      this.loadIssue = [opened.issue, r.issue].filter(Boolean).join('\n') || undefined;
      if (this.loadIssue) this.log('warn', this.loadIssue);
    }
    return { config: this.config, dataDir: this.dataDir, issue: this.loadIssue, workspace: this.ws.state() };
  }

  /**
   * 保存到当前方案。schemeId 为界面发起保存时所在的方案：已切换到别的方案则拒绝，
   * 避免切换前防抖中的旧保存写进新方案。
   */
  async saveConfig(input: unknown, schemeId?: string): Promise<AppConfig> {
    if (schemeId !== undefined && schemeId !== this.ws.activeId) throw new Error('方案已切换，已忽略对原方案的保存');
    const prev = this.config.browser;
    this.config = await this.ws.save(this.ws.activeId, input);
    const next = this.config.browser;
    if (this.session && (prev.pageMode !== next.pageMode || prev.viewport.width !== next.viewport.width || prev.viewport.height !== next.viewport.height || prev.responsive !== next.responsive)) {
      await this.layout();
    }
    void this.overlay?.sync();
    void this.scripts?.syncAuto(this.config.scripts);
    void this.dialogs?.sync();
    if (this.session) this.keepAlive.sync();
    return this.config;
  }

  // ───────────── 方案 ─────────────

  /** 切换方案：关闭浏览器（运行数据随之清空），原先开着则按新方案设置重新打开 */
  async switchScheme(id: string): Promise<LoadConfigResult> {
    if (this.runner.getState().status !== 'idle') throw new Error('流程运行中，不能切换方案');
    const ws = this.ws;
    const { config, issue } = await ws.load(id);
    const wasOpen = !!this.session;
    await this.closeBrowser();
    await ws.setActive(id);
    this.config = config;
    this.loadIssue = issue;
    this.log('info', `已切换到方案「${ws.meta(id).name}」`);
    if (issue) this.log('warn', issue);
    if (wasOpen) await this.openBrowser().catch((e) => this.log('error', `重新打开浏览器失败：${(e as Error).message}`));
    return { config, dataDir: this.dataDir, issue, workspace: ws.state() };
  }

  /** 新建方案并切换过去；copyFrom 为要复制的方案 id */
  async createScheme(name: string, copyFrom?: string): Promise<LoadConfigResult> {
    if (this.runner.getState().status !== 'idle') throw new Error('流程运行中，不能切换方案');
    const ws = this.ws;
    const base = copyFrom ? (await ws.load(copyFrom)).config : undefined;
    const meta = await ws.create(name, base);
    return this.switchScheme(meta.id);
  }

  async renameScheme(id: string, name: string): Promise<WorkspaceState> {
    await this.ws.rename(id, name);
    return this.ws.state();
  }

  async deleteScheme(id: string): Promise<WorkspaceState> {
    await this.ws.remove(id);
    return this.ws.state();
  }

  /** 选择文件导入为新方案（不切换）；取消返回 null */
  async importScheme(): Promise<WorkspaceState | null> {
    const r = await dialog.showOpenDialog(this.win, {
      title: '导入方案',
      filters: [{ name: '方案文件', extensions: ['json'] }],
      properties: ['openFile'],
    });
    const path = r.filePaths[0];
    if (r.canceled || !path) return null;
    const meta = await this.ws.importFrom(path);
    this.log('info', `已导入方案「${meta.name}」`);
    return this.ws.state();
  }

  /** 导出方案；方案中有已填写的密码类变量时询问是否包含。取消返回 null */
  async exportScheme(id: string): Promise<string | null> {
    const ws = this.ws;
    const { name } = ws.meta(id);
    const { config } = await ws.load(id);
    let includeSecrets = false;
    const secretIds = new Set(config.variables.filter((v) => v.kind === 'secret').map((v) => v.id));
    if (config.variables.some((v) => v.kind === 'secret' && v.value) || config.accounts.some((a) => Object.entries(a.values).some(([k, v]) => secretIds.has(k) && v))) {
      const answer = await dialog.showMessageBox(this.win, {
        type: 'question',
        message: '导出时是否包含密码类变量的值？',
        detail: '不包含时，导入后需重新填写这些密码。方案文件是明文 JSON。',
        buttons: ['不包含', '包含', '取消'],
        defaultId: 0,
        cancelId: 2,
      });
      if (answer.response === 2) return null;
      includeSecrets = answer.response === 1;
    }
    const r = await dialog.showSaveDialog(this.win, {
      title: '导出方案',
      defaultPath: `${name.replace(/[\\/:*?"<>|]/g, '_')}.snoopy.json`,
      filters: [{ name: '方案文件', extensions: ['json'] }],
    });
    if (r.canceled || !r.filePath) return null;
    await ws.exportTo(id, r.filePath, includeSecrets);
    this.log('info', `已导出方案「${name}」到 ${r.filePath}${includeSecrets ? '（含密码）' : ''}`);
    return r.filePath;
  }

  // ───────────── 浏览器 ─────────────

  browserState(): BrowserState {
    const page = this.session?.page;
    if (!page || page.isClosed()) return { open: false, accountId: this.account?.id };
    return {
      open: true,
      accountId: this.account?.id,
      kind: this.session!.kind,
      url: page.url(),
      scale: this.session instanceof EmbeddedSession ? this.session.pointerScale : undefined,
      viewport: this.session instanceof EmbeddedSession ? (this.viewSize ?? undefined) : undefined,
    };
  }

  private emitBrowserState(): void {
    this.events.browserState(this.browserState());
  }

  async openBrowser(): Promise<void> {
    if (this.runner.getState().status !== 'idle') throw new Error('流程运行中，不能切换浏览器');
    await this.closeBrowser();
    await this.startSession(this.account?.id ?? null);
  }

  /** 按账号打开会话并挂上页面级功能，打开起始网址 */
  private async startSession(accountId: string | null): Promise<void> {
    const settings = this.config.browser;
    this.sessionAccountId = accountId;
    this.runtimeData ??= new RuntimeData(() => this.pushRuntimeData());
    // 指纹噪声按方案与账号固定：同一账号每次打开结果一致，不同账号各不相同
    this.session =
      settings.kind === 'chrome' ? await launchChrome(settings, { seed: partitionFor(this.ws.activeId, accountId) }) : await this.openEmbedded(accountId);
    await this.attachPage(this.session);
    this.log('info', `浏览器已启动（${settings.kind === 'chrome' ? '外部 Chrome' : '内置浏览器'}，${settings.pageMode === 'h5' ? 'H5' : 'Web'} 模式，${settings.responsive && settings.kind === 'builtin' ? '自适应' : `${settings.viewport.width}×${settings.viewport.height}`}）`);
    this.emitBrowserState();
    this.keepAlive.sync();
    if (settings.url.trim()) await this.navigate(settings.url);
  }

  /**
   * 换成另一个账号的会话：关闭当前浏览器（不停止流程）、清空运行数据，用该账号的存储分区重新打开。
   * 运行中自动换号与空闲时手动切换共用；期间页面关闭事件不会触发“浏览器已关闭”。
   */
  private replaceSession(accountId: string): Promise<void> {
    const task = (async () => {
      const old = this.session;
      if (!old) throw new Error('浏览器未打开');
      this.keepAlive.stop();
      this.overlay?.dispose();
      this.overlay = null;
      this.scripts = null;
      this.dialogs = null;
      this.runtimeData?.clear();
      await old.close().catch(() => undefined);
      this.destroyView();
      await this.startSession(accountId);
    })();
    const done: Promise<void> = task.finally(() => {
      if (this.recovering === done) this.recovering = null;
    });
    this.recovering = done;
    return done;
  }

  /** 系统通知（可在设置中关闭；日志已另行记录） */
  private notify(title: string, body: string): void {
    if (!this.config.notifications || !Notification.isSupported()) return;
    new Notification({ title, body }).show();
  }

  /** 挂上页面级的标记层、脚本、对话框处理与事件监听（打开浏览器与崩溃恢复后各一次） */
  private async attachPage(session: BrowserSession): Promise<void> {
    this.overlay?.dispose();
    this.overlay = await OverlayController.attach(session, () => this.effectiveConfig(), {
      event: (e) => this.events.overlayEvent(e),
      status: (s) => this.events.componentStatus(s),
    });
    await this.overlay.setLocked(this.runner.getState().status !== 'idle');

    const page = session.page;
    this.dialogs = await DialogGuard.attach(page, () => this.config.dialogs, (level, message) => this.log(level, message));
    this.scripts = await ScriptHost.attach(page, (level, message) => this.log(level, message), this.runtimeData, () => this.datasets, this.account?.name ?? '');
    await this.scripts.syncAuto(this.config.scripts);

    page.on('framenavigated', (f) => {
      if (f === page.mainFrame()) this.emitBrowserState();
    });
    page.on('crash', () => {
      // 运行中由执行器发起恢复并重跑本轮；空闲时直接恢复
      if (this.session?.page === page && this.runner.getState().status === 'idle') void this.recoverPage('页面崩溃').catch(() => undefined);
    });
    page.on('close', () => {
      // 外部 Chrome 窗口被用户关闭
      if (this.session?.page === page && !this.recovering) void this.closeBrowser();
    });
  }

  /** 页面崩溃或卡死后换上新页面并回到原网址；并发调用共用同一次恢复 */
  recoverPage(reason: string): Promise<void> {
    this.recovering ??= (async () => {
      const session = this.session;
      if (!session) throw new Error('浏览器未打开');
      const url = session.page.url();
      this.log('warn', `${reason}，正在恢复页面…`);
      if (!session.crashed) await session.kill();
      await session.recover(url);
      if (this.session !== session) return;
      await this.attachPage(session);
      this.log('info', `页面已恢复：${session.page.url()}`);
      this.emitBrowserState();
    })().finally(() => {
      this.recovering = null;
    });
    return this.recovering;
  }

  /**
   * 内置浏览器按身份发送 Client Hints（Electron 不会自动发送）。与 Chrome 一样：低熵的三项对安全来源的每个请求都发；
   * 页面主文档的响应用 Accept-CH 要过的高熵项，之后对该来源的请求才发（按会话分区记住，没有 Accept-CH 时沿用上次）。
   * 不处理 Critical-CH 的重发：带着要求的请求头重新请求第一次导航。
   */
  private setClientHints(view: WebContentsView, identity: BrowserIdentity): void {
    const s = view.webContents.session;
    if (!identity.userAgentMetadata) {
      s.webRequest.onBeforeSendHeaders(null);
      s.webRequest.onHeadersReceived(null);
      return;
    }
    let accepted = this.acceptedHints.get(s);
    if (!accepted) this.acceptedHints.set(s, (accepted = new Map()));
    const byOrigin = accepted;
    s.webRequest.onBeforeSendHeaders((d, cb) => {
      if (!sendsClientHints(d.url)) return cb({ requestHeaders: d.requestHeaders });
      cb({ requestHeaders: { ...d.requestHeaders, ...clientHintHeaders(identity, byOrigin.get(new URL(d.url).origin)) } });
    });
    s.webRequest.onHeadersReceived((d, cb) => {
      if (d.resourceType === 'mainFrame' && sendsClientHints(d.url)) {
        const header = Object.entries(d.responseHeaders ?? {}).find(([k]) => k.toLowerCase() === 'accept-ch')?.[1];
        if (header) byOrigin.set(new URL(d.url).origin, acceptedClientHints(header.join(',')));
      }
      cb({});
    });
  }

  private async openEmbedded(accountId: string | null): Promise<EmbeddedSession> {
    const view = new WebContentsView({
      // 关闭后台节流：窗口被遮挡或最小化时页面定时器照常运行，长时间循环才不会变慢超时
      webPreferences: { sandbox: true, contextIsolation: true, partition: partitionFor(this.ws.activeId, accountId), backgroundThrottling: false },
    });
    view.setBackgroundColor('#ffffff');
    // 离开页面确认（beforeunload）总是放行，否则会弹原生框卡住跳转
    view.webContents.on('will-prevent-unload', (e) => e.preventDefault());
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
        chromeVersion: process.versions.chrome,
        userAgent: view.webContents.getUserAgent().replace(/\s*Electron\/\S+/, '').replace(/\s*snoopy-auto\/\S+/, ''),
        seed: partitionFor(this.ws.activeId, accountId),
        view: {
          setClientHints: (identity) => this.setClientHints(view, identity),
          reload: () =>
            new Promise<void>((resolve) => {
              const wc = view.webContents;
              const done = () => {
                wc.off('did-finish-load', done);
                wc.off('did-fail-load', done);
                resolve();
              };
              wc.on('did-finish-load', done);
              wc.on('did-fail-load', done);
              wc.reload();
            }),
          forceCrash: () => view.webContents.forcefullyCrashRenderer(),
        },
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
    this.keepAlive.stop();
    this.session = null;
    this.sessionAccountId = null;
    this.overlay?.dispose();
    this.overlay = null;
    this.scripts = null;
    this.dialogs = null;
    this.runtimeData?.dispose();
    this.runtimeData = null;
    this.pushRuntimeData();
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
    const r = interpolate(rawUrl, this.effectiveConfig().variables);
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
  /** 手动执行脚本，返回脚本的返回值；计算脚本按 timeoutMs 限时，可用 stopScript() 中止 */
  async runScript(id: string, timeoutMs = 10_000): Promise<unknown> {
    const script = this.config.scripts.find((s) => s.id === id);
    if (!script) throw new Error('脚本不存在，请先保存');
    if (script.timing === 'compute' || script.timing === 'library') {
      this.tryAbort?.abort();
      const abort = (this.tryAbort = new AbortController());
      try {
        return await this.tryCompute(script, timeoutMs, abort.signal);
      } finally {
        if (this.tryAbort === abort) this.tryAbort = null;
      }
    }
    if (!this.scripts) throw new Error('请先打开浏览器');
    const result = await this.scripts.apply(script, 10_000);
    this.log('info', script.timing === 'beforeLoad' ? `已注入脚本「${script.name}」（当前页已执行，刷新或打开新页面也会生效）` : `脚本「${script.name}」执行完成${result === undefined ? '' : `，返回：${JSON.stringify(result)?.slice(0, 500)}`}`);
    return result;
  }

  private computeDeps() {
    return {
      getData: () => this.runtimeData,
      getDatasets: () => this.datasets,
      log: (level: LogLevel, message: string) => this.log(level, message),
    };
  }

  /** 中止正在试运行的计算脚本 */
  stopScript(): void {
    this.tryAbort?.abort();
  }

  /** 试运行计算脚本（用当前运行数据，浏览器未打开时为空）；库脚本只加载并列出导出项 */
  private async tryCompute(script: UserScript, timeoutMs: number, signal: AbortSignal): Promise<unknown> {
    const cfg = this.effectiveConfig();
    const name = script.name.trim();
    if (script.timing === 'library' && !name) throw new Error('库脚本需要名称，其他脚本用 lib(名称) 引用');
    const code = script.timing === 'library' ? `const m = lib(${JSON.stringify(name)}); return m && typeof m === 'object' ? Object.keys(m) : typeof m;` : script.code;
    const value = await this.tryHost.run({ ...computeJob({ config: cfg, data: this.runtimeData }, { name: script.name, code }), account: this.account?.name ?? '' }, timeoutMs, signal);
    if (script.timing === 'library') this.log('info', `库「${name}」可用，导出：${Array.isArray(value) ? value.join('、') || '（无）' : String(value)}`);
    else this.log('info', `计算脚本「${script.name}」${describeResult(value)}`);
    return value;
  }

  /** 应用退出：结束计算进程与浏览器 */
  async shutdown(): Promise<void> {
    this.computeHost.dispose();
    this.tryHost.dispose();
    await this.closeBrowser();
  }

  async sampleRegionColor(regionId: string): Promise<string> {
    const page = this.session?.page;
    if (!page) throw new Error('请先打开浏览器');
    const env = { page, config: this.effectiveConfig() };
    const shot = await regionShot(env, findRegion(env, regionId));
    if (!shot.ok) throw new Error(shot.reason);
    return dominantColor(shot.value);
  }

  async openLogDir(): Promise<void> {
    const dir = join(this.dataDir, 'logs');
    await mkdir(dir, { recursive: true });
    const err = await shell.openPath(dir);
    if (err) throw new Error(err);
  }

  async showFile(path: string): Promise<void> {
    const rel = relative(this.screenshotRoot, path);
    if (!rel || rel.startsWith('..') || isAbsolute(rel)) throw new Error('只能打开截图目录内的文件');
    shell.showItemInFolder(path);
  }

  /** 界面弹窗打开时隐藏原生页面视图（原生视图总在界面之上，会挡住弹窗） */
  setViewHidden(hidden: boolean): void {
    this.view?.setVisible(!hidden);
  }

  setViewZoom(zoom: ViewZoom): void {
    this.viewZoom = zoom;
    void this.layout();
  }

  setViewArea(area: ViewArea): void {
    this.viewArea = area;
    if (!this.windowFitted) {
      this.windowFitted = true;
      // 界面挂载即上报区域，可能早于配置加载完成
      void this.loadConfig()
        .then(() => this.fitWindowToViewport(area))
        .catch(() => undefined);
    }
    void this.layout();
  }

  /**
   * 启动后第一次拿到中央区域尺寸时：屏幕放得下就把窗口放大到能按 100% 显示当前视口。
   * 只放大、只调整一次（之后用户自己调整窗口不再干预）；最大化 / 全屏时不动。
   */
  private fitWindowToViewport(area: ViewArea): void {
    const win = this.win;
    if (win.isDestroyed() || win.isMaximized() || win.isFullScreen() || this.config.browser.responsive) return;
    const { width: vw, height: vh } = this.config.browser.viewport;
    const dw = Math.max(0, Math.ceil(vw - area.width));
    const dh = Math.max(0, Math.ceil(vh - area.height));
    if (!dw && !dh) return;
    const b = win.getBounds();
    const work = screen.getDisplayMatching(b).workArea;
    const width = Math.min(b.width + dw, work.width);
    const height = Math.min(b.height + dh, work.height);
    // 以原窗口中心向外扩，并收在工作区内
    const x = Math.max(work.x, Math.min(b.x - Math.round((width - b.width) / 2), work.x + work.width - width));
    const y = Math.max(work.y, Math.min(b.y - Math.round((height - b.height) / 2), work.y + work.height - height));
    win.setBounds({ x, y, width, height });
  }

  /**
   * 放置内置浏览器：自适应时视口等于中央区域、不缩放；否则按显示比例缩放后居中，
   * 超出区域时缩小到刚好放下（原生视图不能被区域裁剪，放大溢出会盖住两侧面板）。
   */
  private async layout(): Promise<void> {
    if (!this.view || !(this.session instanceof EmbeddedSession)) return;
    const [winW, winH] = this.win.getContentSize() as [number, number];
    const area = this.viewArea ?? { x: 0, y: 0, width: winW, height: winH };
    const settings = this.config.browser;
    const responsive = settings.responsive;
    const vw = responsive ? Math.max(1, Math.floor(area.width)) : settings.viewport.width;
    const vh = responsive ? Math.max(1, Math.floor(area.height)) : settings.viewport.height;
    const fit = Math.min(area.width / vw, area.height / vh);
    const scale = responsive ? 1 : Math.min(this.viewZoom === 'fit' ? 1 : this.viewZoom, fit);
    this.viewSize = { width: vw, height: vh };
    this.view.setBounds({
      x: Math.round(area.x + (area.width - vw * scale) / 2),
      y: Math.round(area.y + (area.height - vh * scale) / 2),
      width: Math.round(vw * scale),
      height: Math.round(vh * scale),
    });
    await this.session.emulate({ ...settings, viewport: { width: vw, height: vh } }, scale).catch((e) => this.log('warn', `视口模拟失败：${(e as Error).message}`));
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
