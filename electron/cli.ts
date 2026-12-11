/**
 * 命令行入口（用 Node 运行 out/main/cli.js，不需要 Electron）。
 *
 *   check <方案文件> [--packs <packs 目录>]
 *     检查方案文件：格式、合成包、引用、子流程调用关系、缺选择器。方案文件没带的包可以用 --packs 指向本机的 packs 目录。
 *     退出码：0 没有错误（可能有提示），1 有错误，2 用法不对或文件读不了。
 */
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { parseSchemeFile } from '../shared/scheme-file';
import { checkScheme } from '../shared/scheme-check';
import type { Pack } from '../shared/types';
import { readPackFolder } from './packs';

const USAGE = `用法：
  check <方案文件> [--packs <packs 目录>]   检查方案文件`;

async function localPacks(dir: string): Promise<Pack[]> {
  const packs: Pack[] = [];
  for (const e of await readdir(dir, { withFileTypes: true })) {
    if (!e.isDirectory()) continue;
    const r = await readPackFolder(join(dir, e.name));
    if ('pack' in r) packs.push(r.pack);
    else console.error(`跳过包文件夹 ${e.name}：${r.problem}`);
  }
  return packs;
}

async function check(args: string[]): Promise<number> {
  const i = args.indexOf('--packs');
  const packsDir = i >= 0 ? args[i + 1] : undefined;
  const files = i >= 0 ? args.filter((_, j) => j !== i && j !== i + 1) : args;
  if (files.length !== 1 || (i >= 0 && !packsDir)) {
    console.error(USAGE);
    return 2;
  }
  let file;
  try {
    file = parseSchemeFile(JSON.parse(await readFile(files[0]!, 'utf8')));
  } catch (e) {
    console.error((e as Error).message);
    return 2;
  }
  const issues = checkScheme(file, packsDir ? await localPacks(packsDir) : []);
  for (const x of issues) console.log(`${x.level === 'error' ? '错误' : '提示'}  ${x.where}：${x.message}`);
  const errors = issues.filter((x) => x.level === 'error').length;
  console.log(errors ? `有 ${errors} 个错误，${issues.length - errors} 个提示` : `没有错误${issues.length ? `，${issues.length} 个提示` : ''}：方案「${file.name}」可以导入`);
  return errors ? 1 : 0;
}

async function main(argv: string[]): Promise<number> {
  const [cmd, ...rest] = argv;
  if (cmd === 'check') return check(rest);
  console.error(USAGE);
  return 2;
}

void main(process.argv.slice(2)).then(
  (code) => process.exit(code),
  (e: unknown) => {
    console.error(e);
    process.exit(2);
  },
);
