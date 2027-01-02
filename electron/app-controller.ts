/**
 * 主进程状态中枢：配置、浏览器会话、内嵌视图布局与流程执行器。IPC 层只做参数校验后转发到这里。
 */
import { randomBytes } from 'node:crypto';
import { createHash } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { SecretBox } from '../core/secrets';
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import { basename, join, relative, isAbsolute } from 'node:path';
import { app, dialog, net, Notification, powerSaveBlocker, screen, session, shell, WebContentsView, BrowserWindow } from 'electron';
import { DATASET_SRC_FIELD, type BrowserState, type DataEntryView, type DatasetInfo, type LoadConfigResult, type LogEntry, type LogLevel, type RunnerState, type ViewArea, type ViewZoom, type WorkspaceState } from '../shared/ipc';
import { CompareItemSchema, compareView, GoResultSchema, hereOf, type Compare, type CompareItem, type CompareView, type GoInput, type GoResult, type Here } from '../shared/compare';
import { dashboardStats, type Dashboard, type DashboardQuery, type DashboardStats } from '../shared/dashboard';
import type { ResearchQuery, ResearchState, ResearchView } from '../shared/research';
import { datasetStats, type DatasetStats, type StatsQuery } from '../shared/dataset-stats';
import { fitPage } from '../shared/page-fit';
import { z } from 'zod';
import { blockingIssues, callTree, composeConfig, datasetOwners, packOf, refIn, researchOf, retargetPack, type Composition } from '../shared/packs';
import type { ComponentStatuses, OverlayEvent, PickMode } from '../shared/overlay';
import { acceptedClientHints, clientHintHeaders, sendsClientHints, type BrowserIdentity } from '../shared/devices';
import { activeProxy, proxyLabel, regionOf, resolveNetwork, type ExitInfo, type NetworkPlan, type ProxyConfig, type Region } from '../shared/network';
import { createDefaultConfig, NETWORK_DATA_KEY, type Account, type AppConfig, type PackInfo, type UserScript } from '../shared/types';
import { accountLabel, loginProblem } from '../shared/accounts';
import { interpolate, resolveAccount, variablesFor } from '../shared/variables';
import { DialogGuard } from '../core/browser/dialogs';
import { OverlayController } from '../core/browser/overlay';
import { PageBridge } from '../core/browser/page-bridge';
import { watchPages } from '../core/browser/page-watch';
import { runSelfCheck, summarize } from '../core/browser/self-check';
import { ScriptHost } from '../core/browser/scripts';
import { LoginState } from '../core/browser/login-state';
import { EmbeddedSession, launchChrome, WEBRTC_PROXY_ONLY, type BrowserSession, type Placement, type Rect } from '../core/browser/sessions';
import { checkExit } from '../core/browser/exit-check';
import { OcrEngine } from '../core/ocr';
import { ComputeHost } from './compute-host';
import { ReportHost } from './report-host';
import { AutoCompute } from '../core/compute/auto-compute';
import type { HighlightItem } from '../core/compute/host-calls';
import { DatasetRouter, MAX_DATASET_ROWS, toCsv, type Datasets } from '../core/datasets';
import { PackStore } from '../core/packs';
import { Notifier } from '../core/notifier';
import { Telegram, TelegramError } from '../core/telegram';
import { nextKeyboard, remoteKeyboard, TelegramRemote, type RemoteAction, type RemoteReply } from '../core/telegram-remote';
import { Analysis, type CollectPage, type ResearchPlan } from '../core/research/analysis';
import { syncRecords } from '../core/research/records';
import { ResearchStore } from '../core/research/store';
import { KeepAliveTimer } from '../core/keep-alive';
import { FlowRunner } from '../core/runner/flow-runner';
import { RuntimeData } from '../core/runtime-data';
import { readSchemeFile, Workspace } from '../core/workspace';
import { codeInScheme, describeChanges, keepPackSecrets, mergeOverLocal, type CodeSummary } from '../shared/scheme-file';
import { setLang, t, type Lang } from '../shared/i18n';
import { APP_NAME, envVar } from '../shared/brand';
import { getPath } from '../shared/data-match';
import { patched, type ConfigPatch } from '../shared/config-patch';
import { isGroup, scoreLines, scoreRangeLabel, type Next, type NotifySettings, type ScoreRange, type TelegramChat } from '../shared/notify';
import { dominantColor } from '../core/runner/region-color';
import { captureTemplate, clickInside, findRegion, regionShot } from '../core/runner/targets';
import { computeJob, describeResult } from '../core/runner/steps';

export interface ControllerEvents {
  log(entry: LogEntry): void;
  runnerState(state: RunnerState): void;
  browserState(state: BrowserState): void;
  overlayEvent(e: OverlayEvent): void;
  componentStatus(s: ComponentStatuses): void;
  runtimeData(entries: DataEntryView[]): void;
  datasets(list: DatasetInfo[]): void;
  research(s: ResearchState): void;
  packs(list: PackInfo[]): void;
  /** 脚本、手机改了配置：界面里的跟着改 */
  configPatched(patch: ConfigPatch): void;
  /** 在手机上清零了计分板 */
  boardReset(e: { account: string; at: number }): void;
}

const DATA_PUSH_MS = 200;
/** 在 Telegram 里点了停止，最多等这么久再回话 */
const REMOTE_STOP_MS = 20_000;
/** 对照表一次读多少条记录 */
const COMPARE_BATCH = 2000;
/** 包的更新检查：启动后稍等一次，之后每 6 小时 */
const FIRST_PACK_CHECK_MS = 20_000;
const PACK_CHECK_EVERY_MS = 6 * 3600_000;

/** 存储分区：按方案、账号隔离登录状态（未配置账号时沿用按方案的分区）。内置浏览器用它存网站数据，两种浏览器都按它记登录 */
const hostOf = (url: string) => {
  try {
    return new URL(url).host || url;
  } catch {
    return url;
  }
};
const partitionFor = (schemeId: string, accountId: string | null) => (accountId ? `persist:scheme-${schemeId}-${accountId}` : `persist:scheme-${schemeId}`);

export class AppController {
  /** 当前账号的登录状态，两种浏览器共用 */
  private login: LoginState | null = null;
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
  /** 界面浮层打开着：期间新开的页面（如在网络设置里重开浏览器）也先不显示 */
  /** 启动浏览器、检查出口期间的说明（优先于页面加载） */
  private busy = '';
  /** 内置浏览器的主框架正在加载的网址（空为没在加载） */
  private pageLoading = '';
  private viewArea: ViewArea | null = null;
  /** 启动后是否已按视口调整过窗口大小 */
  private windowFitted = false;
  /** 和外部 Chrome 并排时：并排前、并排后窗口的位置 */
  private tiled: { before: Rect; after: Rect } | null = null;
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
  private readonly telegram = new Telegram((url, init) => net.fetch(url, init), process.env[envVar('TELEGRAM_URL')] || undefined);
  readonly notifier = new Notifier({
    settings: () => this.workspace?.notify ?? null,
    live: () => ['running', 'paused'].includes(this.runner.getState().status) && !this.config.observeMode && !this.analysis.forceObserve,
    account: () => this.accountName,
    score: (minutes) => this.score(minutes),
    send: (s, text, next) => this.telegram.send(s.token, s.chatId, text, !s.remote ? undefined : next ? nextKeyboard(next) : remoteKeyboard()),
    hint: (why) => {
      const name = this.ws.notify.remote && this.scoreSpec()?.report.limits.find((n) => why.includes(n));
      const where = isGroup(this.ws.notify.chatId) ? t('回复这条消息', 'reply to this message with') : t('发', 'send');
      return name ? t(`要改上限就${where}：${name} 数字`, `To change the limit, ${where}: ${name} number`) : null;
    },
    retryable: (e) => e instanceof TelegramError && e.retry,
    log: (level, message) => this.log(level, message),
  });
  private readonly remote = new TelegramRemote({
    settings: () => this.workspace?.notify ?? null,
    telegram: this.telegram,
    act: (a) => this.remoteAction(a),
    help: () => this.remoteHelp(),
    log: (level, message) => this.log(level, message),
  });
  private readonly launchedAt = Date.now();
  private readonly boardSince = new Map<string, number>();
  private workspace: Workspace | null = null;
  /** 界面选择的账号（按方案记）；未选择时用配置中的 activeAccountId */
  private chosenAccount: { scheme: string; id: string } | null = null;
  /** 当前浏览器会话所属的账号（打开时确定，运行中自动换号会改变） */
  private sessionAccountId: string | null = null;
  private effective: { base: AppConfig; account: Account | null; cfg: AppConfig } | null = null;
  /** 包（打开数据目录时读入）与合成结果的缓存：方案配置与包都没变时是同一个对象 */
  private packStore: PackStore | null = null;
  private composed: { base: AppConfig; version: number; comp: Composition } | null = null;
  /** 当前会话的代理（应答代理认证用）与认证次数 */
  private proxy: ProxyConfig | null = null;
  /** 当前浏览器所用代理的名称（直连为空） */
  private proxyName = '';
  private proxyAuthTries = 0;
  /** 当前会话的出口检查结果 */
  private exit: ExitInfo | null = null;
  /** 持久数据集：按名称分发到方案或包的目录 */
  private readonly datasetRouter: DatasetRouter;
  private datasetPush: ReturnType<typeof setTimeout> | null = null;
  /** 试运行中的计算脚本 */
  private tryAbort: AbortController | null = null;
  /** 计算脚本宿主（隐藏的沙箱进程，首次使用时创建）：流程、手动试运行、随数据自动运行各用一个，互不影响 */
  private readonly computeHost = new ComputeHost(this.computeDeps());
  /** 文字识别：模型下载到数据目录的 ocr/ */
  private readonly ocr: OcrEngine;
  private readonly tryHost = new ComputeHost(this.computeDeps());
  private readonly autoHost = new ComputeHost(this.computeDeps());
  private readonly researchHost = new ComputeHost({ getData: () => null, getDatasets: () => null, log: (...e) => this.log(...e) });
  private readonly reportHost = new ReportHost();
  private researchSync: Promise<void> = Promise.resolve();
  /** 对照表：读过的记录留着，下次只读新增和改过的；version 为脚本与变量，变了全部重读 */
  private compared: { version: string; items: Map<string, { up: number; item: CompareItem | null }> } = { version: '', items: new Map() };
  private comparing: Promise<unknown> = Promise.resolve();
  private autoCompute: AutoCompute | null = null;
  private research: { key: string; store: ResearchStore } | null = null;
  /** 分析模式：在隐藏页面里收集，和流程同时进行 */
  /** 关浏览器时停下分析模式的进度：停完才能再开 */
  private analysisStop: Promise<void> = Promise.resolve();
  readonly analysis = new Analysis({
    plan: () => this.researchPlan(),
    store: () => this.researchStore(),
    main: () => {
      const { session, scripts } = this;
      return session && scripts && !this.recovering ? { run: (script, timeoutMs) => scripts.apply(script, timeoutMs), leave: async () => void (await session.page.goto('about:blank').catch(() => undefined)) } : null;
    },
    openBrowser: () => this.openBrowser(),
    openSide: () => this.openSide(),
    compute: (script, data, vars) => this.computeResearch(script, data, vars),
    runner: {
      status: () => this.runner.getState().status,
      start: () => {
        const cfg = this.effectiveConfig();
        const flow = cfg.flows.find((f) => f.id === cfg.activeFlowId) ?? cfg.flows[0];
        return flow ? this.runner.start(flow.id) : Promise.reject(new Error(t('方案里还没有流程', 'The scheme has no flows yet')));
      },
      stop: () => this.runner.stop(),
    },
    log: (...e) => this.log(...e),
    onState: (s) => {
      this.events.research(s);
      this.syncSleepBlock();
    },
  });
  private loadIssue: string | undefined;

  private get screenshotRoot(): string {
    return join(this.dataDir, 'screenshots');
  }

  /** 失败截图按方案分目录 */
  private get screenshotDir(): string {
    return join(this.screenshotRoot, this.workspace?.activeId ?? 'default');
  }

  private get ws(): Workspace {
    if (!this.workspace) throw new Error(t('配置尚未加载', 'Config not loaded yet'));
    return this.workspace;
  }

  constructor(
    private readonly win: BrowserWindow,
    readonly dataDir: string,
    private readonly events: ControllerEvents,
  ) {
    const ctl = this;
    void devToolsEndpoint().catch(() => undefined); // 趁文件还是自己写的，先读下来
    this.datasetRouter = new DatasetRouter(join(dataDir, 'datasets'), () => this.pushDatasets());
    this.ocr = new OcrEngine(join(dataDir, 'ocr'), (level, message) => this.log(level, message));
    this.runner = new FlowRunner({
      getSession: () => this.session,
      getScriptHost: () => this.scripts,
      getDialogs: () => this.dialogs,
      getData: () => this.runtimeData,
      recoverPage: (reason) => this.recoverPage(reason),
      getConfig: () => this.effectiveConfig(),
      validate: (flowId) => this.runProblem(flowId),
      getAccountId: () => this.account?.id ?? null,
      switchAccount: (id) => this.replaceSession(id),
      compute: (job, timeoutMs, signal) => this.computeHost.run({ ...job, account: this.accountName }, timeoutMs, signal),
      ocr: (png, mode) => this.ocr.read(png, mode),
      get screenshotDir() {
        return ctl.screenshotDir;
      },
      onLog: (e) => events.log(this.tagged(e)),
      forceObserve: () => this.analysis.forceObserve,
      notify: (title, body) => this.notify(title, body),
      onFault: (why) => this.notifier.halted('fault', why, this.runner.getState().status === 'paused' ? 'resume' : 'start'),
      onState: (s) => {
        events.runnerState(s);
        if (s.status === 'idle') void this.layout(); // 运行中锁住的页面高度，跑完再跟上窗口
        void this.overlay?.setLocked(s.status !== 'idle');
        this.syncSleepBlock();
      },
    });
    win.on('resize', () => void this.layout());
    // 内置浏览器的代理认证（外部 Chrome 由 Playwright 应答）：只应答当前会话的代理，账号密码不对时最多试 3 次
    app.on('login', (event, _wc, _details, authInfo, callback) => {
      const p = this.proxy;
      if (!authInfo.isProxy || !p?.username || authInfo.host !== p.host.replace(/^\[|\]$/g, '') || authInfo.port !== p.port) return;
      event.preventDefault();
      if (++this.proxyAuthTries > 3) return callback();
      callback(p.username, p.password);
    });
  }

  log(level: LogLevel, message: string, brief: LogEntry['brief'] = message): void {
    this.events.log(this.tagged({ time: Date.now(), level, message, brief }));
  }

  /** 配置了账号时，日志加上当前账号前缀 */
  private tagged(e: LogEntry): LogEntry {
    const account = this.config.accounts.length ? this.account : null;
    return account ? { ...e, message: `[${this.accountName}] ${e.message}` } : e;
  }

  /**
   * 当前账号：浏览器开着时为会话所属账号（打开时还没有账号则为 null，沿用默认变量与按方案的登录状态），
   * 否则为界面选择的账号；没有配置账号时为 null
   */
  get account(): Account | null {
    if (this.session) {
      // 没有账号时打开的浏览器，用的就是后来转成的第一个账号的登录状态
      return this.sessionAccountId ? resolveAccount(this.config.accounts, this.sessionAccountId) : (this.config.accounts.find((a) => a.schemeLogin) ?? null);
    }
    const chosen = this.chosenAccount?.scheme === this.workspace?.activeId ? this.chosenAccount?.id : this.config.activeAccountId;
    return resolveAccount(this.config.accounts, chosen);
  }

  /** 当前账号的显示名（日志、脚本里的 auto.account）；没有账号时为空 */
  private get accountName(): string {
    return accountLabel(this.account, this.config.variables);
  }

  /** 账号的存储分区；从没有账号的方案转来的第一个账号沿用方案原来的分区，不用重新登录 */
  private partition(accountId: string | null): string {
    const own = this.config.accounts.find((a) => a.id === accountId);
    return partitionFor(this.ws.activeId, own?.schemeLogin ? null : accountId);
  }

  /** 方案配置与引用的包合成的结果（不含账号覆盖）；方案配置与包都没变时返回同一对象 */
  composition(): Composition {
    const version = this.packStore?.version ?? -1;
    if (this.composed?.base !== this.config || this.composed.version !== version) {
      const comp = composeConfig(this.config, this.packStore?.list() ?? []);
      this.composed = { base: this.config, version, comp };
      this.datasetRouter.setRouting({
        schemeId: this.workspace?.activeId ?? 'default',
        owners: datasetOwners(comp.packs),
        packNames: new Map(comp.packs.map((p) => [p.pack.id, p.pack.name || p.pack.id])),
      });
    }
    return this.composed.comp;
  }

  /**
   * 运行时用到的配置（执行器、标记层、脚本、会话保持都用它）：合成包之后按当前账号覆盖变量；
   * 输入不变时返回同一对象（执行器靠对象引用判断配置有没有变）
   */
  effectiveConfig(): AppConfig {
    const base = this.composition().config;
    const account = this.account;
    if (this.effective?.base !== base || this.effective.account !== account) {
      // 合成后的账号带上了给同名包变量的值
      const own = base.accounts.find((a) => a.id === account?.id) ?? account;
      this.effective = { base, account, cfg: own ? { ...base, variables: variablesFor(base.variables, own) } : base };
    }
    return this.effective.cfg;
  }

  /** 运行前校验：调用关系（循环、层数）与本次会执行到的流程上的包问题；没问题返回 undefined */
  private runProblem(flowId: string): string | undefined {
    const tree = callTree(this.effectiveConfig(), flowId);
    if (tree.error) return tree.error;
    const blocking = blockingIssues(this.composition(), tree.flowIds);
    if (blocking.length) return t(`包的配置有问题：${blocking.map((i) => i.message).join('；')}`, `Pack configuration problems: ${blocking.map((i) => i.message).join('; ')}`);
    return loginProblem(this.effectiveConfig(), this.account, tree.flowIds);
  }

  /**
   * 清除当前方案（及当前账号）的网站数据：Cookie、本地存储、缓存等，登录状态会丢失；两种浏览器共用登录，一起清。
   * 网站把错误状态存在本地（如缓存了失效的资源地址）导致页面打不开时使用；浏览器开着则清除后重新加载。
   */
  async clearBrowserData(): Promise<void> {
    if (this.runner.getState().status !== 'idle') throw new Error(t('流程运行中，不能清除浏览器数据', "Can't clear browser data while a flow is running"));
    const account = this.account;
    const s = session.fromPartition(this.partition(account?.id ?? null));
    await s.clearStorageData();
    await s.clearCache();
    // 外部 Chrome 里的、跟着页面走的 sessionStorage，清分区数据清不到
    if (this.login) await this.login.clear();
    else await LoginState.remove(this.loginDir, this.partition(account?.id ?? null));
    const scheme = this.ws.state().schemes.find((x) => x.id === this.ws.activeId)?.name ?? '';
    this.log(
      'info',
      t(
        `已清除网站数据（方案「${scheme}」${account ? `、账号「${accountLabel(account, this.config.variables)}」` : ''}）：Cookie、本地存储与缓存`,
        `Cleared site data (scheme "${scheme}"${account ? `, account "${accountLabel(account, this.config.variables)}"` : ''}): cookies, local storage and cache`,
      ),
    );
    void this.session?.page.reload().catch(() => undefined);
  }

  /** 反检测自检：当前页面换成本机检测页（会离开当前页面） */
  async selfCheck(): Promise<void> {
    const session = this.session;
    if (!session) throw new Error(t('浏览器未打开', 'Browser is not open'));
    if (this.runner.getState().status !== 'idle') throw new Error(t('流程运行中，不能自检', "Can't run the self-check while a flow is running"));
    this.log('info', t(
        `反检测自检（反检测${this.config.browser.antiDetect ? '已开' : '未开'}）：正在打开检测页…`,
        `Anti-detection self-check (anti-detection ${this.config.browser.antiDetect ? 'on' : 'off'}): opening the check page…`,
      ));
    const rows = await runSelfCheck(session.page);
    this.log(rows.some((r) => r.ok === false) ? 'warn' : 'info', summarize(rows));
  }

  /** 界面切换账号：浏览器开着则换成该账号的会话（运行中不可切换） */
  async switchAccount(id: string): Promise<void> {
    if (this.runner.getState().status !== 'idle') throw new Error(t('流程运行中，不能切换账号', "Can't switch accounts while a flow is running"));
    const account = this.config.accounts.find((a) => a.id === id);
    if (!account) throw new Error(t('账号不存在', 'Account not found'));
    this.chosenAccount = { scheme: this.ws.activeId, id };
    if (this.session) await this.replaceSession(id);
    else this.emitBrowserState();
    this.log('info', t(`已切换到账号「${accountLabel(account, this.config.variables)}」`, `Switched to account "${accountLabel(account, this.config.variables)}"`));
  }

  /** 合并推送运行数据变化到界面 */
  private pushRuntimeData(): void {
    if (this.dataPush) return;
    this.dataPush = setTimeout(() => {
      this.dataPush = null;
      this.events.runtimeData(this.runtimeData?.view() ?? []);
    }, DATA_PUSH_MS);
  }

  /** 持久数据集：按名称分发到当前方案或被引用的包（路由随方案与包更新） */
  get datasets(): Datasets & { owner(name: string): string | null } {
    this.composition();
    return this.datasetRouter;
  }

  /** 数据集统计：每条记录附上来源方案名，可按它筛选、分组 */
  datasetStats(name: string, query: StatsQuery): DatasetStats {
    const names = new Map(this.ws.state().schemes.map((s) => [s.id, s.name]));
    const rows = this.datasets.rows(name, MAX_DATASET_ROWS).map((r) => ({ ...r.row, [DATASET_SRC_FIELD]: r.src ? (names.get(r.src) ?? r.src) : '' }));
    return datasetStats(rows, query);
  }

  dashboardStats(spec: Dashboard, query: DashboardQuery): DashboardStats {
    return dashboardStats(this.datasets.rows(spec.dataset, MAX_DATASET_ROWS).map((r) => r.row), spec, query);
  }

  private compareSpec(packId: string): { dataset: string; compare: Compare; script(id: string): UserScript } {
    const spec = this.composition().packs.find((u) => u.pack.id === packId)?.pack.panel?.dashboard;
    if (!spec?.compare) throw new Error(t('这个包没有声明对照表', 'This pack does not declare a comparison'));
    const scripts = this.effectiveConfig().scripts;
    return {
      dataset: spec.dataset,
      compare: spec.compare,
      script: (id) => {
        const s = scripts.find((x) => x.id === refIn(packId, id));
        if (!s) throw new Error(t(`对照表用的脚本不存在（${id}）`, `A script used by the comparison does not exist (${id})`));
        return s;
      },
    };
  }

  /** 对照表。一次一个：同时来的等前一个读完，就不用重复读 */
  compare(packId: string): Promise<CompareView> {
    const next = this.comparing.catch(() => undefined).then(async () => {
      const { dataset, compare, script } = this.compareSpec(packId);
      const job = computeJob({ config: this.effectiveConfig(), data: null, observing: () => true }, script(compare.read));
      const version = createHash('sha1').update(JSON.stringify([packId, dataset, compare.fields, job.code, job.libs, job.vars])).digest('hex');
      if (this.compared.version !== version) this.compared = { version, items: new Map() };
      const { items } = this.compared;
      const rows = this.datasets.rows(dataset, MAX_DATASET_ROWS);
      const todo = rows.filter((r) => items.get(r.id)?.up !== r.up);
      for (let i = 0; i < todo.length; i += COMPARE_BATCH) {
        const batch = todo.slice(i, i + COMPARE_BATCH);
        const given = batch.map((r) => ({ ...Object.fromEntries(compare.fields.map((f) => [f, r.row[f]])), id: r.id }));
        const read = z.array(CompareItemSchema.extend({ id: z.string() })).parse(await this.researchHost.run({ ...job, data: { rows: given }, account: '' }, 60_000));
        const by = new Map(read.map(({ id, ...item }) => [id, item]));
        for (const r of batch) items.set(r.id, { up: r.up, item: by.get(r.id) ?? null });
      }
      return compareView(rows.flatMap((r) => items.get(r.id)?.item ?? []));
    });
    this.comparing = next;
    return next;
  }

  compareHere(packId: string): Here | null {
    const { compare } = this.compareSpec(packId);
    return compare.current ? hereOf(compare, this.runtimeData?.get(compare.current.data)?.value) : null;
  }

  /** 对照表里去某个来源：由包的脚本记下要去哪，流程照着走；这里不启动流程 */
  async compareGo(packId: string, input: GoInput): Promise<GoResult> {
    const { compare, script } = this.compareSpec(packId);
    if (!compare.go) throw new Error(t('这个包没有声明这个按钮', 'This pack does not declare this button'));
    const cfg = this.effectiveConfig();
    const job = computeJob({ config: cfg, data: this.runtimeData, observing: () => cfg.observeMode }, script(compare.go.run));
    const running = this.runner.getState().status !== 'idle';
    return GoResultSchema.parse(await this.computeHost.run({ ...job, data: { ...job.data, input: { ...input, running } }, account: this.accountName }, 20_000));
  }

  /** 合并推送数据集变化到界面 */
  private pushDatasets(): void {
    if (this.datasetPush) return;
    this.datasetPush = setTimeout(() => {
      this.datasetPush = null;
      this.events.datasets(this.datasets.list());
      void this.syncResearch();
    }, DATA_PUSH_MS);
  }

  async exportDataset(name: string): Promise<string | null> {
    const rows = this.datasets.rows(name, Number.MAX_SAFE_INTEGER);
    const r = await dialog.showSaveDialog(this.win, {
      title: t('导出数据集', 'Export dataset'),
      defaultPath: `${name}.csv`,
      filters: [{ name: 'CSV', extensions: ['csv'] }],
    });
    if (r.canceled || !r.filePath) return null;
    await writeFile(r.filePath, toCsv(rows));
    this.log('info', t(`已导出数据集「${name}」（${rows.length} 条）到 ${r.filePath}`, `Exported dataset "${name}" (${rows.length} row${rows.length === 1 ? '' : 's'}) to ${r.filePath}`));
    return r.filePath;
  }

  // ───────────── 分析模式 ─────────────

  private researchPlan(): ResearchPlan {
    const cfg = this.effectiveConfig();
    const { packs } = this.composition();
    const spec = researchOf(packs);
    if (!spec) throw new Error(t('引用的包里没有声明分析模式', 'None of the referenced packs declares an analysis mode'));
    const script = (id: string) => {
      const s = cfg.scripts.find((x) => x.id === id);
      if (!s) throw new Error(t(`分析模式用的脚本不存在（${id || '未填'}）`, `A script used by analysis mode does not exist (${id || 'not set'})`));
      return s;
    };
    // 隐藏页面打开的就是入口框架里的那一页：去掉合成时加在前面的入口框架
    const inSide = <T extends { id: string; framePath: string[] }>(x: T): T => ({ ...x, framePath: x.framePath.slice(packs.find((u) => u.pack.id === packOf(x.id))?.framePath.length ?? 0) });
    const component = (id: string) => {
      const c = cfg.domComponents.find((x) => x.id === id);
      if (!c) throw new Error(t(`分析模式用的组件不存在（${id || '未填'}）`, `A component used by analysis mode does not exist (${id || 'not set'})`));
      return c;
    };
    const { when } = spec.details ?? {};
    const wantDetails = !when || cfg.variables.find((v) => v.name === when.name)?.value === when.value;
    const details = spec.details && wantDetails ? { read: script(spec.details.read), readSide: inSide(script(spec.details.read)), open: inSide(component(spec.details.open)) } : null;
    const score = script(spec.score);
    const wanted = (name: string) => spec.scoreVars.some((p) => (p.endsWith('*') ? name.startsWith(p.slice(0, -1)) : name === p));
    const { vars, libs } = computeJob({ config: cfg, data: null, observing: () => true }, score);
    const used = Object.fromEntries(Object.entries(vars).filter(([k]) => wanted(k)));
    const version = createHash('sha1').update(JSON.stringify([score.code, libs, used, spec.fields, spec.kinds])).digest('hex');
    return { spec, parse: script(spec.parse), link: script(spec.link), ready: inSide(script(spec.ready)), sweep: inSide(script(spec.sweep)), details, score, vars: used, version };
  }

  private researchFile(store: string): string {
    return join(this.dataDir, 'research', `${store}.db`);
  }

  private researchStore(): ResearchStore {
    const { store, fields, kinds } = this.researchPlan().spec;
    const key = JSON.stringify([store, fields, kinds]);
    if (this.research?.key !== key) {
      this.research?.store.close();
      this.research = { key, store: new ResearchStore(this.researchFile(store), fields, kinds) };
    }
    return this.research.store;
  }

  /** 自己的记录也进研究库；和分析模式开没开无关。数据集一有变化就同步，一次一批 */
  private syncResearch(): Promise<void> {
    return (this.researchSync = this.researchSync.then(async () => {
      try {
        const records = researchOf(this.composition().packs)?.records;
        if (!records) return;
        const script = this.effectiveConfig().scripts.find((s) => s.id === records.read);
        if (!script) throw new Error(t('读取记录的脚本不存在', 'The script that reads records does not exist'));
        const owner = this.datasets.owner(records.dataset);
        const key = `${owner ? `pack-${owner}` : this.ws.state().activeId}/${records.dataset}`;
        await syncRecords(this.researchStore(), key, this.datasets.rows(records.dataset, MAX_DATASET_ROWS), (rows) => this.computeResearch(script, { rows }, {}));
      } catch (e) {
        this.log('warn', t(`记录没能存进研究库：${(e as Error).message}`, `Records could not be saved to the research database: ${(e as Error).message}`));
      }
    }));
  }

  private computeResearch(script: UserScript, data: Record<string, unknown>, vars: Record<string, string>): Promise<unknown> {
    return this.researchHost.run({ ...computeJob({ config: this.effectiveConfig(), data: null, observing: () => true }, script), data, vars, account: '' }, 120_000);
  }

  async setResearch(on: boolean): Promise<void> {
    if (on) this.analysis.start();
    await this.ws.setAnalysis(on);
    if (!on) await this.analysis.stop();
  }

  /** 照用户最后的选择接着收集：应用启动后、浏览器关掉又打开后；不会自己运行流程。当前方案没有声明分析模式就不管 */
  async resumeResearch(): Promise<void> {
    await this.analysisStop;
    if (!this.ws.analysis || this.analysis.on || !researchOf(this.composition().packs)) return;
    try {
      this.analysis.start(true);
    } catch (e) {
      this.log('warn', t(`分析模式没能恢复：${(e as Error).message}`, `Couldn't resume analysis mode: ${(e as Error).message}`));
    }
  }

  /** 收集用的隐藏页面：只挂执行脚本要的通道，不注入包的页面脚本，免得它们把这个页面当成主页面、改写运行数据 */
  private async openSide(): Promise<CollectPage> {
    if (!this.session) throw new Error(t('请先打开浏览器', 'Open the browser first'));
    const side = await this.session.openSide();
    try {
      const { page } = side;
      const scripts = await ScriptHost.attach(page, await PageBridge.attach(page), (...e) => this.log(...e), null, () => null, this.accountName);
      await side.seal();
      return { page, run: (script, timeoutMs) => scripts.apply(script, timeoutMs), click: (target) => clickInside(page, target), close: () => side.close() };
    } catch (e) {
      await side.close();
      throw e;
    }
  }

  /** 用户运行流程：分析模式正用流程进页面时先停下它 */
  async runFlow(flowId: string): Promise<void> {
    await this.analysis.yieldToUser();
    void this.runner.start(flowId).catch(() => undefined);
  }

  async stepFlow(flowId: string): Promise<void> {
    await this.analysis.yieldToUser();
    await this.runner.step(flowId);
  }

  async researchView(query: ResearchQuery): Promise<ResearchView> {
    await this.syncResearch();
    const { spec, vars } = this.researchPlan();
    this.researchStore(); // 库和表先建好
    const scored = this.analysis.score().then(
      () => true,
      (e: Error) => (this.log('warn', t(`策略评分出错：${e.message}`, `Scoring failed: ${e.message}`)), false),
    );
    const stored = await this.reportHost.view({ file: this.researchFile(spec.store), fields: spec.fields, kinds: spec.kinds, query });
    const view: ResearchView = { ...stored, params: Object.entries(vars).map(([k, v]) => `${k}=${v}`).join('，') };
    // 先给出已经评过的，评完再让看板重新取
    void scored.then((ok) => ok && view.report.pending > 0 && this.events.research(this.analysis.view()));
    return view;
  }

  splitResearch(on: boolean): void {
    this.researchStore().setSplit(on);
  }

  async exportResearch(): Promise<string | null> {
    const store = this.researchStore();
    const r = await dialog.showSaveDialog(this.win, { title: t('导出研究数据', 'Export research data'), defaultPath: `${this.researchPlan().spec.store}.csv`, filters: [{ name: 'CSV', extensions: ['csv'] }] });
    if (r.canceled || !r.filePath) return null;
    const cell = (v: unknown) => (v === null ? '' : /[",\r\n]/.test(String(v)) ? `"${String(v).replaceAll('"', '""')}"` : String(v));
    const text = function* () {
      yield '\ufeff';
      for (const line of store.lines()) yield `${line.map(cell).join(',')}\n`;
    };
    await pipeline(Readable.from(text()), createWriteStream(r.filePath));
    this.log('info', t(`已导出研究数据到 ${r.filePath}`, `Exported research data to ${r.filePath}`));
    return r.filePath;
  }

  private syncSleepBlock(): void {
    this.blockSleep(this.analysis.on || this.runner.getState().status !== 'idle');
  }

  private blockSleep(on: boolean): void {
    if (on && this.sleepBlocker === null) this.sleepBlocker = powerSaveBlocker.start('prevent-app-suspension');
    if (!on && this.sleepBlocker !== null) {
      powerSaveBlocker.stop(this.sleepBlocker);
      this.sleepBlocker = null;
    }
  }

  // ───────────── 配置 ─────────────

  /** 首次调用时打开数据目录（必要时迁移旧配置）、读入包并加载当前方案；之后返回当前状态 */
  async loadConfig(): Promise<LoadConfigResult> {
    if (!this.workspace) {
      const opened = await Workspace.open(this.dataDir);
      const packs = await PackStore.open(
        this.dataDir,
        () => this.packsChanged(),
        (message) => this.log('warn', message),
      );
      this.packStore = packs.store;
      this.workspace = opened.workspace;
      const r = await opened.workspace.load(opened.workspace.activeId);
      this.config = r.config;
      this.loadIssue = [opened.issue, ...packs.issues, r.issue].filter(Boolean).join('\n') || undefined;
      if (this.loadIssue) this.log('warn', this.loadIssue);
      const check = () => void this.checkPackUpdates(false).catch(() => undefined);
      setTimeout(check, FIRST_PACK_CHECK_MS).unref();
      setInterval(check, PACK_CHECK_EVERY_MS).unref();
      this.notifier.start();
      this.remote.sync();
    }
    return { config: this.config, dataDir: this.dataDir, issue: this.loadIssue, workspace: this.ws.state(), packs: this.packs.list() };
  }

  private get packs(): PackStore {
    if (!this.packStore) throw new Error(t('配置尚未加载', 'Config not loaded yet'));
    return this.packStore;
  }

  /** 有效配置变了（方案保存、包变化）：同步标记层、自动注入、对话框处理、会话保持 */
  private configChanged(): void {
    void this.overlay?.sync();
    void this.scripts?.syncAuto(this.effectiveConfig().scripts);
    void this.dialogs?.sync();
    if (this.session) this.keepAlive.sync();
  }

  private packsChanged(): void {
    this.events.packs(this.packs.list());
    this.configChanged();
    this.pushDatasets();
  }

  // ───────────── 语言 ─────────────

  /** 切换界面语言：存进设置，主进程之后的输出改用新语言；界面随后重新载入 */
  async setLanguage(language: Lang): Promise<void> {
    await this.ws.setLanguage(language);
    setLang(language);
  }

  // ───────────── 手机通知 ─────────────

  getNotify(): NotifySettings {
    return this.ws.notify;
  }

  async setNotify(s: NotifySettings): Promise<void> {
    await this.ws.setNotify(s);
    this.remote.sync();
  }

  testNotify(): Promise<void> {
    return this.notifier.test(this.ws.notify);
  }

  telegramChats(token: string): Promise<TelegramChat[]> {
    return this.remote.chats(token);
  }

  /** 在 Telegram 里点的操作，和界面上的按钮一样；返回要回的话 */
  private async remoteAction(a: RemoteAction): Promise<RemoteReply> {
    const { notifier, runner } = this;
    const say = (title: string, lines: string[] = []) => ({ text: notifier.message(title, lines) });
    const status = this.analysis.forceObserve ? 'idle' : runner.getState().status;
    const mode = () => (this.config.observeMode ? t('观察模式，不真的下注', 'observe mode, no real bets') : t('实盘', 'real run'));
    const error = runner.getState().error;
    const now = { idle: t('没有在运行', 'Not running'), running: t(`运行中，${mode()}`, `Running, ${mode()}`), paused: t(`暂停中${error ? `：${error}` : ''}`, `Paused${error ? `: ${error}` : ''}`), stopping: t('正在停止', 'Stopping') }[status];
    switch (a.do) {
      case 'status': {
        const span = this.spanOf(a.range);
        const from = new Date(span.since).toTimeString().slice(0, 5);
        const label = scoreRangeLabel(a.range) + (a.range === 'board' ? t(`（${from} 起）`, ` (since ${from})`) : '');
        return say(t('实盘成绩', 'Real results'), [now, ...(this.scoreOf([{ label, ...span }]) ?? [t('当前方案没有成绩可看', 'The current scheme has no results')])]);
      }
      case 'stop':
        if (status === 'idle') return say(now);
        await Promise.race([runner.stop(), new Promise((r) => setTimeout(r, REMOTE_STOP_MS))]);
        return runner.getState().status === 'idle' ? say(t('已停止', 'Stopped'), notifier.score()) : say(t('正在停止', 'Stopping'), [t('手头这一步还没做完，过一会儿点「查成绩」看停了没有', 'The current step is still finishing; tap "Results" in a moment to check')]);
      case 'start':
        return status === 'idle' ? say(t('已启动', 'Started'), [await this.remoteStart(), mode()].filter(Boolean)) : say(now);
      case 'next':
        return this.remoteNext(a.next, status, now, mode);
      case 'set':
        return this.remoteLimit(a.name, a.value);
    }
  }

  /** 浏览器没开就先开，再跑当前流程；返回流程名 */
  private async remoteStart(): Promise<string> {
    const { flows, activeFlowId } = this.effectiveConfig();
    const flow = flows.find((f) => f.id === activeFlowId) ?? flows[0];
    if (!flow) throw new Error(t('方案里还没有流程', 'The scheme has no flows yet'));
    if (!this.session) await this.openBrowser();
    await this.runFlow(flow.id);
    return t(`流程「${flow.name || flow.id}」`, `Flow "${flow.name || flow.id}"`);
  }

  /** 停了以后继续：现在用不着的直接说明，用得着的先问 */
  private remoteNext(next: Next, status: RunnerState['status'], now: string, mode: () => string): RemoteReply {
    const ask = (title: string, lines: string[], run: () => Promise<string[]>): RemoteReply => ({ text: this.notifier.message(title, lines), confirm: async () => this.notifier.message(t('好了', 'Done'), await run()) });
    const idle = status === 'idle' ? [t('流程没有在运行，还要点「启动」', 'The flow is not running; tap Start as well')] : [];
    const no = (why: string) => ({ text: this.notifier.message(why, []) });
    if (next === 'start') return status === 'idle' ? ask(t('启动流程？', 'Start the flow?'), [mode()], async () => [await this.remoteStart(), mode()]) : no(now);
    if (next === 'live') {
      if (!this.config.observeMode) return no(t('现在就是实盘', 'Already running for real'));
      return ask(t('关掉观察，继续实盘？', 'Turn observe off and bet for real?'), this.notifier.score(), async () => {
        await this.patchConfig({ observeMode: false });
        return [t('从下一局起真的下注', 'Real bets start with the next decision'), ...idle];
      });
    }
    if (next === 'resume') {
      if (status !== 'paused') return no(now);
      return ask(t('解除暂停？', 'Resume?'), [now, mode()], async () => (this.runner.resume(), [t('已解除，接着执行', 'Resumed')]));
    }
    return ask(t('计分板清零，重开一场？', 'Reset the scoreboard and start a new session?'), [t('记录不删，本场的亏损和净输从现在重新算', 'Nothing is deleted; session limits count from now')], async () => {
      await this.resetBoard();
      return [t('已清零，从现在重新算', 'Reset; counting from now'), ...idle];
    });
  }

  /** 在手机上清零计分板：和界面上的「清零」一样，界面跟着从现在算 */
  private async resetBoard(): Promise<void> {
    const found = this.scoreSpec();
    if (!found) throw new Error(t('当前方案没有计分板', 'The current scheme has no scoreboard'));
    const at = Date.now();
    if (found.spec.onReset) await this.runScript(refIn(found.packId, found.spec.onReset));
    this.setBoardSince(this.accountName, at);
    this.events.boardReset({ account: this.accountName, at });
  }

  /** 改一个上限：先说从多少改到多少、已经输赢多少 */
  private remoteLimit(name: string, value: number): RemoteReply {
    const names = this.scoreSpec()?.report.limits ?? [];
    const declared = this.composition().config.variables.find((v) => v.name.trim() === name);
    if (!names.includes(name) || !declared) return { text: this.remoteHelp() };
    const own = this.config.variables.find((v) => v.name.trim() === name);
    if (own?.perAccount) throw new Error(t(`「${name}」是各账号分别设的，请在应用里改`, `"${name}" is set per account; change it in the app`));
    if (!(value > 0)) throw new Error(t('要大于 0：0 是不设上限，只能在应用里改', 'Must be above 0: 0 means no limit and can only be set in the app'));
    const lines = this.scoreOf([{ label: scoreRangeLabel('today'), ...this.spanOf('today') }, { label: t('累计', 'All time'), since: 0 }]) ?? [];
    return {
      text: this.notifier.message(t(`「${name}」从 ${declared.value} 改成 ${value}？`, `Change "${name}" from ${declared.value} to ${value}?`), lines),
      confirm: async () => {
        await this.patchConfig({ variable: { ...(own ?? { ...declared, id: randomBytes(6).toString('hex'), perAccount: false }), value: String(value) } });
        this.log('info', t(`在 Telegram 里把「${name}」从 ${declared.value} 改成 ${value}`, `"${name}" changed from ${declared.value} to ${value} in Telegram`));
        return this.notifier.message(t('改好了', 'Changed'), [t(`「${name}」现在是 ${value}，从下一次决策起生效`, `"${name}" is now ${value}, effective from the next decision`)]);
      },
    };
  }

  private remoteHelp(): string {
    const vars = this.composition().config.variables;
    const limits = (this.scoreSpec()?.report.limits ?? []).flatMap((n) => vars.find((v) => v.name.trim() === n) ?? []);
    return [
      t('点下面的按钮：启动、停止、查成绩', 'Use the buttons below: Start, Stop, Results'),
      ...(limits.length ? [t(`改上限就发名称和数字，如“${limits[0]!.name} 20000”，会先问你再改。现在：`, `To change a limit, send its name and a number, e.g. "${limits[0]!.name} 20000"; you'll be asked first. Now:`), ...limits.map((v) => `${v.name} ${v.value}`)] : []),
    ].join('\n');
  }

  /** 当前账号真实执行的成绩：今天的，minutes 不为空时另加最近这些分钟的；没有声明 report 的看板返回 null */
  private score(minutes?: number): string[] | null {
    return this.scoreOf([
      { label: scoreRangeLabel('today'), ...this.spanOf('today') },
      ...(minutes ? [{ label: t(`近 ${minutes} 分钟`, `Last ${minutes} min`), since: Date.now() - minutes * 60_000 }] : []),
    ]);
  }

  private spanOf(range: ScoreRange): { since: number; until?: number } {
    const now = new Date();
    const midnight = (daysAgo: number) => new Date(now.getFullYear(), now.getMonth(), now.getDate() - daysAgo).getTime();
    if (range === 'yesterday') return { since: midnight(1), until: midnight(0) };
    if (range === 'board') return { since: this.boardSince.get(this.accountName) ?? this.launchedAt };
    return { since: range === '7d' ? now.getTime() - 7 * 86_400_000 : midnight(0) };
  }

  /** 界面上计分板从什么时候算起（按账号） */
  setBoardSince(account: string, since: number): void {
    this.boardSince.set(account, since);
  }

  /** 声明了 report 的看板，和它所在的包 */
  private scoreSpec() {
    for (const { pack } of this.composition().packs) {
      const spec = pack.panel?.dashboard;
      if (spec?.report) return { packId: pack.id, spec, report: spec.report };
    }
    return null;
  }

  private scoreOf(spans: { label: string; since: number; until?: number }[]): string[] | null {
    const found = this.scoreSpec();
    if (!found) return null;
    const { spec, report: { split, balance } } = found;
    return scoreLines(
      spec,
      spans.map(({ label, ...span }) => ({ label, stats: this.dashboardStats(spec, { split, ...span, account: this.accountName }) })),
      balance && getPath(this.runtimeData?.get(balance.data)?.value, balance.field),
    );
  }

  // ───────────── 包 ─────────────

  savePack(input: unknown): Promise<PackInfo> {
    return this.packs.save(input);
  }

  createPack(id: string, name: string): Promise<PackInfo> {
    return this.packs.create(id, name);
  }

  /** 从 git 仓库安装包；包里有代码时先确认来源可信，取消返回 null */
  async installPackFromGit(spec: string): Promise<PackInfo[] | null> {
    const list = await this.packs.installFromGit(spec, (packs) => this.confirmCode(codeInScheme(createDefaultConfig(), packs), 'git'));
    if (list?.length) {
      const names = list.map((i) => `「${i.pack.name || i.pack.id}」${i.pack.version}`).join('、');
      const namesEn = list.map((i) => `"${i.pack.name || i.pack.id}" ${i.pack.version}`).join(', ');
      this.log('info', t(`已从 ${list[0]!.source} 安装包${names}`, `Installed ${list.length === 1 ? 'pack' : 'packs'} ${namesEn} from ${list[0]!.source}`));
    }
    return list;
  }

  async updatePack(id: string): Promise<PackInfo> {
    this.requireIdle();
    const before = this.packs.get(id)?.pack.version;
    const { info, commits } = await this.packs.updateFromGit(id);
    this.events.packs(this.packs.list()); // “有更新”的标记去掉
    const name = info.pack.name || id;
    const what = commits.length ? t(`，改动 ${commits.length} 项：${commits.join('；')}`, `, ${commits.length} change${commits.length === 1 ? '' : 's'}: ${commits.join('; ')}`) : '';
    this.log('info', !commits.length
      ? t(`包「${name}」已是最新（${before}）`, `Pack "${name}" is already up to date (${before})`)
      : before === info.pack.version
        ? t(`包「${name}」已更新${what}`, `Updated pack "${name}"${what}`)
        : t(`包「${name}」已从 ${before} 更新到 ${info.pack.version}${what}`, `Updated pack "${name}" from ${before} to ${info.pack.version}${what}`));
    return info;
  }

  /** 检查从 git 安装的包有没有新提交（只取回记录，不改动包）。manual 为用户点的：没有更新也写日志 */
  async checkPackUpdates(manual: boolean): Promise<void> {
    const { found, errors } = await this.packs.checkUpdates();
    this.events.packs(this.packs.list());
    for (const f of found) {
      if (manual || f.fresh) this.log('info', t(`包 ${f.ids.join('、')} 有更新（${f.commits.length} 项改动），在「管理」里点“更新”装上`, `Update available for ${f.ids.join(', ')} (${f.commits.length} change${f.commits.length === 1 ? '' : 's'}); click "Update" in "Manage" to install`));
    }
    for (const e of errors) this.log('warn', t(`检查包更新失败：${e}`, `Pack update check failed: ${e}`));
    if (manual && !found.length && !errors.length) this.log('info', t('从 git 安装的包都是最新的', 'All packs installed from git are up to date'));
  }

  /**
   * 从 zip 文件导入包（单个包或集合）。包里有代码时先确认来源可信；本机已有同 id、内容不同的包时询问覆盖
   * （从 git 安装的不覆盖，要用“更新”）。取消返回 null
   */
  async importPacksFromZip(): Promise<PackInfo[] | null> {
    const r = await dialog.showOpenDialog(this.win, {
      title: t('从 zip 导入包', 'Import packs from zip'),
      filters: [{ name: t('包的压缩包', 'Pack zip file'), extensions: ['zip'] }],
      properties: ['openFile'],
    });
    const file = r.filePaths[0];
    if (r.canceled || !file) return null;
    const packs = await this.packs.readZip(file);
    const conflicts = this.packs.conflicts(packs);
    const fromGit = conflicts.filter((c) => c.source);
    if (fromGit.length) {
      const ids = fromGit.map((c) => c.pack.id);
      throw new Error(t(`本机的包 ${ids.join('、')} 是从 git 安装的：要换新版本请点“更新”；要改用 zip 里的，先删除本机的`, `Local pack${ids.length === 1 ? '' : 's'} ${ids.join(', ')} ${ids.length === 1 ? 'was' : 'were'} installed from git: click "Update" for a newer version, or delete ${ids.length === 1 ? 'it' : 'them'} first to use the zip's`));
    }
    if (!(await this.confirmCode(codeInScheme(createDefaultConfig(), packs), 'zip'))) return null;
    if (conflicts.length) {
      this.requireIdle();
      const next = new Map(packs.map((p) => [p.id, p]));
      const lines = conflicts.map((c) => `「${c.pack.name || c.pack.id}」${c.pack.version} → ${next.get(c.pack.id)!.version}`);
      const linesEn = conflicts.map((c) => `"${c.pack.name || c.pack.id}" ${c.pack.version} → ${next.get(c.pack.id)!.version}`);
      const answer = await dialog.showMessageBox(this.win, {
        type: 'question',
        message: t('本机已有这些包，换成压缩包里的？', 'These packs already exist on this computer. Replace them with the ones in the zip file?'),
        detail: t(`${lines.join('\n')}\n\n本机的旧版本改名保留在 packs 目录。`, `${linesEn.join('\n')}\n\nThe local old versions are renamed and kept in the packs folder.`),
        buttons: [t('覆盖', 'Replace'), t('取消', 'Cancel')],
        defaultId: 0,
        cancelId: 1,
      });
      if (answer.response === 1) return null;
    }
    if (conflicts.length) this.requireIdle();
    const before = new Map(conflicts.map((c) => [c.pack.id, c.pack.version]));
    for (const pack of packs) await this.packs.install(pack, true);
    const zh = packs.map((p) => `「${p.name || p.id}」${before.has(p.id) && before.get(p.id) !== p.version ? `${before.get(p.id)} → ` : ''}${p.version}`).join('、');
    const en = packs.map((p) => `"${p.name || p.id}" ${before.has(p.id) && before.get(p.id) !== p.version ? `${before.get(p.id)} → ` : ''}${p.version}`).join(', ');
    this.log('info', t(`已从 ${basename(file)} 导入包${zh}`, `Imported ${packs.length === 1 ? 'pack' : 'packs'} ${en} from ${basename(file)}`));
    for (const p of packs) {
      const missing = Object.keys(p.requires).filter((r) => !this.packs.get(r));
      if (missing.length) this.log('warn', t(`包「${p.name || p.id}」需要包 ${missing.join('、')}，本机还没有`, `Pack "${p.name || p.id}" requires ${missing.join(', ')}, which ${missing.length === 1 ? "isn't" : "aren't"} on this computer yet`));
    }
    return packs.map((p) => this.packs.get(p.id)!);
  }

  /** 把包连同它需要的包导出为 zip；取消返回 null */
  async exportPack(id: string): Promise<string | null> {
    const info = this.packs.get(id);
    if (!info) throw new Error(t(`包「${id}」不存在`, `Pack "${id}" does not exist`));
    const r = await dialog.showSaveDialog(this.win, {
      title: t('导出包', 'Export pack'),
      defaultPath: `${id}-${info.pack.version}.zip`,
      filters: [{ name: t('包的压缩包', 'Pack zip file'), extensions: ['zip'] }],
    });
    if (r.canceled || !r.filePath) return null;
    const { zip, ids } = this.packs.exportZip(id);
    await writeFile(r.filePath, zip);
    const deps = ids.slice(1);
    this.log('info', t(`已导出包「${info.pack.name || id}」${info.pack.version} 到 ${r.filePath}${deps.length ? `，带上它需要的包 ${deps.join('、')}` : ''}`, `Exported pack "${info.pack.name || id}" ${info.pack.version} to ${r.filePath}${deps.length ? `, with the pack${deps.length === 1 ? '' : 's'} it requires: ${deps.join(', ')}` : ''}`));
    return r.filePath;
  }

  async deletePack(id: string): Promise<void> {
    await this.packs.remove(id);
    this.log('info', t(`已删除包「${id}」（文件改名保留在 packs 目录）`, `Deleted pack "${id}" (the file was renamed and kept in the packs folder)`));
  }

  /**
   * 复制包；当前方案引用着原包时，改为引用副本（引用字段、账号覆盖、选中的流程一并改指副本）。
   * 返回改过的方案配置（没改为 null），界面据此更新
   */
  async copyPack(fromId: string, id: string, name?: string): Promise<AppConfig | null> {
    if (this.runner.getState().status !== 'idle') throw new Error(t('流程运行中，不能改包的引用', "Can't change pack references while a flow is running"));
    const info = await this.packs.copy(fromId, id, name);
    this.log('info', t(`已复制为本地包「${info.pack.name}」（${id}）`, `Copied as local pack "${info.pack.name}" (${id})`));
    if (!this.config.packs.some((p) => p.id === fromId)) return null;
    await this.saveConfig(retargetPack(this.config, fromId, id));
    this.log('info', t(`当前方案改为引用本地包「${info.pack.name}」`, `The current scheme now references local pack "${info.pack.name}"`));
    return this.config;
  }

  /**
   * 保存到当前方案。schemeId 为界面发起保存时所在的方案：已切换到别的方案则拒绝，
   * 避免切换前防抖中的旧保存写进新方案。
   */
  async saveConfig(input: unknown, schemeId?: string): Promise<AppConfig> {
    if (schemeId !== undefined && schemeId !== this.ws.activeId) throw new Error(t('方案已切换，已忽略对原方案的保存', 'The scheme was switched; the save to the previous scheme was ignored'));
    const prev = this.config.browser;
    const observed = this.config.observeMode;
    const account = this.account?.id;
    this.config = await this.ws.save(this.ws.activeId, input);
    this.logObserveChange(observed);
    const next = this.config.browser;
    if (this.session && (prev.pageMode !== next.pageMode || prev.viewport.width !== next.viewport.width || prev.viewport.height !== next.viewport.height || prev.responsive !== next.responsive || prev.fitHeight !== next.fitHeight)) {
      await this.layout();
    }
    if (this.account?.id !== account) this.emitBrowserState();
    this.configChanged();
    return this.config;
  }

  private logObserveChange(before: boolean): void {
    if (before === this.config.observeMode) return;
    this.log(
      'info',
      this.config.observeMode
        ? t('观察模式已开启，立即生效：受它控制的步骤不再执行', 'Observe mode is on, effective immediately: the steps it controls no longer run')
        : t('观察模式已关闭：从下一次决策起，受它控制的步骤会真实执行', 'Observe mode is off: from the next decision on, the steps it controls run for real'),
    );
  }

  /** 脚本打开观察模式 */
  private async observeOn(): Promise<void> {
    if (!this.config.observeMode) await this.patchConfig({ observeMode: true });
  }

  /** 不是在界面上改的：先在内存里生效，再存盘并通知界面（界面存的是整份配置，不通知会被它盖回去） */
  private async patchConfig(patch: ConfigPatch): Promise<void> {
    const observed = this.config.observeMode;
    this.config = patched(this.config, patch);
    this.logObserveChange(observed);
    this.events.configPatched(patch);
    await this.ws.save(this.ws.activeId, this.config);
    this.configChanged();
  }

  // ───────────── 方案 ─────────────

  /** 切换方案：关闭浏览器（运行数据随之清空），原先开着则按新方案设置重新打开 */
  async switchScheme(id: string): Promise<LoadConfigResult> {
    if (this.runner.getState().status !== 'idle') throw new Error(t('流程运行中，不能切换方案', "Can't switch schemes while a flow is running"));
    return this.activate(id, t(`已切换到方案「${this.ws.meta(id).name}」`, `Switched to scheme "${this.ws.meta(id).name}"`));
  }

  /** 载入方案并设为当前（方案文件刚换过时也用它重新载入）：浏览器原先开着就重新打开 */
  private async activate(id: string, done: string): Promise<LoadConfigResult> {
    const ws = this.ws;
    const { config, issue } = await ws.load(id);
    const wasOpen = !!this.session;
    await this.analysis.stop();
    await this.closeBrowser();
    await ws.setActive(id);
    this.config = config;
    this.loadIssue = issue;
    this.log('info', done);
    if (issue) this.log('warn', issue);
    if (wasOpen) await this.openBrowser().catch((e) => this.log('error', t(`重新打开浏览器失败：${(e as Error).message}`, `Failed to reopen the browser: ${(e as Error).message}`)));
    return { config, dataDir: this.dataDir, issue, workspace: ws.state() };
  }

  /** 新建方案并切换过去；copyFrom 为要复制的方案 id */
  async createScheme(name: string, copyFrom?: string): Promise<LoadConfigResult> {
    if (this.runner.getState().status !== 'idle') throw new Error(t('流程运行中，不能切换方案', "Can't switch schemes while a flow is running"));
    const ws = this.ws;
    const base = copyFrom ? (await ws.load(copyFrom)).config : undefined;
    const meta = await ws.create(name, base);
    return this.switchScheme(meta.id);
  }

  async renameScheme(id: string, name: string): Promise<WorkspaceState> {
    await this.ws.rename(id, name);
    return this.ws.state();
  }

  private get loginDir(): string {
    return join(this.dataDir, 'logins');
  }

  async deleteScheme(id: string): Promise<WorkspaceState> {
    await this.ws.remove(id);
    await LoginState.removeScheme(this.loginDir, partitionFor(id, null));
    return this.ws.state();
  }

  /**
   * 选择文件导入方案：有同名方案时问覆盖还是新增一份（新增不切换）。
   * 方案带的包：从 git 安装的一律用本机的，其余内容不同时问覆盖。要问的都问完才开始改；取消返回 null
   */
  async importScheme(): Promise<LoadConfigResult | null> {
    const r = await dialog.showOpenDialog(this.win, {
      title: t('导入方案', 'Import scheme'),
      filters: [{ name: t('方案文件', 'Scheme file'), extensions: ['json'] }],
      properties: ['openFile'],
    });
    const path = r.filePaths[0];
    if (r.canceled || !path) return null;
    const file = await readSchemeFile(path);
    const packs = file.packs.map((p) => {
      const mine = this.packs.get(p.id);
      return mine ? keepPackSecrets(mine.pack, p) : p;
    });
    if (!(await this.confirmCode(codeInScheme(file.config, packs), 'scheme'))) return null;

    const target = this.ws.findByName(file.name);
    let overwrite = false;
    if (target) {
      const local = (await this.ws.load(target.id)).config;
      const MAX = 12;
      const changes = describeChanges(local, mergeOverLocal(local, file.config));
      const lines = changes.length ? changes.slice(0, MAX).map((c) => `· ${c}`) : [t('· 没有变化，内容和本机的一样', '· Nothing; the content is the same')];
      if (changes.length > MAX) lines.push(t(`……共 ${changes.length} 处`, `… ${changes.length} changes in total`));
      const answer = await dialog.showMessageBox(this.win, {
        type: 'question',
        message: t(`本机已有方案「${target.name}」，覆盖它还是新增一份？`, `Scheme "${target.name}" already exists. Overwrite it or add a new one?`),
        detail: t(
          `覆盖会改这些：\n${lines.join('\n')}\n\n观察模式、登录状态、数据集保留本机的；文件里没有的密码沿用本机的。原方案另存一份在 schemes 目录。${target.id === this.ws.activeId && this.session ? '\n这是当前方案，浏览器会重新打开。' : ''}`,
          `Overwriting changes:\n${lines.join('\n')}\n\nObserve mode, login state and datasets stay as they are here; secrets missing from the file keep the local values. The old scheme is kept in the schemes folder.${target.id === this.ws.activeId && this.session ? '\nThis is the current scheme, so the browser will reopen.' : ''}`,
        ),
        buttons: [t('覆盖', 'Overwrite'), t('新增一份', 'Add as new'), t('取消', 'Cancel')],
        defaultId: 0,
        cancelId: 2,
      });
      if (answer.response === 2) return null;
      overwrite = answer.response === 0;
    }

    const conflicts = this.packs.conflicts(packs);
    const fromGit = conflicts.filter((c) => c.source).map((c) => c.pack.id);
    const others = conflicts.filter((c) => !c.source);
    let replace = false;
    if (others.length) {
      const answer = await dialog.showMessageBox(this.win, {
        type: 'question',
        message: t('本机已有同 id 的包，内容与方案文件里的不同', 'Packs with the same ID already exist on this computer, with different content from the scheme file'),
        detail: t(
          `${others.map((c) => `「${c.pack.name || c.pack.id}」（${c.pack.id}）`).join('\n')}\n\n包由所有方案共用，覆盖后引用它的其他方案也跟着变。\n覆盖：换成方案文件里的，本机的旧版本改名保留在 packs 目录。\n保留本机的：导入的方案用本机的包，运行结果可能与导出时不同。`,
          `${others.map((c) => `"${c.pack.name || c.pack.id}" (${c.pack.id})`).join('\n')}\n\nPacks are shared by all schemes, so overwriting also affects other schemes that use them.\nOverwrite: use the ones from the scheme file; the local old versions are renamed and kept in the packs folder.\nKeep local: the imported scheme uses the local packs, so results may differ from when it was exported.`,
        ),
        buttons: [t('覆盖', 'Overwrite'), t('保留本机的', 'Keep local'), t('取消', 'Cancel')],
        defaultId: 0,
        cancelId: 2,
      });
      if (answer.response === 2) return null;
      replace = answer.response === 0;
    }

    if (replace || (overwrite && target!.id === this.ws.activeId)) this.requireIdle();
    for (const pack of packs) await this.packs.install(pack, replace && !fromGit.includes(pack.id));
    const kept = replace ? fromGit : conflicts.map((c) => c.pack.id);
    const tail = `${packs.length ? t(`，带 ${packs.length} 个包`, ` with ${packs.length} pack${packs.length === 1 ? '' : 's'}`) : ''}${kept.length ? t(`（${kept.join('、')} 用的是本机的）`, ` (${kept.join(', ')} kept local)`) : ''}`;
    if (overwrite && target) {
      // 按写入这一刻的本机配置合并：询问期间观察模式等可能又改过
      await this.ws.overwrite(target.id, mergeOverLocal((await this.ws.load(target.id)).config, file.config));
      const done = t(`已用文件覆盖方案「${target.name}」${tail}`, `Overwrote scheme "${target.name}" from the file${tail}`);
      if (target.id === this.ws.activeId) await this.activate(target.id, done);
      else this.log('info', done);
    } else {
      const meta = await this.ws.importFrom(file);
      this.log('info', t(`已导入方案「${meta.name}」${tail}`, `Imported scheme "${meta.name}"${tail}`));
    }
    if (fromGit.length) {
      this.log('warn', t(`包 ${fromGit.join('、')} 是从 git 安装的，与方案文件里的不同，保留了本机的；要换新版本请在「管理」里点“更新”`, `Pack${fromGit.length === 1 ? '' : 's'} ${fromGit.join(', ')} installed from git differ from the scheme file; the local version was kept. Use "Update" in "Manage" for a newer version`));
    }
    return this.loadConfig();
  }

  /** 会换掉运行中内容的操作：流程运行时拒绝 */
  private requireIdle(): void {
    if (this.runner.getState().status !== 'idle') throw new Error(t('流程运行中，先停止再操作', 'A flow is running; stop it first'));
  }

  /** 导入的方案文件、安装的包里有会执行的代码、会上传本机文件时请用户确认来源可信；都没有直接通过 */
  private async confirmCode(code: CodeSummary, what: 'scheme' | 'git' | 'zip'): Promise<boolean> {
    const runs = code.scripts.length > 0 || code.expressions > 0;
    if (!runs && !code.uploads.length) return true;
    const MAX = 10;
    const scheme = what === 'scheme';
    const [from, fromEn] = { scheme: ['方案文件', 'The scheme file'], git: ['仓库里的包', 'The pack from the repository'], zip: ['压缩包里的包', 'The pack in the zip file'] }[what] as [string, string];
    const lines = code.scripts.slice(0, MAX).map((s) => `· ${s}`);
    if (code.scripts.length > MAX) lines.push(t(`……共 ${code.scripts.length} 个脚本`, `… ${code.scripts.length} scripts in total`));
    if (code.expressions) lines.push(t(`· 条件里的页面表达式 ${code.expressions} 处`, `· ${code.expressions} page expression${code.expressions === 1 ? '' : 's'} in conditions`));
    for (const f of code.uploads.slice(0, MAX)) lines.push(t(`· 会把你电脑上的文件传到网页：${f}`, `· uploads a file from your computer to the page: ${f}`));
    if (code.uploads.length > MAX) lines.push(t(`……共上传 ${code.uploads.length} 个文件`, `… ${code.uploads.length} files uploaded in total`));
    const answer = await dialog.showMessageBox(this.win, {
      type: 'warning',
      message: runs ? t(`${from}里有会执行的代码`, `${fromEn} contains code that will run`) : t(`${from}会上传你电脑上的文件`, `${fromEn} uploads files from your computer`),
      detail: t(
        `${lines.join('\n')}\n\n页面脚本和表达式在被测页面里运行，能读写页面、以你的登录身份发请求；计算脚本在后台运行。只${scheme ? '导入你信任来源的文件' : '安装你信任来源的包'}。`,
        `${lines.join('\n')}\n\nPage scripts and expressions run in the page under test: they can read and change the page and send requests as you, logged in. Compute scripts run in the background. Only ${scheme ? 'import files from sources you trust' : 'install packs from sources you trust'}.`,
      ),
      buttons: [scheme ? t('信任并导入', 'Trust and import') : t('信任并安装', 'Trust and install'), t('取消', 'Cancel')],
      defaultId: 1,
      cancelId: 1,
    });
    return answer.response === 0;
  }

  /** 导出方案；方案中有已填写的密码类变量时询问是否包含。取消返回 null */
  async exportScheme(id: string): Promise<string | null> {
    const ws = this.ws;
    const { name } = ws.meta(id);
    const { config } = await ws.load(id);
    let includeSecrets = false;
    const secretIds = new Set(config.variables.filter((v) => v.kind === 'secret').map((v) => v.id));
    if (
      config.variables.some((v) => v.kind === 'secret' && v.value) ||
      config.accounts.some((a) => Object.entries(a.values).some(([k, v]) => secretIds.has(k) && v)) ||
      config.browser.network.proxies.some((p) => p.password)
    ) {
      const answer = await dialog.showMessageBox(this.win, {
        type: 'question',
        message: t('导出时是否包含密码类变量的值和代理密码？', 'Include secret variable values and proxy passwords in the export?'),
        detail: t('不包含时，导入后需重新填写这些密码。方案文件是明文 JSON。', "If not included, these passwords must be filled in again after import. The scheme file is plain-text JSON."),
        buttons: [t('不包含', "Don't include"), t('包含', 'Include'), t('取消', 'Cancel')],
        defaultId: 0,
        cancelId: 2,
      });
      if (answer.response === 2) return null;
      includeSecrets = answer.response === 1;
    }
    const r = await dialog.showSaveDialog(this.win, {
      title: t('导出方案', 'Export scheme'),
      defaultPath: `${name.replace(/[\\/:*?"<>|]/g, '_')}.scheme.json`,
      filters: [{ name: t('方案文件', 'Scheme file'), extensions: ['json'] }],
    });
    if (r.canceled || !r.filePath) return null;
    const packs = config.packs.flatMap((ref) => {
      const info = this.packs.get(ref.id);
      return info ? [info.pack] : [];
    });
    await ws.exportTo(id, r.filePath, includeSecrets, packs);
    this.log(
      'info',
      t(
        `已导出方案「${name}」到 ${r.filePath}${packs.length ? `，带上包 ${packs.map((p) => p.id).join('、')}` : ''}${includeSecrets ? '（含密码）' : ''}`,
        `Exported scheme "${name}" to ${r.filePath}${packs.length ? `, with pack${packs.length === 1 ? '' : 's'} ${packs.map((p) => p.id).join(', ')}` : ''}${includeSecrets ? ' (passwords included)' : ''}`,
      ),
    );
    return r.filePath;
  }

  // ───────────── 浏览器 ─────────────

  browserState(): BrowserState {
    const page = this.session?.page;
    if (!page || page.isClosed()) return { open: false, accountId: this.account?.id, loading: this.busy || undefined };
    return {
      open: true,
      accountId: this.account?.id,
      kind: this.session!.kind,
      url: page.url(),
      scale: this.session instanceof EmbeddedSession ? this.session.pointerScale : undefined,
      viewport: this.session instanceof EmbeddedSession ? (this.viewSize ?? undefined) : undefined,
      canGoBack: this.canGoBack(),
      network: { proxy: this.proxy?.server ?? null, name: this.proxyName || undefined, exit: this.exit ?? undefined },
      loading: this.busy || (this.pageLoading ? t(`正在加载 ${hostOf(this.pageLoading)}…`, `Loading ${hostOf(this.pageLoading)}…`) : undefined),
    };
  }

  private emitBrowserState(): void {
    this.events.browserState(this.browserState());
  }

  async openBrowser(): Promise<void> {
    if (this.runner.getState().status !== 'idle') throw new Error(t('流程运行中，不能切换浏览器', "Can't switch browsers while a flow is running"));
    await this.closeBrowser();
    await this.startSession(this.account?.id ?? null);
    void this.resumeResearch(); // 不等它：关浏览器时停下的那次可能正等着这里
  }

  /**
   * 按账号打开会话并挂上页面级功能，打开起始网址。
   * 按网络设置配好代理与时区语言后打开；需要时先检查出口，失败或地区不符则关掉浏览器并报错，
   * 不会用错误的出口访问目标网站。
   */
  private async startSession(accountId: string | null): Promise<void> {
    try {
      await this.openSession(accountId);
    } finally {
      this.busy = '';
      this.emitBrowserState();
    }
  }

  private async openSession(accountId: string | null): Promise<void> {
    const settings = this.config.browser;
    const plan = resolveNetwork(settings.network);
    const profile = activeProxy(settings.network);
    this.sessionAccountId = accountId;
    const region = regionOf(plan, null);
    this.proxy = plan.proxy;
    this.proxyName = profile ? proxyLabel(profile) : '';
    this.proxyAuthTries = 0;
    this.exit = null;
    if (!this.runtimeData) {
      this.runtimeData = new RuntimeData(() => this.pushRuntimeData());
      this.runtimeData.onSet((key, { value }) => this.analysis.feed(key, value));
      this.autoCompute = new AutoCompute(this.runtimeData, {
        getConfig: () => this.effectiveConfig(),
        run: (job, timeoutMs) => this.autoHost.run({ ...job, account: this.accountName }, timeoutMs),
        log: (level, message) => this.log(level, message),
      });
    }
    this.busy = t('正在启动浏览器…', 'Starting the browser…');
    this.emitBrowserState();
    const partition = this.partition(accountId);
    if (settings.kind !== 'chrome') this.untile();
    // seed：指纹噪声按方案与账号固定，同一账号每次打开结果一致，不同账号各不相同
    this.session = settings.kind === 'chrome' ? await launchChrome(settings, { seed: partition, proxy: plan.proxy, region, place: this.besideChrome() }) : await this.openEmbedded(accountId, plan.proxy, region);
    this.login = await LoginState.open(this.loginDir, partition, await SecretBox.open(this.dataDir), this.session, (m) => this.log('warn', t(`登录状态没能保存或恢复：${m}`, `Couldn't save or restore the login state: ${m}`)));
    await this.attachPage(this.session);
    if (settings.kind === 'chrome') watchPages(this.session.page.context(), (level, message) => this.log(level, message));
    const size = settings.responsive && settings.kind === 'builtin' ? t('自适应', 'responsive') : `${settings.viewport.width}×${settings.viewport.height}`;
    this.log(
      'info',
      t(
        `浏览器已启动（${settings.kind === 'chrome' ? '外部 Chrome' : '内置浏览器'}，${settings.pageMode === 'h5' ? 'H5' : 'Web'} 模式，${size}${profile && plan.proxy ? `，代理「${this.proxyName}」${plan.proxy.server}` : '，直连'}）`,
        `Browser started (${settings.kind === 'chrome' ? 'external Chrome' : 'built-in browser'}, ${settings.pageMode === 'h5' ? 'H5' : 'Web'} mode, ${size}${profile && plan.proxy ? `, proxy "${this.proxyName}" ${plan.proxy.server}` : ', direct'})`,
      ),
    );
    this.emitBrowserState();
    if (plan.checkUrl) {
      try {
        await this.checkExit({ ...plan, checkUrl: plan.checkUrl });
      } catch (e) {
        await this.dropSession();
        throw e;
      }
    }
    this.keepAlive.sync();
    this.busy = '';
    if (settings.url.trim()) await this.navigate(settings.url);
  }

  /** 在页面里（经同一代理）访问查 IP 的地址，记下出口；地区不符或时区跟随出口却查不到时报错 */
  private async checkExit(plan: NetworkPlan & { checkUrl: string }): Promise<void> {
    this.busy = t(`正在检查出口 IP（经代理「${this.proxyName}」）…`, `Checking exit IP (via proxy "${this.proxyName}")…`);
    this.emitBrowserState();
    const exit = await checkExit(this.session!, plan);
    this.exit = exit;
    this.runtimeData?.set(NETWORK_DATA_KEY, { ok: true, proxy: plan.proxy?.server ?? null, ...exit, at: Date.now() });
    this.log(
      'info',
      t(
        `出口 IP ${exit.ip}（${exit.country || '未知地区'}${exit.timezone ? `，${exit.timezone}` : ''}）`,
        `Exit IP ${exit.ip} (${exit.country || 'unknown region'}${exit.timezone ? `, ${exit.timezone}` : ''})`,
      ),
    );
    this.emitBrowserState();
  }

  /**
   * 换成另一个账号的会话：关闭当前浏览器（不停止流程）、清空运行数据，用该账号的存储分区重新打开。
   * 运行中自动换号与空闲时手动切换共用；期间页面关闭事件不会触发“浏览器已关闭”。
   */
  private replaceSession(accountId: string): Promise<void> {
    const task = (async () => {
      const old = this.session;
      if (!old) throw new Error(t('浏览器未打开', 'Browser is not open'));
      this.keepAlive.stop();
      this.overlay?.dispose();
      this.overlay = null;
      this.scripts = null;
      this.dialogs = null;
      this.runtimeData?.clear();
      await this.analysis.closePage();
      await this.closeLogin();
      await old.close().catch(() => undefined);
      this.destroyView();
      try {
        await this.startSession(accountId);
      } catch (e) {
        // 没打开成功（如出口检查不通过）：不留下已关闭的旧会话
        await this.dropSession();
        throw e;
      }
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
    const page = session.page;
    await this.login?.attach(session);
    const bridge = await PageBridge.attach(page);
    this.overlay = await OverlayController.attach(session, bridge, () => this.effectiveConfig(), {
      event: (e) => this.events.overlayEvent(e),
      status: (s) => this.events.componentStatus(s),
    });
    await this.overlay.setLocked(this.runner.getState().status !== 'idle');

    this.dialogs = await DialogGuard.attach(page, bridge, () => this.config.dialogs, (level, message) => this.log(level, message));
    this.scripts = await ScriptHost.attach(page, bridge, (...e) => this.log(...e), this.runtimeData, () => this.datasets, this.accountName);
    // 页面级的 binding 与注入都挂好了：开了反检测时收起它们留在 window 上的痕迹
    await session.seal();
    await this.scripts.syncAuto(this.effectiveConfig().scripts);

    page.on('framenavigated', (f) => {
      if (f === page.mainFrame()) this.emitBrowserState();
    });
    page.on('crash', () => {
      // 运行中由执行器发起恢复并重跑本轮；空闲时直接恢复
      if (this.session?.page === page && this.runner.getState().status === 'idle') void this.recoverPage(t('页面崩溃', 'Page crashed')).catch(() => undefined);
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
      if (!session) throw new Error(t('浏览器未打开', 'Browser is not open'));
      const url = session.page.url();
      this.log('warn', t(`${reason}，正在恢复页面…`, `${reason}, recovering the page…`));
      await this.analysis.closePage(); // 恢复时调试连接会换掉
      if (!session.crashed) await session.kill();
      await session.recover(url);
      if (this.session !== session) return;
      await this.attachPage(session);
      this.log('info', t(`页面已恢复：${session.page.url()}`, `Page recovered: ${session.page.url()}`));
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

  private async openEmbedded(accountId: string | null, proxy: ProxyConfig | null, region: Region): Promise<EmbeddedSession> {
    // 代理按存储分区设置（分区在应用运行期间一直存在，不开代理时也要设回直连）；断开旧连接、清掉记住的代理认证，
    // 之后的请求按新设置走（否则改了代理密码仍沿用旧的）
    const partition = this.partition(accountId);
    const ses = session.fromPartition(partition);
    await ses.setProxy(proxy ? { proxyRules: proxy.server, proxyBypassRules: proxy.bypass } : { mode: 'direct' });
    await ses.clearAuthCache();
    await ses.closeAllConnections();
    const view = new WebContentsView({
      // 关闭后台节流：窗口被遮挡或最小化时页面定时器照常运行，长时间循环才不会变慢超时
      webPreferences: { sandbox: true, contextIsolation: true, partition, backgroundThrottling: false },
    });
    view.setBackgroundColor('#ffffff');
    view.webContents.setWebRTCIPHandlingPolicy(proxy ? WEBRTC_PROXY_ONLY : 'default');
    // 离开页面确认（beforeunload）总是放行，否则会弹原生框卡住跳转
    view.webContents.on('will-prevent-unload', (e) => e.preventDefault());
    // 加载提示：主框架开始加载新文档到加载结束（页面里点链接跳转也算）
    view.webContents.on('did-start-navigation', (e) => {
      if (!e.isMainFrame || e.isSameDocument || e.url.startsWith('about:')) return;
      this.pageLoading = e.url;
      this.emitBrowserState();
    });
    view.webContents.on('did-navigate', () => this.emitBrowserState());
    view.webContents.on('did-navigate-in-page', () => this.emitBrowserState());
    view.webContents.on('did-stop-loading', () => {
      this.pageLoading = '';
      this.emitBrowserState();
    });
    // 被测页 window.open 时在同一视图中打开
    view.webContents.setWindowOpenHandler(({ url }) => {
      void this.session?.page.goto(url).catch(() => undefined);
      return { action: 'deny' };
    });
    this.win.contentView.addChildView(view, 0); // 放在浮层下面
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
        userAgent: view.webContents.getUserAgent().replace(/\s*Electron\/\S+/, '').replace(new RegExp(`\\s*${APP_NAME}/\\S+`), ''),
        seed: partition,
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
          openHidden: async ({ width, height }) => {
            const win = new BrowserWindow({ show: false, width, height, useContentSize: true, webPreferences: { sandbox: true, contextIsolation: true, partition, backgroundThrottling: false } });
            const wc = win.webContents;
            wc.setWebRTCIPHandlingPolicy(proxy ? WEBRTC_PROXY_ONLY : 'default');
            wc.setAudioMuted(true);
            wc.on('will-prevent-unload', (e) => e.preventDefault());
            wc.setWindowOpenHandler(() => ({ action: 'deny' }));
            await win.loadURL('about:blank');
            return () => void (win.isDestroyed() || win.destroy());
          },
        },
      });
      await session.setRegion(region); // 记下，布局时随身份一起应用
      this.session = session;
      await this.layout();
      return session;
    } catch (e) {
      this.destroyView();
      throw e;
    }
  }

  async closeBrowser(): Promise<void> {
    if (!this.session) return;
    this.analysisStop = this.analysis.stop(); // 不等它：分析模式自己也会重开浏览器
    if (this.runner.getState().status !== 'idle') await this.runner.stop();
    await this.dropSession();
  }

  /** 关掉会话与页面级功能（不停止流程：运行中换号时出口检查失败也走这里，由执行器按失败处理） */
  private async dropSession(): Promise<void> {
    const session = this.session;
    if (!session) return;
    this.keepAlive.stop();
    this.session = null;
    this.sessionAccountId = null;
    this.proxy = null;
    this.proxyName = '';
    this.exit = null;
    this.overlay?.dispose();
    this.overlay = null;
    this.scripts = null;
    this.dialogs = null;
    this.runtimeData?.dispose();
    this.runtimeData = null;
    this.pushRuntimeData();
    await this.analysis.closePage();
    await this.closeLogin();
    await session.close().catch(() => undefined);
    this.destroyView();
    this.log('info', t('浏览器已关闭', 'Browser closed'));
    this.emitBrowserState();
  }

  /** 要在关浏览器之前：Cookie 得趁它还开着读 */
  private async closeLogin(): Promise<void> {
    const login = this.login;
    this.login = null;
    await login?.close();
  }

  private destroyView(): void {
    if (!this.view) return;
    this.win.contentView.removeChildView(this.view);
    this.view.webContents.close();
    this.view = null;
    this.pageLoading = '';
  }

  async navigate(rawUrl: string): Promise<void> {
    const page = this.session?.page;
    if (!page) throw new Error(t('浏览器未打开', 'Browser is not open'));
    const r = interpolate(rawUrl, this.effectiveConfig().variables);
    if (r.missing.length) throw new Error(t(`变量未定义：${r.missing.join('、')}`, `Undefined variable${r.missing.length === 1 ? '' : 's'}: ${r.missing.join(', ')}`));
    await page.goto(r.text, { waitUntil: 'domcontentloaded' });
  }

  /** 开头的空白页是打开视图时加载的，不算能返回的页面 */
  private canGoBack(): boolean {
    const history = this.view?.webContents.navigationHistory;
    return !!history?.canGoBack() && history.getAllEntries().slice(0, history.getActiveIndex()).some((e) => e.url !== 'about:blank');
  }

  goBack(): void {
    if (this.runner.getState().status !== 'idle') throw new Error(t('流程运行中，不能返回上一页', "Can't go back while a flow is running"));
    if (this.canGoBack()) this.view!.webContents.navigationHistory.goBack();
  }

  async setPickMode(mode: PickMode): Promise<void> {
    if (!this.overlay) throw new Error(t('请先打开浏览器', 'Open the browser first'));
    if (mode !== 'idle' && this.runner.getState().status !== 'idle') throw new Error(t('流程运行中，不能采集', "Can't pick while a flow is running"));
    await this.overlay.setMode(mode);
  }

  async setEditingRegion(id: string | null): Promise<void> {
    await this.overlay?.setEditingRegion(id);
  }

  /** 在当前页面执行一次脚本（脚本编辑器中的“试运行”） */
  /** 手动执行脚本，返回脚本的返回值；计算脚本按 timeoutMs 限时，可用 stopScript() 中止 */
  async runScript(id: string, timeoutMs = 10_000): Promise<unknown> {
    const script = this.effectiveConfig().scripts.find((s) => s.id === id);
    if (!script) throw new Error(t('脚本不存在，请先保存', 'Script not found; save it first'));
    if (script.timing === 'compute' || script.timing === 'library') {
      this.tryAbort?.abort();
      const abort = (this.tryAbort = new AbortController());
      try {
        return await this.tryCompute(script, timeoutMs, abort.signal);
      } finally {
        if (this.tryAbort === abort) this.tryAbort = null;
      }
    }
    if (!this.scripts) throw new Error(t('请先打开浏览器', 'Open the browser first'));
    const result = await this.scripts.apply(script, 10_000);
    this.log('info', script.timing === 'beforeLoad'
        ? t(`已注入脚本「${script.name}」（当前页已执行，刷新或打开新页面也会生效）`, `Injected script "${script.name}" (ran on the current page; also applies after reloads and on new pages)`)
        : t(
            `脚本「${script.name}」执行完成${result === undefined ? '' : `，返回：${JSON.stringify(result)?.slice(0, 500)}`}`,
            `Script "${script.name}" finished${result === undefined ? '' : `, returned: ${JSON.stringify(result)?.slice(0, 500)}`}`,
          ));
    return result;
  }

  private computeDeps() {
    return {
      getData: () => this.runtimeData,
      getDatasets: () => this.datasets,
      log: (...e: Parameters<AppController['log']>) => this.log(...e),
      observe: () => this.observeOn(),
      // 不等它停完：流程里的计算脚本自己调用时，流程要等这个脚本结束才停得下来
      stopFlow: () => {
        this.analysis.hold();
        void this.runner.stop();
      },
      halted: (...e: Parameters<Notifier['halted']>) => this.notifier.halted(...e),
      highlight: (items: HighlightItem[], ms: number) => void this.overlay?.highlight(items, ms).catch(() => undefined),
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
    if (script.timing === 'library' && !name) throw new Error(t('库脚本需要名称，其他脚本用 lib(名称) 引用', 'A library needs a name; other scripts reference it with lib(name)'));
    const code = script.timing === 'library' ? `const m = lib(${JSON.stringify(name)}); return m && typeof m === 'object' ? Object.keys(m) : typeof m;` : script.code;
    const value = await this.tryHost.run({ ...computeJob({ config: cfg, data: this.runtimeData, observing: () => cfg.observeMode }, { name: script.name, code }), account: this.accountName }, timeoutMs, signal);
    if (script.timing === 'library') this.log('info', t(
        `库「${name}」可用，导出：${Array.isArray(value) ? value.join('、') || '（无）' : String(value)}`,
        `Library "${name}" is ready, exports: ${Array.isArray(value) ? value.join(', ') || '(none)' : String(value)}`,
      ));
    else this.log('info', t(`计算脚本「${script.name}」：${describeResult(value) ?? '执行完成'}`, `Compute script "${script.name}": ${describeResult(value) ?? 'finished'}`));
    return value;
  }

  /** 应用退出：结束计算进程与浏览器 */
  async shutdown(): Promise<void> {
    this.notifier.stop();
    this.remote.stop();
    this.packStore?.close();
    if (this.runner.getState().status !== 'idle') await this.runner.stop(); // 先停流程，收尾时不能再点击
    // 页面还开着时把手头的记录做完，再关浏览器；刚写的记录存进研究库后才关库
    await this.autoCompute?.stop(1000);
    await this.analysis.stop();
    await this.closeBrowser();
    if (this.datasetPush) {
      clearTimeout(this.datasetPush);
      void this.syncResearch();
    }
    await this.researchSync;
    for (const host of [this.computeHost, this.tryHost, this.autoHost, this.researchHost, this.reportHost]) host.dispose();
    this.research?.store.close();
  }

  async sampleRegionColor(regionId: string): Promise<string> {
    const page = this.session?.page;
    if (!page) throw new Error(t('请先打开浏览器', 'Open the browser first'));
    const env = { page, config: this.effectiveConfig() };
    const shot = await regionShot(env, findRegion(env, regionId));
    if (!shot.ok) throw new Error(shot.reason);
    return dominantColor(shot.value);
  }

  async captureRegionTemplate(regionId: string): Promise<{ png: string; canvasWidth: number }> {
    const page = this.session?.page;
    if (!page) throw new Error(t('请先打开浏览器', 'Open the browser first'));
    const env = { page, config: this.effectiveConfig() };
    return captureTemplate(env, findRegion(env, regionId));
  }

  async pickFiles(): Promise<string[]> {
    const r = await dialog.showOpenDialog(this.win, { title: t('选择要上传的文件', 'Choose files to upload'), properties: ['openFile', 'multiSelections'] });
    return r.canceled ? [] : r.filePaths;
  }

  async openLogDir(): Promise<void> {
    const dir = join(this.dataDir, 'logs');
    await mkdir(dir, { recursive: true });
    const err = await shell.openPath(dir);
    if (err) throw new Error(err);
  }

  async openPackFolder(id?: string): Promise<void> {
    const err = await shell.openPath(id ? this.packs.folder(id) : this.packs.dir);
    if (err) throw new Error(err);
  }

  async showFile(path: string): Promise<void> {
    const rel = relative(this.screenshotRoot, path);
    if (!rel || rel.startsWith('..') || isAbsolute(rel)) throw new Error(t('只能打开截图目录内的文件', 'Only files inside the screenshots folder can be opened'));
    shell.showItemInFolder(path);
  }

  setViewZoom(zoom: ViewZoom): void {
    this.viewZoom = zoom;
    void this.layout();
  }

  setViewArea(area: ViewArea): void {
    const prev = this.viewArea;
    this.viewArea = area;
    if (!this.windowFitted) {
      this.windowFitted = true;
      // 界面挂载即上报区域，可能早于配置加载完成
      void this.loadConfig()
        .then(() => this.fitWindowToViewport(area))
        .catch(() => undefined);
    }
    // 大小没变（如只改了窗口宽度）：不用重新模拟视口
    if (this.view && prev?.width === area.width && prev.height === area.height) {
      const b = this.view.getBounds();
      this.view.setBounds({ ...b, x: this.pageX(area, b.width), y: Math.round(area.y + (area.height - b.height) / 2) });
    } else void this.layout();
  }

  /** 页面放在画面区域正中；收起时挪出窗口左边，留 1 像素：整个挪出去或隐藏，页面不再出画面，截图会一直等 */
  private pageX(area: ViewArea, width: number): number {
    return area.folded ? 1 - width : Math.round(area.x + (area.width - width) / 2);
  }

  /** 外部 Chrome 放屏幕左边，应用占满右边剩下的。每次打开浏览器时摆一次，之后用户自己挪不干预；全屏时不动 */
  private besideChrome(): Placement | undefined {
    const win = this.win;
    if (win.isDestroyed() || win.isFullScreen()) return undefined;
    const area = screen.getDisplayMatching(win.getBounds()).workArea;
    return {
      area,
      beside: win.getMinimumSize()[0]!,
      done: (chrome) => {
        if (win.isDestroyed() || win.isFullScreen()) return;
        const x = Math.max(area.x, chrome.x + chrome.width);
        const before = this.tiled?.before ?? win.getBounds();
        if (win.isMaximized()) win.unmaximize();
        win.setBounds({ x, y: area.y, width: area.x + area.width - x, height: area.height });
        this.tiled = { before, after: win.getBounds() };
      },
    };
  }

  /** 换回内置浏览器：并排后没再挪过的，窗口放回原来的位置 */
  private untile(): void {
    const before = this.unmoved() && this.tiled!.before;
    this.tiled = null;
    if (before) this.win.setBounds(before);
  }

  /** 并排后没再挪过窗口 */
  private unmoved(): boolean {
    const { tiled, win } = this;
    if (!tiled || win.isDestroyed()) return false;
    const now = win.getBounds();
    return (['x', 'y', 'width', 'height'] as const).every((k) => Math.abs(now[k] - tiled.after[k]) <= 2);
  }

  /** 窗口最小多大，比它小时放大。屏幕小时，换回内置浏览器会先走到这里放大窗口：不算用户挪过，还能放回原位 */
  setMinSize(min: { width: number; height: number }): void {
    const { win } = this;
    const unmoved = this.unmoved();
    win.setMinimumSize(min.width, min.height);
    const [width, height] = win.getSize() as [number, number];
    if (width < min.width || height < min.height) win.setSize(Math.max(width, min.width), Math.max(height, min.height));
    if (unmoved) this.tiled!.after = win.getBounds();
  }

  /**
   * 启动后第一次拿到画面区域尺寸时：屏幕放得下就把窗口放大到能完整显示当前机型。
   * 只放大、只调整一次（之后用户自己调整窗口不再干预）；最大化 / 全屏时不动。
   */
  private fitWindowToViewport(area: ViewArea): void {
    const win = this.win;
    if (win.isDestroyed() || win.isMaximized() || win.isFullScreen() || this.config.browser.responsive) return;
    const { width: vw, height: vh } = this.config.browser.viewport;
    // 中间的宽度跟着页面显示的大小走：只是高度不够、页面被缩小时，窗口不用加宽
    const dw = area.width < Math.floor(vw * fitPage(this.config.browser, { width: vw, height: area.height }, 'fit').scale) ? Math.ceil(vw - area.width) : 0;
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

  /** 放置内置浏览器：大小与比例见 shared/page-fit.ts，在画面区域里居中 */
  private async layout(): Promise<void> {
    if (!this.view || !(this.session instanceof EmbeddedSession)) return;
    const [winW, winH] = this.win.getContentSize() as [number, number];
    const area = this.viewArea ?? { x: 0, y: 0, width: winW, height: winH };
    const settings = this.config.browser;
    const running = this.runner.getState().status !== 'idle';
    const { width: vw, height: vh, scale } = fitPage(settings, area, this.viewZoom, running ? (this.viewSize ?? undefined) : undefined);
    this.viewSize = { width: vw, height: vh };
    const width = Math.round(vw * scale);
    this.view.setBounds({
      x: this.pageX(area, width),
      y: Math.round(area.y + (area.height - vh * scale) / 2),
      width,
      height: Math.round(vh * scale),
    });
    await this.session.emulate({ ...settings, viewport: { width: vw, height: vh }, device: settings.viewport }, scale).catch((e) => this.log('warn', t(`视口模拟失败：${(e as Error).message}`, `Viewport emulation failed: ${(e as Error).message}`)));
    this.emitBrowserState();
  }
}

let endpoint: Promise<string> | null = null;

/**
 * 本进程的远程调试地址。只在启动时读一次并记住：之后再开一个本应用，它发现已有一个在运行便退出，
 * 但退出前已把自己的端口写进同一个文件，再去读就连不上了
 */
function devToolsEndpoint(): Promise<string> {
  endpoint ??= readDevToolsEndpoint().catch((e: unknown) => {
    endpoint = null;
    throw e;
  });
  return endpoint;
}

/** 启动参数 --remote-debugging-port=0 时由 Chromium 把端口写入 DevToolsActivePort */
async function readDevToolsEndpoint(): Promise<string> {
  const file = join(app.getPath('userData'), 'DevToolsActivePort');
  // 忽略上次运行残留的文件
  const startedAt = Date.now() - process.uptime() * 1000 - 2000;
  // 电脑慢时，启动后要好几秒才写入
  for (const deadline = Date.now() + 15_000; Date.now() < deadline; ) {
    try {
      if ((await stat(file)).mtimeMs < startedAt) throw new Error('stale');
      const port = (await readFile(file, 'utf8')).split('\n')[0]?.trim();
      // 刚关掉马上重开时，读到的可能是上次的端口：连得上才算
      if (port) {
        const url = `http://127.0.0.1:${port}`;
        if ((await fetch(`${url}/json/version`, { signal: AbortSignal.timeout(2000) })).ok) return url;
      }
    } catch {
      // 尚未写入，或是上次残留的
    }
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error(t('未能获取内置浏览器调试端口', "Couldn't get the built-in browser's debugging port"));
}
