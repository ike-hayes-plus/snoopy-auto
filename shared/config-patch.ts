/** 不是在界面上做的配置改动（脚本打开观察模式、在手机上改上限）：主进程和界面各改一遍自己那份 */
import type { AppConfig, Variable } from './types';

export interface ConfigPatch {
  observeMode?: boolean;
  /** 整个变量：方案里有这个 id 的换掉，没有的加上 */
  variable?: Variable;
}

export function patched(config: AppConfig, { observeMode = config.observeMode, variable }: ConfigPatch): AppConfig {
  const { variables } = config;
  if (!variable) return { ...config, observeMode };
  return { ...config, observeMode, variables: variables.some((v) => v.id === variable.id) ? variables.map((v) => (v.id === variable.id ? variable : v)) : [...variables, variable] };
}
