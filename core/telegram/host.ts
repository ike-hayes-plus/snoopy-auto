/** 这个模块要应用给它的：读状态和成绩，做和界面按钮一样的事。 */
import { accountLabel } from '../../shared/accounts';
import type { ConfigPatch } from '../../shared/config-patch';
import type { Dashboard, DashboardQuery, DashboardStats } from '../../shared/dashboard';
import type { RunnerState } from '../../shared/ipc';
import type { NotifySettings } from '../../shared/notify';
import type { Composition } from '../../shared/packs';
import type { Account, AppConfig } from '../../shared/types';

export interface TelegramHost {
  /** 还没打开数据目录时为 null */
  settings(): NotifySettings | null;
  saveSettings(s: NotifySettings): Promise<void>;
  log(level: 'info' | 'warn', message: string): void;
  /** 流程的状态；只在收集数据时算没有在运行 */
  state(): Pick<RunnerState, 'status'> & { error?: string | undefined };
  /** 方案自己的配置，和合成了包以后的 */
  config(): AppConfig;
  composition(): Composition;
  account(): Account | null;
  /** 看板按条件算出来的成绩 */
  stats(spec: Dashboard, query: DashboardQuery): DashboardStats;
  /** 当前账号的计分板从什么时候算起 */
  boardSince(): number;
  /** 运行数据里的一份 */
  data(key: string): unknown;
  /** 浏览器没开就先开，再跑当前流程；返回流程名 */
  start(): Promise<string>;
  stop(): Promise<void>;
  resume(): void;
  resetBoard(): Promise<void>;
  patch(p: ConfigPatch): Promise<void>;
  switchAccount(id: string): Promise<void>;
}

export const accountNow = (host: TelegramHost) => accountLabel(host.account(), host.config().variables);
