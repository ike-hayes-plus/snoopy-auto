/**
 * 主进程 ↔ 渲染进程契约。preload 按此暴露 window.snoopy。
 */
import type { AppConfig, BrowserSettings } from './types';

export type RunStatus = 'idle' | 'running' | 'paused' | 'stopping';
export type StepStatus = 'pending' | 'running' | 'done' | 'failed' | 'skipped';

export interface RunnerState {
  status: RunStatus;
  flowId?: string;
  /** 当前轮次，从 1 开始；未运行为 0 */
  iteration: number;
  /** 计划总轮次；无限循环为 null */
  totalIterations: number | null;
  currentStepId?: string;
  stepStatuses: Record<string, StepStatus>;
  /** 最近一次运行的失败原因 */
  error?: string;
}

export type LogLevel = 'info' | 'warn' | 'error';

export interface LogEntry {
  time: number;
  level: LogLevel;
  message: string;
}

export interface BrowserState {
  open: boolean;
  kind?: BrowserSettings['kind'];
  url?: string;
}

/** 中央视口在窗口内的区域（CSS 像素），内嵌页面按比例缩放居中放入 */
export interface ViewArea {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface LoadConfigResult {
  config: AppConfig;
  dataDir: string;
  issue?: string;
}

export interface SnoopyApi {
  loadConfig(): Promise<LoadConfigResult>;
  /** 校验并保存，主进程随后以此为准执行 */
  saveConfig(config: AppConfig): Promise<AppConfig>;

  /** 按已保存配置的 browser 设置打开浏览器并进入目标网址 */
  openBrowser(): Promise<void>;
  closeBrowser(): Promise<void>;
  navigate(url: string): Promise<void>;
  setViewArea(area: ViewArea): void;
  getBrowserState(): Promise<BrowserState>;

  runFlow(flowId: string): Promise<void>;
  /** 空闲时从第一步开始单步；暂停时执行下一步 */
  step(flowId: string): Promise<void>;
  pause(): Promise<void>;
  resume(): Promise<void>;
  stop(): Promise<void>;
  getRunnerState(): Promise<RunnerState>;

  onLog(cb: (entry: LogEntry) => void): () => void;
  onRunnerState(cb: (state: RunnerState) => void): () => void;
  onBrowserState(cb: (state: BrowserState) => void): () => void;
}

export const IPC = {
  loadConfig: 'config:load',
  saveConfig: 'config:save',
  openBrowser: 'browser:open',
  closeBrowser: 'browser:close',
  navigate: 'browser:navigate',
  setViewArea: 'browser:set-view-area',
  getBrowserState: 'browser:state',
  runFlow: 'runner:run',
  step: 'runner:step',
  pause: 'runner:pause',
  resume: 'runner:resume',
  stop: 'runner:stop',
  getRunnerState: 'runner:state',
  // 主进程 → 渲染进程事件
  evLog: 'event:log',
  evRunnerState: 'event:runner-state',
  evBrowserState: 'event:browser-state',
} as const;
