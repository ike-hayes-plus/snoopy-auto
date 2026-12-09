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
import { AppConfigSchema, createDefaultConfig, type AppConfig } from '../shared/types';

/** 旧版单一配置文件（多方案之前），启动时迁移为“默认方案” */
export const LEGACY_CONFIG_FILE = 'config.json';

/**
 * 数据目录：开发时为 <项目>/userData；打包后为 ~/.snoopy-auto。
 * 由调用方传入 app.isPackaged 等，便于脱离 Electron 测试。
 */
export function resolveDataDir(opts: { isPackaged: boolean; projectRoot: string; homeDir: string }): string {
  return opts.isPackaged ? join(opts.homeDir, '.snoopy-auto') : join(opts.projectRoot, 'userData');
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
    issue = `配置文件格式不符：\n${z.prettifyError(parsed.error)}`;
  } catch (e) {
    issue = `配置文件不是合法 JSON：${(e as Error).message}`;
  }

  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const backupPath = `${file.replace(/\.json$/, '')}.invalid-${stamp}.json`;
  await rename(file, backupPath);
  return { config: createDefaultConfig(), issue: `${issue}\n原文件已备份到 ${backupPath}`, backupPath };
}

/** 原子写入 JSON 文件（先写临时文件再 rename） */
export async function writeJsonAtomic(file: string, data: unknown): Promise<void> {
  await mkdir(dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`;
  await writeFile(tmp, `${JSON.stringify(data, null, 2)}\n`, 'utf8');
  await rename(tmp, file);
}

/** 校验并保存；返回补齐缺省值后的配置。数据不合法时抛出可读的错误，原文件不受影响。 */
export async function saveConfigFile(file: string, input: unknown): Promise<AppConfig> {
  const parsed = AppConfigSchema.safeParse(input);
  if (!parsed.success) throw new Error(`配置格式不符：\n${z.prettifyError(parsed.error)}`);
  const config = parsed.data;
  await writeJsonAtomic(file, config);
  return config;
}
