/**
 * 方案文件（导出 / 导入 / 让 AI 工具生成的格式）：一个方案的配置加上它用到的包。
 * 主进程导入、校验命令、JSON Schema（docs/scheme.schema.json）共用这里的定义。
 */
import { z } from 'zod';
import { t } from './i18n';
import { AppConfigSchema, PackSchema, type AppConfig, type Pack } from './types';

export const EXPORT_FORMAT = 'scheme';

export const SchemeFileSchema = z.object({
  format: z.literal(EXPORT_FORMAT),
  version: z.literal(1),
  name: z.string(),
  config: AppConfigSchema,
  /** 方案用到的包 */
  packs: z.array(PackSchema).default([]),
});
export type SchemeFileData = z.infer<typeof SchemeFileSchema>;

/** 解析方案文件内容；格式不符时抛出带逐项说明的错误 */
export function parseSchemeFile(json: unknown): SchemeFileData {
  const parsed = SchemeFileSchema.safeParse(json);
  if (!parsed.success) throw new Error(t(`方案文件格式不符：\n${z.prettifyError(parsed.error)}`, `Invalid scheme file format:\n${z.prettifyError(parsed.error)}`));
  return parsed.data;
}

export interface CodeSummary {
  /** 有代码的脚本名（包里的带「包名 · 」前缀） */
  scripts: string[];
  /** 条件里的页面表达式个数（等待、断言、弹窗规则等的“脚本”条件） */
  expressions: number;
}

/** 方案文件里会执行的代码：导入前给用户确认来源可信 */
export function codeInScheme(config: AppConfig, packs: readonly Pack[]): CodeSummary {
  const scripts: string[] = [];
  let expressions = 0;
  const walk = (v: unknown): void => {
    if (Array.isArray(v)) v.forEach(walk);
    else if (v && typeof v === 'object') {
      const o = v as Record<string, unknown>;
      if (o.kind === 'script' && typeof o.expression === 'string' && o.expression.trim()) expressions++;
      Object.values(o).forEach(walk);
    }
  };
  const collect = (prefix: string, list: readonly { name: string; code: string }[], rest: unknown) => {
    for (const s of list) if (s.code.trim()) scripts.push(prefix + (s.name || t('未命名脚本', 'Untitled script')));
    walk(rest);
  };
  collect('', config.scripts, { ...config, scripts: [] });
  for (const p of packs) collect(`${p.name || p.id} · `, p.scripts, { ...p, scripts: [] });
  return { scripts, expressions };
}
