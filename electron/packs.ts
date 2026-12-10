/**
 * 包的存储（主进程）：
 *
 * - 内置包：源码在 builtin-packs/<目录>/pack.ts（默认导出包的内容，脚本用 ?raw 引入），构建时用 import.meta.glob 收集，只读；
 * - 本地包：数据目录 packs/<id>.json，原子写；读不了的文件备份为 <id>.invalid-<时间>.json 并提示；
 *   删除只把文件改名为 <id>.deleted-<时间>.json。
 * - 每次保存本地包，它的 revision 递增；version 在任何包变化时递增，供有效配置的缓存判断。
 */
import { readdir, readFile, rename } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import { PACK_ID, PackSchema, type Pack, type PackInfo } from '../shared/types';
import { writeJsonAtomic } from './config-store';

const PACKS_DIR = 'packs';
const stamp = () => new Date().toISOString().replace(/[:.]/g, '-');

/** 构建时收集的内置包（路径 → 默认导出） */
const BUILTIN_MODULES = import.meta.glob('../builtin-packs/*/pack.ts', { eager: true, import: 'default' });

/** 解析内置包；内容不合法是开发错误，列为问题、不让应用起不来 */
export function loadBuiltins(modules: Record<string, unknown> = BUILTIN_MODULES): { packs: Pack[]; issues: string[] } {
  const packs: Pack[] = [];
  const issues: string[] = [];
  for (const [path, mod] of Object.entries(modules)) {
    const parsed = PackSchema.safeParse(mod);
    if (parsed.success) packs.push(parsed.data);
    else issues.push(`内置包 ${path} 格式不符：\n${z.prettifyError(parsed.error)}`);
  }
  return { packs: packs.sort((a, b) => a.id.localeCompare(b.id)), issues };
}

export class PackStore {
  private local = new Map<string, { pack: Pack; revision: number }>();
  private changes = 0;

  private constructor(
    readonly dir: string,
    private readonly builtins: readonly Pack[],
    private readonly onChange: () => void,
  ) {}

  /** 读入本地包；issues 为需要提示的说明（内置包不合法、本地包文件损坏） */
  static async open(dataDir: string, onChange: () => void = () => undefined, builtins = loadBuiltins()): Promise<{ store: PackStore; issues: string[] }> {
    const store = new PackStore(join(dataDir, PACKS_DIR), builtins.packs, onChange);
    const issues = [...builtins.issues];
    const files = await readdir(store.dir).catch(() => [] as string[]);
    for (const f of files) {
      const id = /^([a-z0-9][a-z0-9-]*)\.json$/.exec(f)?.[1];
      if (!id) continue;
      const file = join(store.dir, f);
      let problem: string;
      try {
        const parsed = PackSchema.safeParse(JSON.parse(await readFile(file, 'utf8')));
        if (parsed.success && parsed.data.id === id && !store.isBuiltin(id)) {
          store.local.set(id, { pack: parsed.data, revision: 1 });
          continue;
        }
        problem = parsed.success ? (store.isBuiltin(id) ? '与内置包同 id' : `文件名与包 id「${parsed.data.id}」不一致`) : z.prettifyError(parsed.error);
      } catch (e) {
        problem = `不是合法 JSON：${(e as Error).message}`;
      }
      const backup = join(store.dir, `${id}.invalid-${stamp()}.json`);
      await rename(file, backup);
      issues.push(`本地包 ${f} 无法读取（${problem}），已备份到 ${backup}`);
    }
    return { store, issues };
  }

  /** 任何包变化都会递增 */
  get version(): number {
    return this.changes;
  }

  isBuiltin(id: string): boolean {
    return this.builtins.some((p) => p.id === id);
  }

  list(): PackInfo[] {
    return [
      ...this.builtins.map((pack) => ({ pack, builtin: true, revision: 0 })),
      ...[...this.local.values()].sort((a, b) => a.pack.id.localeCompare(b.pack.id)).map((l) => ({ pack: l.pack, builtin: false, revision: l.revision })),
    ];
  }

  get(id: string): PackInfo | undefined {
    return this.list().find((p) => p.pack.id === id);
  }

  /** 保存已有的本地包 */
  async save(input: unknown): Promise<PackInfo> {
    const parsed = PackSchema.safeParse(input);
    if (!parsed.success) throw new Error(`包的格式不符：\n${z.prettifyError(parsed.error)}`);
    const pack = parsed.data;
    if (this.isBuiltin(pack.id)) throw new Error('内置包是只读的，请先“复制为本地包”');
    const prev = this.local.get(pack.id);
    if (!prev) throw new Error(`本地包「${pack.id}」不存在`);
    return this.write(pack, prev.revision + 1);
  }

  /** 新建空的本地包 */
  async create(id: string, name: string): Promise<PackInfo> {
    this.checkNewId(id);
    return this.write(PackSchema.parse({ id, name: name.trim() || id }), 1);
  }

  /** 复制为本地包（内置包或本地包都可以），换成新的 id */
  async copy(fromId: string, id: string, name?: string): Promise<PackInfo> {
    const from = this.get(fromId);
    if (!from) throw new Error(`包「${fromId}」不存在`);
    this.checkNewId(id);
    return this.write({ ...structuredClone(from.pack), id, name: name?.trim() || `${from.pack.name || from.pack.id}（本地）` }, 1);
  }

  async remove(id: string): Promise<void> {
    if (this.isBuiltin(id)) throw new Error('内置包不能删除');
    if (!this.local.has(id)) throw new Error(`本地包「${id}」不存在`);
    await rename(this.file(id), join(this.dir, `${id}.deleted-${stamp()}.json`)).catch((e: NodeJS.ErrnoException) => {
      if (e.code !== 'ENOENT') throw e;
    });
    this.local.delete(id);
    this.changed();
  }

  private checkNewId(id: string): void {
    if (!PACK_ID.test(id)) throw new Error('包 id 只能含小写字母、数字和横线，以字母或数字开头，最长 40 个字符');
    if (this.get(id)) throw new Error(`已有 id 为「${id}」的包`);
  }

  private async write(pack: Pack, revision: number): Promise<PackInfo> {
    await writeJsonAtomic(this.file(pack.id), pack);
    this.local.set(pack.id, { pack, revision });
    this.changed();
    return { pack, builtin: false, revision };
  }

  private changed(): void {
    this.changes++;
    this.onChange();
  }

  private file(id: string): string {
    if (!PACK_ID.test(id)) throw new Error('包 id 不合法');
    return join(this.dir, `${id}.json`);
  }
}
