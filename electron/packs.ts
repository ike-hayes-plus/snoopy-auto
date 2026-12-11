/**
 * 包的存储（主进程）：数据目录 packs/<id>.json，原子写；读不了的文件备份为 <id>.invalid-<时间>.json 并提示；
 * 删除只把文件改名为 <id>.deleted-<时间>.json；导入方案时覆盖的旧包改名为 <id>.replaced-<时间>.json。
 * 包由用户新建、复制或随方案导入，产品本身不带包。
 * 每次保存包，它的 revision 递增；version 在任何包变化时递增，供有效配置的缓存判断。
 */
import { readdir, readFile, rename } from 'node:fs/promises';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import { PACK_ID, PackSchema, type Pack, type PackInfo } from '../shared/types';
import { writeJsonAtomic } from './config-store';

const PACKS_DIR = 'packs';
const stamp = () => new Date().toISOString().replace(/[:.]/g, '-');

export class PackStore {
  private local = new Map<string, { pack: Pack; revision: number }>();
  private changes = 0;

  private constructor(
    readonly dir: string,
    private readonly onChange: () => void,
  ) {}

  /** 读入包；issues 为需要提示的说明（文件损坏） */
  static async open(dataDir: string, onChange: () => void = () => undefined): Promise<{ store: PackStore; issues: string[] }> {
    const store = new PackStore(join(dataDir, PACKS_DIR), onChange);
    const issues: string[] = [];
    const files = await readdir(store.dir).catch(() => [] as string[]);
    for (const f of files) {
      const id = /^([a-z0-9][a-z0-9-]*)\.json$/.exec(f)?.[1];
      if (!id) continue;
      const file = join(store.dir, f);
      let problem: string;
      try {
        const parsed = PackSchema.safeParse(JSON.parse(await readFile(file, 'utf8')));
        if (parsed.success && parsed.data.id === id) {
          store.local.set(id, { pack: parsed.data, revision: 1 });
          continue;
        }
        problem = parsed.success ? `文件名与包 id「${parsed.data.id}」不一致` : z.prettifyError(parsed.error);
      } catch (e) {
        problem = `不是合法 JSON：${(e as Error).message}`;
      }
      const backup = join(store.dir, `${id}.invalid-${stamp()}.json`);
      await rename(file, backup);
      issues.push(`包 ${f} 无法读取（${problem}），已备份到 ${backup}`);
    }
    return { store, issues };
  }

  /** 任何包变化都会递增 */
  get version(): number {
    return this.changes;
  }

  list(): PackInfo[] {
    return [...this.local.values()].sort((a, b) => a.pack.id.localeCompare(b.pack.id)).map((l) => ({ pack: l.pack, revision: l.revision }));
  }

  get(id: string): PackInfo | undefined {
    return this.list().find((p) => p.pack.id === id);
  }

  /** 保存已有的包 */
  async save(input: unknown): Promise<PackInfo> {
    const parsed = PackSchema.safeParse(input);
    if (!parsed.success) throw new Error(`包的格式不符：\n${z.prettifyError(parsed.error)}`);
    const pack = parsed.data;
    const prev = this.local.get(pack.id);
    if (!prev) throw new Error(`包「${pack.id}」不存在`);
    return this.write(pack, prev.revision + 1);
  }

  /** 新建空的包 */
  async create(id: string, name: string): Promise<PackInfo> {
    this.checkNewId(id);
    return this.write(PackSchema.parse({ id, name: name.trim() || id }), 1);
  }

  /** 复制一个包，换成新的 id */
  async copy(fromId: string, id: string, name?: string): Promise<PackInfo> {
    const from = this.get(fromId);
    if (!from) throw new Error(`包「${fromId}」不存在`);
    this.checkNewId(id);
    return this.write({ ...structuredClone(from.pack), id, name: name?.trim() || `${from.pack.name || from.pack.id}（副本）` }, 1);
  }

  /** 本机已有同 id、内容不同的包（导入方案前询问用户是否覆盖） */
  conflicts(packs: Pack[]): PackInfo[] {
    return packs.flatMap((p) => {
      const prev = this.get(p.id);
      return prev && !isDeepStrictEqual(prev.pack, p) ? [prev] : [];
    });
  }

  /** 装上导入方案带来的包：本机没有就新建；内容相同不动；不同时 replace 才覆盖（旧文件改名保留） */
  async install(pack: Pack, replace: boolean): Promise<void> {
    const prev = this.get(pack.id);
    if (prev && (!replace || isDeepStrictEqual(prev.pack, pack))) return;
    if (prev) {
      await rename(this.file(pack.id), join(this.dir, `${pack.id}.replaced-${stamp()}.json`)).catch((e: NodeJS.ErrnoException) => {
        if (e.code !== 'ENOENT') throw e;
      });
    }
    await this.write(pack, prev ? prev.revision + 1 : 1);
  }

  async remove(id: string): Promise<void> {
    if (!this.local.has(id)) throw new Error(`包「${id}」不存在`);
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
    return { pack, revision };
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
