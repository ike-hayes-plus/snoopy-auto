import { envVar } from '../../shared/brand';

/** 启动应用、命令行用的环境变量：当前环境加上应用的设置（数据目录、更新地址等，变量名带品牌前缀）；语言默认中文（测试按中文断言） */
export function appEnv(vars: Partial<Record<Parameters<typeof envVar>[0], string>>): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined) env[k] = v;
  for (const [k, v] of Object.entries({ LANG: 'zh', ...vars })) env[envVar(k as Parameters<typeof envVar>[0])] = v!;
  return env;
}
