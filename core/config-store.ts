/**
 * 本地 JSON 配置读写（主进程）。
 *
 * - 原子写：先写临时文件再 rename，避免写一半崩溃导致配置损坏。
 * - 读取失败（JSON 损坏 / 字段不合法）时，先把原文件备份为
 *   <文件名>.invalid-<时间>.json，再返回默认配置，绝不静默覆盖用户数据。
 * - 写入前同样用 schema 校验，渲染进程传来的数据不可信。
 */
import { randomBytes } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { z } from 'zod';
import { DATA_DIR_NAME, envVar } from '../shared/brand';
import { t } from '../shared/i18n';
import { AppConfigSchema, createDefaultConfig, type AppConfig } from '../shared/types';

/**
 * 数据目录：环境变量 <前缀>_DATA_DIR 指定时用它（测试或多套配置）；开发时（传 devRoot）为 <项目>/userData；
 * 其余（打包后的应用、命令行）为 ~/.<包名>。由调用方传入，便于脱离 Electron 测试。
 */
export function resolveDataDir(opts: { env: Record<string, string | undefined>; homeDir: string; devRoot?: string }): string {
  return opts.env[envVar('DATA_DIR')] || (opts.devRoot ? join(opts.devRoot, 'userData') : join(opts.homeDir, DATA_DIR_NAME));
}

export interface LoadResult {
  config: AppConfig;
  /** 配置文件有问题时的中文说明，供界面提示 */
  issue?: string;
  /** 损坏配置的备份路径 */
  backupPath?: string;
}

/** 读取配置文件；不存在返回默认配置；损坏时备份为 <文件名>.invalid-<时间>.json 后返回默认配置 */
export async function loadConfigFile(file: string): Promise<LoadResult> {
  let raw: string;
  try {
    raw = await readFile(file, 'utf8');
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return { config: createDefaultConfig() };
    throw e;
  }

  let issue: string;
  try {
    const parsed = AppConfigSchema.safeParse(JSON.parse(raw));
    if (parsed.success) return { config: parsed.data };
    issue = t(`配置文件格式不符：\n${z.prettifyError(parsed.error)}`, `Invalid config file format:\n${z.prettifyError(parsed.error)}`);
  } catch (e) {
    issue = t(`配置文件不是合法 JSON：${(e as Error).message}`, `Config file is not valid JSON: ${(e as Error).message}`);
  }

  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const backupPath = `${file.replace(/\.json$/, '')}.invalid-${stamp}.json`;
  await rename(file, backupPath);
  return { config: createDefaultConfig(), issue: t(`${issue}\n原文件已备份到 ${backupPath}`, `${issue}\nOriginal file backed up to ${backupPath}`), backupPath };
}

/** 原子写入 JSON 文件（先写临时文件再 rename） */
export async function writeJsonAtomic(file: string, data: unknown): Promise<void> {
  await mkdir(dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`;
  await writeFile(tmp, `${JSON.stringify(data, null, 2)}\n`, 'utf8');
  await rename(tmp, file);
}

/** 校验并保存；返回补齐缺省值后的配置（toDisk 只改写盘内容，如加密密码）。数据不合法时抛出可读的错误，原文件不受影响。 */
export async function saveConfigFile(file: string, input: unknown, toDisk: (config: AppConfig) => AppConfig = (c) => c): Promise<AppConfig> {
  const parsed = AppConfigSchema.safeParse(input);
  if (!parsed.success) throw new Error(t(`配置格式不符：\n${z.prettifyError(parsed.error)}`, `Invalid config format:\n${z.prettifyError(parsed.error)}`));
  const config = parsed.data;
  await writeJsonAtomic(file, toDisk(config));
  return config;
}
