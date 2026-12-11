import { envVar } from '../../shared/brand';

/** 启动应用用的环境变量：当前环境加上应用的设置（数据目录、更新地址等，变量名带品牌前缀） */
export function appEnv(vars: Partial<Record<Parameters<typeof envVar>[0], string>>): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined) env[k] = v;
  for (const [k, v] of Object.entries(vars)) env[envVar(k as Parameters<typeof envVar>[0])] = v!;
  return env;
}
