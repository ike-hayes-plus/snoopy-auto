/**
 * 主进程 ↔ 渲染进程契约。preload 按此暴露 window.api。
 */
import type { CompareView, GoInput, GoResult, Here } from './compare';
import type { Dashboard, DashboardQuery, DashboardStats } from './dashboard';
import type { DatasetStats, StatsQuery } from './dataset-stats';
import type { ComponentStatuses, OverlayEvent, PickMode } from './overlay';
import type { ResearchQuery, ResearchState, ResearchView } from './research';
import type { Lang } from './i18n';
import type { ConfigPatch } from './config-patch';
import type { NotifySettings, TelegramChat } from './notify';
import type { AppConfig, BrowserSettings, PackInfo } from './types';

export type RunStatus = 'idle' | 'running' | 'paused' | 'stopping';
export type StepStatus = 'pending' | 'running' | 'done' | 'failed' | 'skipped';

/** 调用栈上的一层流程 */
export interface RunFrame {
  flowId: string;
  /** 当前轮次，从 1 开始；还没开始为 0 */
  iteration: number;
  /** 计划总轮次；无限循环为 null */
  totalIterations: number | null;
  currentStepId?: string;
}

export interface RunnerState {
  status: RunStatus;
  /** 调用栈：[0] 为启动的流程，之后是它调用的子流程；空闲时保留最近一次运行的最外层（没有运行过为空） */
  stack: RunFrame[];
  /** 各层流程的步骤状态（步骤 id 在合成后的配置里唯一） */
  stepStatuses: Record<string, StepStatus>;
  /** 最近一次运行的失败原因 */
  error?: string;
}

/** debug：等待通过、条件不满足而跳过、进出子流程这类排查用的细节，只写进日志文件，不在面板显示 */
export type LogLevel = 'debug' | 'info' | 'warn' | 'error';

/** 自动更新的状态 */
export interface UpdateState {
  /** auto：下载后重启即可更新；manual：只提示，去下载页下载（Windows 免安装版）；off：开发版不检查 */
  mode: 'auto' | 'manual' | 'off';
  /** 当前版本 */
  current: string;
  status: 'idle' | 'checking' | 'available' | 'downloading' | 'ready' | 'error';
  /** 新版本号（available / downloading / ready） */
  version?: string;
  /** 下载进度 0–100 */
  percent?: number;
  error?: string;
  /** 上次检查完成的时间 */
  checkedAt?: number;
}

export interface LogEntry {
  time: number;
  level: LogLevel;
  message: string;
  /** 运行页「动态」里的说法：不带账号、流程、步骤这些前缀；不写就用 message，null 为例行进度，不列进动态 */
  brief?: string | null;
  /** 关联的本地文件（如失败截图），界面可在文件夹中显示 */
  file?: string;
}

/** 运行数据（界面展示用） */
export interface DataEntryView {
  key: string;
  /** JSON 预览，过长截断 */
  preview: string;
  updatedAt: number;
  /** null：不失效 */
  expiresAt: number | null;
}

/** 持久数据集概况 */
export interface DatasetInfo {
  name: string;
  rows: number;
  updatedAt: number;
  /** 归包所有（引用这个包的方案共用这份数据） */
  pack?: { id: string; name: string };
  /** 方案目录里的同名数据集已由这个包接管（读写都去包里） */
  shadowedBy?: string;
}

/** 数据集中的一条记录：row 为脚本写入的字段（含 id），at / up 为创建与最后修改时间，src 为首次写入的方案 id */
export interface DatasetRow {
  id: string;
  at: number;
  up: number;
  src?: string;
  row: Record<string, unknown>;
}

/** 统计时附在每条记录上的来源方案名（可按它筛选、分组） */
export const DATASET_SRC_FIELD = '_scheme';

export interface BrowserState {
  open: boolean;
  /** 当前账号（浏览器开着时为会话所属账号）；未配置账号时为空 */
  accountId?: string;
  kind?: BrowserSettings['kind'];
  url?: string;
  /** 内置浏览器的显示缩放比例 */
  scale?: number;
  /** 内置浏览器当前实际视口（自适应时随画面区域变化） */
  viewport?: { width: number; height: number };
  /** 代理（规范化后的地址，直连为 null）、代理的名称与出口检查结果（没检查为空） */
  network?: { proxy: string | null; name?: string; exit?: { ip: string; country: string; timezone: string } };
  /** 内置浏览器能否返回上一页 */
  canGoBack?: boolean;
  /** 正在做的事（启动浏览器、检查出口、加载页面），界面显示为加载提示；空闲为空 */
  loading?: string;
}

/** 内置浏览器的显示比例：fit 为适应画面区域（最大 100%）；数值超出区域时按适应缩小 */
export type ViewZoom = 'fit' | number;
export const VIEW_ZOOMS = [0.5, 0.75, 1, 1.25, 1.5] as const;

/** 画面区域在窗口内的区域（CSS 像素），内嵌页面按比例缩放居中放入 */
export interface ViewArea {
  x: number;
  y: number;
  width: number;
  height: number;
  /** 收起了：页面大小照旧，挪到窗口左边外面，只留 1 像素（见 app-controller 的 pageX） */
  folded?: boolean;
}

/** 方案：一个被测项目的一整套配置 */
export interface SchemeMeta {
  id: string;
  name: string;
}

export interface WorkspaceState {
  activeId: string;
  schemes: SchemeMeta[];
}

export interface LoadConfigResult {
  config: AppConfig;
  dataDir: string;
  issue?: string;
  workspace: WorkspaceState;
  /** 全部包（内置与本地） */
  packs?: PackInfo[];
}

export interface AppApi {
  loadConfig(): Promise<LoadConfigResult>;
  /** 校验并保存到当前方案，主进程随后以此为准执行；schemeId 与当前方案不符时拒绝 */
  saveConfig(config: AppConfig, schemeId?: string): Promise<AppConfig>;

  /** 方案：切换、新建（可复制）、重命名、删除（非当前）、导入（同名时问覆盖还是新增，不切换；返回当前方案的最新内容）、导出 */
  switchScheme(id: string): Promise<LoadConfigResult>;
  createScheme(name: string, copyFrom?: string): Promise<LoadConfigResult>;
  renameScheme(id: string, name: string): Promise<WorkspaceState>;
  deleteScheme(id: string): Promise<WorkspaceState>;
  importScheme(): Promise<LoadConfigResult | null>;
  exportScheme(id: string): Promise<string | null>;

  /** 按已保存配置的 browser 设置打开浏览器并进入目标网址 */
  openBrowser(): Promise<void>;
  closeBrowser(): Promise<void>;
  navigate(url: string): Promise<void>;
  /** 内置浏览器返回上一页 */
  goBack(): Promise<void>;
  setViewArea(area: ViewArea): void;
  setViewZoom(zoom: ViewZoom): void;
  /** 窗口最窄能缩到多少；现在比它还窄时撑到这么宽 */
  setMinSize(size: { width: number; height: number }): void;
  getBrowserState(): Promise<BrowserState>;

  runFlow(flowId: string): Promise<void>;
  /** 空闲时从第一步开始单步；暂停时执行下一步 */
  step(flowId: string): Promise<void>;
  pause(): Promise<void>;
  resume(): Promise<void>;
  stop(): Promise<void>;
  getRunnerState(): Promise<RunnerState>;

  /** 进入采集模式；采集完成/取消（Esc）后自动回到 idle，并通过 onOverlayEvent 通知 */
  setPickMode(mode: PickMode): Promise<void>;
  /** 在当前页面执行一次脚本（需已保存） */
  /** 手动执行脚本，返回脚本的返回值；timeoutMs 只对计算脚本有效（默认 10 秒） */
  runScript(id: string, timeoutMs?: number): Promise<unknown>;
  stopScript(): Promise<void>;
  /** 对 Canvas 区域截图取主色（#rrggbb），用于颜色条件 */
  sampleRegionColor(regionId: string): Promise<string>;
  /** 截取 Canvas 区域当前画面作为图像模板 */
  captureRegionTemplate(regionId: string): Promise<{ png: string; canvasWidth: number }>;
  /** 在系统文件夹中显示截图（仅限截图目录内） */
  showFile(path: string): Promise<void>;
  /** 有菜单、弹窗时显示浮层，都关掉后隐藏 */
  setLayerVisible(visible: boolean): void;
  /** 指定可在页面上拖动/缩放的 Canvas 区域；null 取消 */
  setEditingRegion(id: string | null): Promise<void>;

  /** 执行日志：主进程合并后批量推送（同时写入数据目录 logs/ 下的日志文件） */
  onLogs(cb: (entries: LogEntry[]) => void): () => void;
  /** 让用户选本机文件（上传步骤用），返回完整路径；取消时为空 */
  pickFiles(): Promise<string[]>;
  /** 在文件管理器中打开日志目录 */
  openLogDir(): Promise<void>;
  /** 在系统文件管理器里打开包的文件夹；不给 id 时打开 packs 目录 */
  openPackFolder(id?: string): Promise<void>;
  onRunnerState(cb: (state: RunnerState) => void): () => void;
  onBrowserState(cb: (state: BrowserState) => void): () => void;
  onOverlayEvent(cb: (e: OverlayEvent) => void): () => void;
  /** 脚本、手机改了配置 */
  onConfigPatched(cb: (patch: ConfigPatch) => void): () => void;
  /** 在手机上清零了计分板 */
  onBoardReset(cb: (e: { account: string; at: number }) => void): () => void;
  onComponentStatus(cb: (s: ComponentStatuses) => void): () => void;
  /** 窗口即将关闭：界面保存未写入的修改后调用 closeReady */
  onBeforeClose(cb: () => void): () => void;
  /** 运行数据（随浏览器存在）：当前列表、删除、清空、变化推送 */
  getRuntimeData(): Promise<DataEntryView[]>;
  deleteRuntimeData(key: string): Promise<void>;
  clearRuntimeData(): Promise<void>;
  onRuntimeData(cb: (entries: DataEntryView[]) => void): () => void;
  /** 切换当前账号（浏览器开着则换成该账号的会话；运行中不可切换） */
  switchAccount(id: string): Promise<void>;
  /** 清除内置浏览器中当前方案（及账号）的网站数据 */
  clearBrowserData(): Promise<void>;
  /** 在当前浏览器页面跑反检测自检，结果显示在页面上并写日志 */
  selfCheck(): Promise<void>;
  /** 持久数据集（按方案保存）：列表、最近记录、导出 CSV、清空、变化推送 */
  listDatasets(): Promise<DatasetInfo[]>;
  datasetRows(name: string, limit: number): Promise<DatasetRow[]>;
  /** 对数据集全部记录做统计 */
  datasetStats(name: string, query: StatsQuery): Promise<DatasetStats>;
  /** 按包声明的看板对数据集全部记录计算 */
  dashboardStats(spec: Dashboard, query: DashboardQuery): Promise<DashboardStats>;
  /** 包的看板声明的对照表 */
  compare(packId: string): Promise<CompareView>;
  /** 现在在对照表的哪个来源上；运行数据的预览会截断，所以由主进程取 */
  compareHere(packId: string): Promise<Here | null>;
  /** 对照表里去某个来源的按钮 */
  compareGo(packId: string, input: GoInput): Promise<GoResult>;
  /** 分析模式：打开后在隐藏页面里收集数据，可以同时运行流程 */
  setResearch(on: boolean): Promise<void>;
  getResearchState(): Promise<ResearchState>;
  onResearchState(cb: (s: ResearchState) => void): () => void;
  /** 研究库的汇总（含自己的意向、实盘）；没算完的会在后台接着算，算完推送一次状态 */
  researchView(query: ResearchQuery): Promise<ResearchView>;
  /** 导出全部原始数据为 CSV，返回保存的路径（取消为 null） */
  /** 划分训练 / 验证；false 为取消划分 */
  splitResearch(on: boolean): Promise<void>;
  exportResearch(): Promise<string | null>;
  /** 选择保存位置后导出；取消时返回 null */
  exportDataset(name: string): Promise<string | null>;
  clearDataset(name: string): Promise<void>;
  onDatasets(cb: (list: DatasetInfo[]) => void): () => void;
  /** 包：保存本地包、新建、删除（文件改名保留）、复制为本地包（当前方案引用原包时改为引用副本，返回改过的方案配置）、变化推送 */
  savePack(pack: unknown): Promise<PackInfo>;
  createPack(id: string, name: string): Promise<PackInfo>;
  deletePack(id: string): Promise<void>;
  /** 从 git 仓库安装包（「地址」或「地址#分支或标签」）；包里有代码时先确认，取消返回 null */
  installPackFromGit(spec: string): Promise<PackInfo[] | null>;
  /** 选择 zip 文件导入包；取消返回 null */
  importPacksFromZip(): Promise<PackInfo[] | null>;
  /** 把包（连同它需要的包）导出为 zip；返回文件路径，取消返回 null */
  exportPack(id: string): Promise<string | null>;
  /** 检查从 git 安装的包有没有新提交，结果在 PackInfo.updates 里推送（启动后和每 6 小时也自动检查） */
  checkPackUpdates(): Promise<void>;
  /** 更新从 git 安装的包（拉取当前分支）；流程运行时拒绝 */
  updatePack(id: string): Promise<PackInfo>;
  copyPack(fromId: string, id: string, name?: string): Promise<AppConfig | null>;
  onPacks(cb: (list: PackInfo[]) => void): () => void;
  /** 自动更新：当前状态、手动检查、重启并安装已下载的新版本、打开下载页、状态推送 */
  /** 当前界面语言（界面启动时先要这个再渲染） */
  getLanguage(): Promise<Lang>;
  /** 切换界面语言并存进设置；之后界面要重新载入 */
  setLanguage(language: Lang): Promise<void>;
  /** 手机通知的设置；test 按存着的设置发一条，chats 列出给机器人发过消息的对话 */
  getNotify(): Promise<NotifySettings>;
  setNotify(s: NotifySettings): Promise<void>;
  testNotify(): Promise<void>;
  telegramChats(token: string): Promise<TelegramChat[]>;
  /** 告诉主进程计分板从什么时候算起，在 Telegram 里查计分板时用 */
  setBoardSince(account: string, since: number): Promise<void>;
  getUpdateState(): Promise<UpdateState>;
  checkForUpdates(): Promise<UpdateState>;
  installUpdate(): Promise<void>;
  openDownloadPage(): Promise<void>;
  onUpdateState(cb: (state: UpdateState) => void): () => void;
  closeReady(): void;
}

/** 界面能开的新窗口：看板、浮层（名称后面带时间）。主进程只放行这两种 */
export const DASHBOARD_WINDOW = 'dashboard';
export const LAYER_WINDOW = 'layer';

export const IPC = {
  loadConfig: 'config:load',
  saveConfig: 'config:save',
  switchScheme: 'scheme:switch',
  createScheme: 'scheme:create',
  renameScheme: 'scheme:rename',
  deleteScheme: 'scheme:delete',
  importScheme: 'scheme:import',
  exportScheme: 'scheme:export',
  openBrowser: 'browser:open',
  closeBrowser: 'browser:close',
  navigate: 'browser:navigate',
  goBack: 'browser:goBack',
  setViewArea: 'browser:set-view-area',
  setViewZoom: 'browser:set-view-zoom',
  setMinSize: 'window:set-min-size',
  getBrowserState: 'browser:state',
  runFlow: 'runner:run',
  step: 'runner:step',
  pause: 'runner:pause',
  resume: 'runner:resume',
  stop: 'runner:stop',
  getRunnerState: 'runner:state',
  setPickMode: 'overlay:pick-mode',
  setEditingRegion: 'overlay:editing-region',
  runScript: 'script:run',
  stopScript: 'script:stop',
  sampleRegionColor: 'region:sample-color',
  captureRegionTemplate: 'region:capture-template',
  showFile: 'file:show',
  setLayerVisible: 'ui:set-layer-visible',
  // 主进程 → 渲染进程事件
  evLogs: 'event:logs',
  pickFiles: 'file:pick',
  openLogDir: 'log:open-dir',
  openPackFolder: 'pack:open-folder',
  evRunnerState: 'event:runner-state',
  evBrowserState: 'event:browser-state',
  evOverlay: 'event:overlay',
  evComponentStatus: 'event:component-status',
  evBeforeClose: 'event:before-close',
  evRuntimeData: 'event:runtime-data',
  getRuntimeData: 'data:get',
  deleteRuntimeData: 'data:delete',
  clearRuntimeData: 'data:clear',
  evDatasets: 'event:datasets',
  switchAccount: 'account:switch',
  clearBrowserData: 'browser:clear-data',
  selfCheck: 'browser:self-check',
  listDatasets: 'dataset:list',
  datasetRows: 'dataset:rows',
  datasetStats: 'dataset:stats',
  dashboardStats: 'dataset:dashboard',
  compare: 'dataset:compare',
  compareHere: 'dataset:compare-here',
  compareGo: 'dataset:compare-go',
  setResearch: 'research:set',
  getResearchState: 'research:state',
  researchView: 'research:view',
  splitResearch: 'research:split',
  exportResearch: 'research:export',
  evResearch: 'research:ev',
  evConfigPatched: 'config:patched',
  evBoardReset: 'notify:board-reset',
  exportDataset: 'dataset:export',
  clearDataset: 'dataset:clear',
  savePack: 'pack:save',
  createPack: 'pack:create',
  deletePack: 'pack:delete',
  installPackFromGit: 'pack:install-git',
  importPacksFromZip: 'pack:import-zip',
  exportPack: 'pack:export',
  updatePack: 'pack:update',
  checkPackUpdates: 'pack:check-updates',
  copyPack: 'pack:copy',
  evPacks: 'event:packs',
  getLanguage: 'app:get-language',
  setLanguage: 'app:set-language',
  getNotify: 'notify:get',
  setNotify: 'notify:set',
  testNotify: 'notify:test',
  telegramChats: 'notify:chats',
  setBoardSince: 'notify:board-since',
  getUpdateState: 'update:state',
  checkForUpdates: 'update:check',
  installUpdate: 'update:install',
  openDownloadPage: 'update:open-download-page',
  evUpdateState: 'event:update-state',
  closeReady: 'app:close-ready',
} as const;
