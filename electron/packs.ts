/**
 * 包的存储（主进程）。包由用户新建、复制、随方案导入，或直接把文件夹放进来（如 git clone），产品本身不带包。
 *
 * 每个包是数据目录 packs/<id>/ 下的一个文件夹：
 * - pack.json：包的内容，脚本只记元数据和 file（相对路径，如 "scripts/判定.js"）；也可以直接写 code
 * - scripts/*.js：脚本代码，一个脚本一个文件，便于手改和放进 git
 *
 * - 文件夹里的文件改了自动重新读入（防抖 300ms），内容真有变化才递增 revision、通知界面；
 *   读不了的包（JSON 写坏、格式不符）只提示，不改名不移动，继续用上次读到的版本，改好后自动恢复。
 * - 应用保存时先写脚本文件再原子写 pack.json，删掉不再引用的脚本文件；脚本文件名沿用上次的，git 里看得清改动。
 * - 删除包把文件夹改名为 <id>.deleted-<时间>；导入方案覆盖时旧文件夹改名为 <id>.replaced-<时间>（名字带点，不会被当成包读入）。
 * - version 在任何包变化时递增，供有效配置的缓存判断。
 */
import { watch, type FSWatcher } from 'node:fs';
import { mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join, relative, resolve, sep } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import { PACK_ID, PackSchema, type Pack, type PackInfo } from '../shared/types';
import { writeJsonAtomic } from './config-store';

const PACKS_DIR = 'packs';
const PACK_FILE = 'pack.json';
const SCRIPTS_DIR = 'scripts';
const RELOAD_DEBOUNCE_MS = 300;
const stamp = () => new Date().toISOString().replace(/[:.]/g, '-');

/** 脚本文件名：取脚本名，去掉文件名非法字符；空则用 id */
function scriptFileName(name: string, id: string): string {
  const base = name.replace(/[\\/:*?"<>|\s.]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60);
  return `${base || id}.js`;
}

/** 读一个包文件夹；problem 为读不了的原因 */
export async function readPackFolder(folder: string): Promise<{ pack: Pack; files: Map<string, string> } | { problem: string }> {
  let raw: unknown;
  try {
    raw = JSON.parse(await readFile(join(folder, PACK_FILE), 'utf8'));
  } catch (e) {
    const err = e as NodeJS.ErrnoException;
    return { problem: err.code === 'ENOENT' ? `没有 ${PACK_FILE}` : `${PACK_FILE} 不是合法 JSON：${err.message}` };
  }
  // 脚本的 file 换成代码；记下 id → 文件名，保存时沿用
  const files = new Map<string, string>();
  if (raw && typeof raw === 'object' && Array.isArray((raw as { scripts?: unknown }).scripts)) {
    for (const s of (raw as { scripts: Record<string, unknown>[] }).scripts) {
      if (!s || typeof s !== 'object' || typeof s.file !== 'string') continue;
      const path = resolve(folder, s.file);
      // 包可能来自别人：脚本文件必须在包文件夹里
      if (!path.startsWith(resolve(folder) + sep)) return { problem: `脚本文件 ${s.file} 不在包文件夹里` };
      try {
        s.code = await readFile(path, 'utf8');
      } catch (e) {
        return { problem: `读不了脚本文件 ${s.file}：${(e as Error).message}` };
      }
      if (typeof s.id === 'string') files.set(s.id, relative(folder, path).split(sep).join('/'));
    }
  }
  const parsed = PackSchema.safeParse(raw);
  if (!parsed.success) return { problem: z.prettifyError(parsed.error) };
  return { pack: parsed.data, files };
}

export class PackStore {
  private local = new Map<string, { pack: Pack; revision: number; files: Map<string, string> }>();
  private changes = 0;
  /** 每个包上次的问题，同一问题只提示一次 */
  private problems = new Map<string, string>();
  private watcher: FSWatcher | null = null;
  private timer: NodeJS.Timeout | null = null;
  /** 正在写的次数：写的过程中文件不完整，监听到的变化等写完再读 */
  private writing = 0;
  /** 写过的次数：重读期间应用自己写过，读到的可能是旧内容，丢掉重读 */
  private writes = 0;

  private constructor(
    readonly dir: string,
    private readonly onChange: () => void,
    private readonly onIssue: (message: string) => void,
  ) {}

  /** 读入包并开始监听；issues 为需要提示的说明 */
  static async open(
    dataDir: string,
    onChange: () => void = () => undefined,
    onIssue: (message: string) => void = () => undefined,
  ): Promise<{ store: PackStore; issues: string[] }> {
    const store = new PackStore(join(dataDir, PACKS_DIR), onChange, onIssue);
    await mkdir(store.dir, { recursive: true });
    const issues = store.apply(await store.read());
    store.watch();
    return { store, issues };
  }

  /** 停止监听（关闭数据目录、测试结束时） */
  close(): void {
    this.watcher?.close();
    this.watcher = null;
    if (this.timer) clearTimeout(this.timer);
  }

  /** 包文件夹路径 */
  folder(id: string): string {
    if (!PACK_ID.test(id)) throw new Error('包 id 不合法');
    return join(this.dir, id);
  }

  /** 任何包变化都会递增 */
  get version(): number {
    return this.changes;
  }

  list(): PackInfo[] {
    return [...this.local.values()].sort((a, b) => a.pack.id.localeCompare(b.pack.id)).map((l) => ({ pack: l.pack, revision: l.revision }));
  }

  get(id: string): PackInfo | undefined {
    const l = this.local.get(id);
    return l && { pack: l.pack, revision: l.revision };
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
    await this.checkNewId(id);
    return this.write(PackSchema.parse({ id, name: name.trim() || id }), 1);
  }

  /** 复制一个包，换成新的 id */
  async copy(fromId: string, id: string, name?: string): Promise<PackInfo> {
    const from = this.get(fromId);
    if (!from) throw new Error(`包「${fromId}」不存在`);
    await this.checkNewId(id);
    return this.write({ ...structuredClone(from.pack), id, name: name?.trim() || `${from.pack.name || from.pack.id}（副本）` }, 1);
  }

  /** 本机已有同 id、内容不同的包（导入方案前询问用户是否覆盖） */
  conflicts(packs: Pack[]): PackInfo[] {
    return packs.flatMap((p) => {
      const prev = this.get(p.id);
      return prev && !isDeepStrictEqual(prev.pack, p) ? [prev] : [];
    });
  }

  /** 装上导入方案带来的包：本机没有就新建；内容相同不动；不同时 replace 才覆盖（旧文件夹改名保留） */
  async install(pack: Pack, replace: boolean): Promise<void> {
    const prev = this.get(pack.id);
    if (prev && (!replace || isDeepStrictEqual(prev.pack, pack))) return;
    if (prev) {
      await this.moveAway(pack.id, 'replaced');
      this.local.delete(pack.id);
    }
    await this.write(pack, prev ? prev.revision + 1 : 1);
  }

  async remove(id: string): Promise<void> {
    if (!this.local.has(id)) throw new Error(`包「${id}」不存在`);
    await this.moveAway(id, 'deleted');
    this.local.delete(id);
    this.changed();
  }

  private async checkNewId(id: string): Promise<void> {
    if (!PACK_ID.test(id)) throw new Error('包 id 只能含小写字母、数字和横线，以字母或数字开头，最长 40 个字符');
    if (this.get(id)) throw new Error(`已有 id 为「${id}」的包`);
    // 文件夹在但读不了（正在手改）时也不能占用
    if ((await readdir(this.dir)).includes(id)) throw new Error(`packs 目录里已有文件夹「${id}」`);
  }

  private async moveAway(id: string, why: 'deleted' | 'replaced'): Promise<void> {
    this.writing++;
    this.writes++;
    try {
      await rename(this.folder(id), join(this.dir, `${id}.${why}-${stamp()}`)).catch((e: NodeJS.ErrnoException) => {
        if (e.code !== 'ENOENT') throw e;
      });
    } finally {
      this.writing--;
    }
  }

  /** 写入包文件夹：脚本文件（沿用上次的文件名）→ 删掉不再引用的 → 原子写 pack.json */
  private async write(pack: Pack, revision: number): Promise<PackInfo> {
    const folder = this.folder(pack.id);
    const prevFiles = this.local.get(pack.id)?.files ?? new Map<string, string>();
    const files = new Map<string, string>();
    // macOS / Windows 的文件名默认不分大小写：按小写判重，免得两个脚本写进同一个文件
    const used = new Set<string>();
    const taken = (file: string) => used.has(file.toLowerCase());
    for (const s of pack.scripts) {
      let file = prevFiles.get(s.id);
      if (!file || taken(file)) {
        const name = scriptFileName(s.name, s.id);
        file = `${SCRIPTS_DIR}/${name}`;
        for (let n = 2; taken(file); n++) file = `${SCRIPTS_DIR}/${name.replace(/\.js$/, '')}-${n}.js`;
      }
      used.add(file.toLowerCase());
      files.set(s.id, file);
    }
    this.writing++;
    this.writes++;
    try {
      await mkdir(join(folder, SCRIPTS_DIR), { recursive: true });
      for (const s of pack.scripts) await writeFile(join(folder, files.get(s.id)!), s.code);
      for (const f of await readdir(join(folder, SCRIPTS_DIR))) {
        if (f.endsWith('.js') && !taken(`${SCRIPTS_DIR}/${f}`)) await rm(join(folder, SCRIPTS_DIR, f));
      }
      const onDisk = { ...pack, scripts: pack.scripts.map(({ code: _code, ...s }) => ({ ...s, file: files.get(s.id) })) };
      await writeJsonAtomic(join(folder, PACK_FILE), onDisk);
    } finally {
      this.writing--;
    }
    this.local.set(pack.id, { pack, revision, files });
    this.problems.delete(pack.id);
    this.changed();
    return { pack, revision };
  }

  /** 读一遍 packs 目录里的每个包文件夹（只读，不改内存） */
  private async read(): Promise<Map<string, Awaited<ReturnType<typeof readPackFolder>>>> {
    const out = new Map<string, Awaited<ReturnType<typeof readPackFolder>>>();
    const entries = await readdir(this.dir, { withFileTypes: true }).catch(() => []);
    for (const e of entries) {
      if (e.isDirectory() && PACK_ID.test(e.name)) out.set(e.name, await readPackFolder(join(this.dir, e.name)));
    }
    return out;
  }

  /** 把读到的结果与内存比对、更新；返回新出现的问题 */
  private apply(read: Map<string, Awaited<ReturnType<typeof readPackFolder>>>): string[] {
    const issues: string[] = [];
    let changed = false;
    const seen = new Set(read.keys());
    for (const [id, r] of read) {
      const prev = this.local.get(id);
      const problem = 'problem' in r ? r.problem : r.pack.id !== id ? `文件夹名与包 id「${r.pack.id}」不一致` : '';
      if (problem) {
        if (this.problems.get(id) !== problem) issues.push(`包「${id}」读不了（${problem}）${prev ? '，继续用上次读到的版本' : ''}；改好后自动重新读入`);
        this.problems.set(id, problem);
        continue;
      }
      this.problems.delete(id);
      const ok = r as { pack: Pack; files: Map<string, string> };
      if (prev && isDeepStrictEqual(prev.pack, ok.pack)) {
        prev.files = ok.files;
        continue;
      }
      this.local.set(id, { pack: ok.pack, revision: (prev?.revision ?? 0) + 1, files: ok.files });
      changed = true;
    }
    for (const id of [...this.local.keys()]) {
      if (!seen.has(id)) {
        this.local.delete(id);
        changed = true;
      }
    }
    for (const id of [...this.problems.keys()]) if (!seen.has(id)) this.problems.delete(id);
    if (changed) this.changes++;
    return issues;
  }

  private watch(): void {
    try {
      this.watcher = watch(this.dir, { recursive: true }, (_event, name) => {
        // git 自己的文件变化不用管
        if (name && /(^|[\\/])\.git([\\/]|$)/.test(name)) return;
        this.scheduleReload();
      });
      this.watcher.on('error', () => this.close());
    } catch {
      // 不支持监听的文件系统：只在启动时读入
    }
  }

  private scheduleReload(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.timer = null;
      if (this.writing) return this.scheduleReload();
      const writes = this.writes;
      void this.read()
        .then((read) => {
          // 读的过程中应用自己写过：读到的可能是写之前的，丢掉重读
          if (this.writes !== writes || this.writing) return this.scheduleReload();
          const before = this.changes;
          for (const m of this.apply(read)) this.onIssue(m);
          if (this.changes !== before) this.onChange();
        })
        .catch(() => undefined);
    }, RELOAD_DEBOUNCE_MS);
  }

  private changed(): void {
    this.changes++;
    this.onChange();
  }
}
