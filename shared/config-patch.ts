/** 不是在界面上做的配置改动（脚本打开观察模式、在手机上改设置、切换账号）：主进程和界面各改一遍自己那份 */
import type { AppConfig, Variable } from './types';

export interface ConfigPatch {
  observeMode?: boolean;
  /** 整个变量：方案里有这个 id 的换掉，没有的加上 */
  variable?: Variable;
  activeAccountId?: string;
}

export function patched(config: AppConfig, { observeMode = config.observeMode, activeAccountId = config.activeAccountId, variable }: ConfigPatch): AppConfig {
  const { variables } = config;
  const next = { ...config, observeMode, activeAccountId };
  if (!variable) return next;
  return { ...next, variables: variables.some((v) => v.id === variable.id) ? variables.map((v) => (v.id === variable.id ? variable : v)) : [...variables, variable] };
}
