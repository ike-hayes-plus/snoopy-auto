import { readdir, readFile } from 'node:fs/promises';
import { join, relative, resolve } from 'node:path';
import { expect, it } from 'vitest';

/**
 * 分层：shared（数据与纯逻辑）← core（引擎：浏览器、执行器、存储、命令行，Node 即可运行）← electron（桌面应用）/ src（界面）。
 * core 不依赖 Electron，命令行与以后单独发布的核心包才能脱离应用运行。
 */
const root = resolve(import.meta.dirname, '..');

async function sources(dir: string): Promise<string[]> {
  const out: string[] = [];
  for (const e of await readdir(join(root, dir), { withFileTypes: true, recursive: true })) {
    if (e.isFile() && /\.tsx?$/.test(e.name)) out.push(join(e.parentPath, e.name));
  }
  return out;
}

async function violations(dir: string, forbidden: (spec: string, target: string) => boolean): Promise<string[]> {
  const bad: string[] = [];
  for (const file of await sources(dir)) {
    const code = await readFile(file, 'utf8');
    for (const m of code.matchAll(/(?:from|import)\s*\(?\s*['"]([^'"]+)['"]/g)) {
      const spec = m[1]!;
      const target = spec.startsWith('.') ? relative(root, resolve(file, '..', spec)) : spec;
      if (forbidden(spec, target)) bad.push(`${relative(root, file)} → ${spec}`);
    }
  }
  return bad;
}

const electronOrUi = (spec: string, target: string) => spec === 'electron' || spec.startsWith('electron/') || /^(electron|src)\//.test(target);

it('core 不依赖 Electron 与界面', async () => {
  expect(await violations('core', electronOrUi)).toEqual([]);
});

it('shared 不依赖 core、Electron 与界面', async () => {
  expect(await violations('shared', (spec, target) => electronOrUi(spec, target) || target.startsWith('core/'))).toEqual([]);
});
