/**
 * 包的存储（主进程）。包由用户新建、复制、随方案导入，或直接把文件夹放进来（如 git clone），产品本身不带包。
 *
 * 每个包是数据目录 packs/<id>/ 下的一个文件夹：
 * - pack.json：包的内容，脚本只记元数据和 file（相对路径，如 "scripts/判定.js"）；也可以直接写 code
 * - scripts/*.js：脚本代码，一个脚本一个文件，便于手改和放进 git
 * 一个仓库可以放多个包（包集合）：packs/<集合名>/<id>/，集合文件夹自己没有 pack.json、一级子文件夹里有。
 *
 * - 文件夹里的文件改了自动重新读入（防抖 300ms），内容真有变化才递增 revision、通知界面；
 *   读不了的包（JSON 写坏、格式不符）只提示，不改名不移动，继续用上次读到的版本，改好后自动恢复。
 * - 应用保存时先写脚本文件再原子写 pack.json，删掉不再引用的脚本文件；脚本文件名沿用上次的，git 里看得清改动。
 * - 删除包把文件夹改名为 <id>.deleted-<时间>；导入方案覆盖时旧文件夹改名为 <id>.replaced-<时间>（名字带点，不会被当成包读入）。
 * - version 在任何包变化时递增，供有效配置的缓存判断。
 * - 从 git 安装：浅克隆到 packs 下的隐藏临时文件夹，读出包、确认可信后改名放进来（根目录有 pack.json 为单个包，
 *   放到 packs/<id>/；否则一级子文件夹里的包作为集合，放到 packs/<仓库名>/）。文件夹就是 git 仓库，
 *   更新即在里面 pull（只快进，集合里的包一起更新）。仓库地址从 .git/config 读，界面据此显示来源和“更新”。
 * - zip：导出把包（连同它 requires 的包）按 <id>/pack.json + scripts/ 打包；导入解压到隐藏临时文件夹再读，
 *   布局同 git 仓库（单个包或集合，外面可以多包一层文件夹，如 GitHub 的 Download ZIP），逐个装到 packs/<id>/。
 *   没有来源，不能“更新”：导入新的 zip 即覆盖（旧文件夹改名保留）。
 */
import { execFile } from 'node:child_process';
import { watch, type FSWatcher } from 'node:fs';
import { access, mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { basename, dirname, join, relative, resolve, sep } from 'node:path';
import { isDeepStrictEqual, promisify } from 'node:util';
import { strToU8, unzipSync, zipSync } from 'fflate';
import { z } from 'zod';
import { t } from '../shared/i18n';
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

/** 跑 git（不弹凭据输入：私有仓库要先在系统里配好凭据）；没装 git 时给出说明 */
async function git(args: string[], cwd?: string): Promise<string> {
  try {
    const { stdout } = await promisify(execFile)('git', args, { cwd, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' }, timeout: 120_000 });
    return stdout.trim();
  } catch (e) {
    const err = e as NodeJS.ErrnoException & { stderr?: string };
    if (err.code === 'ENOENT') throw new Error(t('没有找到 git：从 git 安装、更新包需要先安装 git', 'git not found: installing or updating packs from git requires git'));
    throw new Error(t(`git ${args[0]} 失败：${(err.stderr || err.message).trim()}`, `git ${args[0]} failed: ${(err.stderr || err.message).trim()}`));
  }
}

/** 装的是固定的标签或提交（不在分支上） */
const pinned = async (repo: string) => (await git(['rev-parse', '--abbrev-ref', 'HEAD'], repo)) === 'HEAD';

/** 一段提交的标题，新的在前 */
const subjects = async (repo: string, range: string) => (await git(['log', '--no-merges', '--format=%s', range], repo)).split('\n').filter(Boolean);

/** 「仓库地址#分支或标签」拆开；地址和分支都不能以 - 开头（免得被 git 当成选项） */
export function parseGitSpec(spec: string): { url: string; ref?: string } {
  const s = spec.trim();
  const i = s.lastIndexOf('#');
  const url = (i < 0 ? s : s.slice(0, i)).trim();
  const ref = i < 0 ? undefined : s.slice(i + 1).trim() || undefined;
  if (!url || url.startsWith('-') || ref?.startsWith('-')) throw new Error(t('仓库地址写法不对，如 https://github.com/someone/pack.git 或 …pack.git#v1.0.0', 'Invalid repository URL; use e.g. https://github.com/someone/pack.git or …pack.git#v1.0.0'));
  return { url, ref };
}

/** 包文件夹是 git 仓库时 origin 的地址 */
async function gitSource(folder: string): Promise<string | undefined> {
  const config = await readFile(join(folder, '.git', 'config'), 'utf8').catch(() => '');
  return /\[remote "origin"\][^[]*?^\s*url\s*=\s*(.+)$/m.exec(config)?.[1]?.trim();
}

type Read = { pack: Pack; files: Map<string, string>; source?: string } | { problem: string };
/** 读到的包和它在哪：folder 为包文件夹，repo 为它所在的 git 仓库（单个包就是 folder，集合里的是集合文件夹） */
type Located = Read & { folder: string; repo: string };

const hasPackFile = (folder: string) => access(join(folder, PACK_FILE)).then(() => true, () => false);

/**
 * 改名文件夹。Windows 上文件夹里有文件正被打开（自动重读、杀毒软件、git）时改名会报 EPERM / EBUSY，
 * 稍等重试，最多约 2 秒
 */
async function renameDir(from: string, to: string): Promise<void> {
  for (let i = 0; ; i++) {
    try {
      return await rename(from, to);
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code;
      if (i >= 20 || (code !== 'EPERM' && code !== 'EBUSY' && code !== 'EACCES')) throw e;
      await new Promise((r) => setTimeout(r, 100));
    }
  }
}

/** 解压的上限：防止恶意压缩包撑满磁盘 */
const ZIP_MAX_BYTES = 50 * 1024 * 1024;
const ZIP_MAX_FILES = 5000;

/** 包在哪读到的，用于报错 */
type Origin = 'repo' | 'zip';
const inOrigin = (o: Origin) => (o === 'repo' ? t('仓库', 'the repository') : t('压缩包', 'the zip file'));

/**
 * 读出一个文件夹里的包：根目录有 pack.json 是单个包，否则一级子文件夹里的包（集合）。
 * sameFolderName：集合里的文件夹名必须等于包 id（git 集合原样放进 packs，文件夹名就是包的位置）
 */
async function readPacksIn(root: string, origin: Origin, sameFolderName: boolean): Promise<Pack[]> {
  const names = await collectionPacks(root);
  const single = !names.length;
  const packs: Pack[] = [];
  for (const folder of single ? [root] : names.map((n) => join(root, n))) {
    const r = await readPackFolder(folder);
    if ('problem' in r) {
      throw new Error(single
        ? t(`${inOrigin(origin)}里的包读不了（${r.problem}）`, `Can't read the pack in ${inOrigin(origin)} (${r.problem})`)
        : t(`${inOrigin(origin)}里的包「${basename(folder)}」读不了（${r.problem}）`, `Can't read pack "${basename(folder)}" in ${inOrigin(origin)} (${r.problem})`));
    }
    if (sameFolderName && !single && r.pack.id !== basename(folder)) {
      throw new Error(t(`${inOrigin(origin)}里的文件夹「${basename(folder)}」与包 id「${r.pack.id}」不一致`, `Folder "${basename(folder)}" in ${inOrigin(origin)} doesn't match pack id "${r.pack.id}"`));
    }
    if (packs.some((p) => p.id === r.pack.id)) throw new Error(t(`${inOrigin(origin)}里有两个 id 都是「${r.pack.id}」的包`, `${inOrigin(origin)} contains two packs with id "${r.pack.id}"`));
    packs.push(r.pack);
  }
  return packs;
}

/** 把 zip 解压到 dest：只要普通文件，路径不能跳出 dest；跳过 macOS 的附带文件 */
async function unzipTo(file: string, dest: string): Promise<void> {
  let entries: Record<string, Uint8Array>;
  let total = 0;
  let count = 0;
  const tooBig = new Error(t('压缩包太大（解压后超过 50MB 或 5000 个文件）', 'The zip file is too large (over 50 MB or 5000 files when extracted)'));
  try {
    entries = unzipSync(await readFile(file), {
      filter: (f) => {
        total += f.originalSize;
        if (++count > ZIP_MAX_FILES || total > ZIP_MAX_BYTES) throw tooBig;
        return true;
      },
    });
  } catch (e) {
    if (e === tooBig || (e as NodeJS.ErrnoException).code === 'ENOENT') throw e;
    throw new Error(t(`不是有效的 zip 文件（${(e as Error).message}）`, `Not a valid zip file (${(e as Error).message})`));
  }
  for (const [name, data] of Object.entries(entries)) {
    const parts = name.replace(/\\/g, '/').split('/');
    if (name.endsWith('/') || parts.some((p) => p === '__MACOSX') || parts.at(-1) === '.DS_Store') continue;
    if (parts[0] === '' || /^[a-z]:$/i.test(parts[0]!) || parts.some((p) => p === '..')) {
      throw new Error(t(`压缩包里的路径不安全：${name}`, `Unsafe path in the zip file: ${name}`));
    }
    const path = join(dest, ...parts.filter((p) => p && p !== '.'));
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, data);
  }
}

/** zip 里包所在的根：根上就是包（或集合）；否则根上只有一个文件夹时进去找（如 GitHub 的 Download ZIP 多包一层） */
async function zipRoot(dir: string): Promise<string> {
  if ((await hasPackFile(dir)) || (await collectionPacks(dir)).length) return dir;
  const subs = (await readdir(dir, { withFileTypes: true })).filter((d) => d.isDirectory());
  if (subs.length === 1) {
    const inner = join(dir, subs[0]!.name);
    if ((await hasPackFile(inner)) || (await collectionPacks(inner)).length) return inner;
  }
  throw new Error(t('压缩包里没有包：要有 pack.json，或一级文件夹里有 pack.json', 'No pack in the zip file: it needs a pack.json, or top-level folders that contain one'));
}

/** 包写到磁盘时的样子：脚本文件名（沿用 prevFiles 里的）和不带代码的 pack.json 内容 */
function layout(pack: Pack, prevFiles: Map<string, string>): { files: Map<string, string>; onDisk: unknown } {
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
  const onDisk = { ...pack, scripts: pack.scripts.map(({ code: _code, ...s }) => ({ ...s, file: files.get(s.id) })) };
  return { files, onDisk };
}

/** 包集合（自己没有 pack.json）里的包文件夹名 */
async function collectionPacks(folder: string): Promise<string[]> {
  if (await hasPackFile(folder)) return [];
  const subs = await readdir(folder, { withFileTypes: true }).catch(() => []);
  const names: string[] = [];
  for (const s of subs) if (s.isDirectory() && PACK_ID.test(s.name) && (await hasPackFile(join(folder, s.name)))) names.push(s.name);
  return names.sort();
}

/** 读一个包文件夹；problem 为读不了的原因 */
export async function readPackFolder(folder: string): Promise<Read> {
  let raw: unknown;
  try {
    raw = JSON.parse(await readFile(join(folder, PACK_FILE), 'utf8'));
  } catch (e) {
    const err = e as NodeJS.ErrnoException;
    return { problem: err.code === 'ENOENT' ? t(`没有 ${PACK_FILE}`, `No ${PACK_FILE}`) : t(`${PACK_FILE} 不是合法 JSON：${err.message}`, `${PACK_FILE} is not valid JSON: ${err.message}`) };
  }
  // 脚本的 file 换成代码；记下 id → 文件名，保存时沿用
  const files = new Map<string, string>();
  if (raw && typeof raw === 'object' && Array.isArray((raw as { scripts?: unknown }).scripts)) {
    for (const s of (raw as { scripts: Record<string, unknown>[] }).scripts) {
      if (!s || typeof s !== 'object' || typeof s.file !== 'string') continue;
      const path = resolve(folder, s.file);
      // 包可能来自别人：脚本文件必须在包文件夹里
      if (!path.startsWith(resolve(folder) + sep)) return { problem: t(`脚本文件 ${s.file} 不在包文件夹里`, `Script file ${s.file} is outside the pack folder`) };
      try {
        s.code = await readFile(path, 'utf8');
      } catch (e) {
        return { problem: t(`读不了脚本文件 ${s.file}：${(e as Error).message}`, `Can't read script file ${s.file}: ${(e as Error).message}`) };
      }
      if (typeof s.id === 'string') files.set(s.id, relative(folder, path).split(sep).join('/'));
    }
  }
  const parsed = PackSchema.safeParse(raw);
  if (!parsed.success) return { problem: z.prettifyError(parsed.error) };
  return { pack: parsed.data, files, source: await gitSource(folder) };
}

export class PackStore {
  private local = new Map<string, { pack: Pack; revision: number; files: Map<string, string>; source?: string; folder: string; repo: string }>();
  private changes = 0;
  /** 每个包上次的问题，同一问题只提示一次 */
  private problems = new Map<string, string>();
  private watcher: FSWatcher | null = null;
  private timer: NodeJS.Timeout | null = null;
  /** 正在写的次数：写的过程中文件不完整，监听到的变化等写完再读 */
  private writing = 0;
  /** 写过的次数：重读期间应用自己写过，读到的可能是旧内容，丢掉重读 */
  private writes = 0;
  /** 有新提交的仓库（文件夹 → 新提交的标题），检查更新时得到 */
  private updates = new Map<string, string[]>();
  /** 同一仓库不能同时跑两个 git 命令：检查与更新排队 */
  private gitQueue: Promise<unknown> = Promise.resolve();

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

  /** 包文件夹路径（集合里的包在集合文件夹下；新包放在 packs/<id>/） */
  folder(id: string): string {
    if (!PACK_ID.test(id)) throw new Error(t('包 id 不合法', 'Invalid pack id'));
    return this.local.get(id)?.folder ?? join(this.dir, id);
  }

  /** 任何包变化都会递增 */
  get version(): number {
    return this.changes;
  }

  list(): PackInfo[] {
    return [...this.local.keys()].sort().map((id) => this.get(id)!);
  }

  get(id: string): PackInfo | undefined {
    const l = this.local.get(id);
    if (!l) return undefined;
    const updates = l.source ? this.updates.get(l.repo) : undefined;
    return { pack: l.pack, revision: l.revision, ...(l.source && { source: l.source }), ...(updates && { updates }) };
  }

  /** 保存已有的包 */
  async save(input: unknown): Promise<PackInfo> {
    const parsed = PackSchema.safeParse(input);
    if (!parsed.success) throw new Error(t(`包的格式不符：\n${z.prettifyError(parsed.error)}`, `Invalid pack format:\n${z.prettifyError(parsed.error)}`));
    const pack = parsed.data;
    const prev = this.local.get(pack.id);
    if (!prev) throw new Error(t(`包「${pack.id}」不存在`, `Pack "${pack.id}" does not exist`));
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
    if (!from) throw new Error(t(`包「${fromId}」不存在`, `Pack "${fromId}" does not exist`));
    await this.checkNewId(id);
    return this.write({ ...structuredClone(from.pack), id, name: name?.trim() || t(`${from.pack.name || from.pack.id}（副本）`, `${from.pack.name || from.pack.id} (copy)`) }, 1);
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

  /**
   * 从 git 仓库安装包（spec 为「地址」或「地址#分支或标签」）。仓库根目录有 pack.json 是单个包，
   * 否则一级子文件夹里的包作为集合一起装。读出包后先交给 confirm（确认来源可信），不同意返回 null；
   * 本机已有同 id 的包时报错。
   */
  async installFromGit(spec: string, confirm: (packs: Pack[]) => Promise<boolean>): Promise<PackInfo[] | null> {
    const { url, ref } = parseGitSpec(spec);
    const tmp = join(this.dir, `.git-install-${stamp()}`);
    try {
      await git(['clone', '--depth', '1', ...(ref ? ['--branch', ref] : []), '--', url, tmp]);
      const single = await hasPackFile(tmp);
      const packs = await readPacksIn(tmp, 'repo', true);
      // 集合放在 packs/<仓库名>/
      const target = single ? join(this.dir, packs[0]!.id) : join(this.dir, basename(url).replace(/\.git$/i, '').toLowerCase());
      const check = async () => {
        for (const { id } of packs) {
          if (this.get(id)) throw new Error(this.get(id)!.source
            ? t(`本机已有包「${id}」，要换新版本请点“更新”`, `Pack "${id}" is already installed; click "Update" to get a newer version`)
            : t(`本机已有包「${id}」：先删除本机的再安装`, `Pack "${id}" already exists locally: delete it first, then install`));
          if (single) await this.checkNewId(id);
        }
        if (!single) {
          const name = basename(target);
          if (!PACK_ID.test(name)) throw new Error(t(`仓库名「${name}」只能含小写字母、数字和横线`, `Repository name "${name}" may contain only lowercase letters, digits and hyphens`));
          if ((await readdir(this.dir)).includes(name)) throw new Error(t(`packs 目录里已有文件夹「${name}」`, `The packs folder already contains a folder named "${name}"`));
        }
      };
      await check();
      if (!(await confirm(packs))) return null;
      await check();
      this.writing++;
      this.writes++;
      try {
        await renameDir(tmp, target);
      } finally {
        this.writing--;
      }
      await this.reload();
      return packs.map((p) => this.get(p.id)!);
    } finally {
      await rm(tmp, { recursive: true, force: true });
    }
  }

  private queueGit<T>(fn: () => Promise<T>): Promise<T> {
    const task = this.gitQueue.then(fn);
    this.gitQueue = task.catch(() => undefined);
    return task;
  }

  /**
   * 检查从 git 安装的包：取回各仓库当前分支的新提交，不改动包文件。固定在标签上的跳过。
   * found 为有新提交的仓库（fresh：和上次检查的结果不同），errors 为检查失败的原因
   */
  checkUpdates(): Promise<{ found: { ids: string[]; commits: string[]; fresh: boolean }[]; errors: string[] }> {
    return this.queueGit(async () => {
      const repos = new Map<string, string[]>();
      for (const [id, l] of this.local) if (l.source) repos.set(l.repo, [...(repos.get(l.repo) ?? []), id]);
      for (const repo of this.updates.keys()) if (!repos.has(repo)) this.updates.delete(repo);
      const found: { ids: string[]; commits: string[]; fresh: boolean }[] = [];
      const errors: string[] = [];
      for (const [repo, ids] of repos) {
        try {
          if (await pinned(repo)) continue;
          await git(['fetch', '--quiet'], repo);
          const commits = await subjects(repo, 'HEAD..@{upstream}');
          const fresh = !isDeepStrictEqual(this.updates.get(repo), commits);
          if (commits.length) {
            this.updates.set(repo, commits);
            found.push({ ids: ids.sort(), commits, fresh });
          } else this.updates.delete(repo);
        } catch (e) {
          errors.push(`${ids.sort().join('、')}：${(e as Error).message}`);
        }
      }
      return { found, errors };
    });
  }

  /** 更新从 git 安装的包：拉取当前分支（只快进）后重新读入；集合里的包一起更新。commits 为拉到的新提交的标题 */
  updateFromGit(id: string): Promise<{ info: PackInfo; commits: string[] }> {
    return this.queueGit(() => this.pull(id));
  }

  private async pull(id: string): Promise<{ info: PackInfo; commits: string[] }> {
    const entry = this.local.get(id);
    if (!entry?.source) throw new Error(t(`包「${id}」不是从 git 安装的`, `Pack "${id}" was not installed from git`));
    const folder = entry.repo;
    if (await pinned(folder)) {
      throw new Error(t(`包「${id}」装的是固定的标签或提交，不能更新；要换版本，删除后按新的标签重新安装`, `Pack "${id}" is pinned to a tag or commit and can't be updated; to change versions, delete it and reinstall with the new tag`));
    }
    const before = await git(['rev-parse', 'HEAD'], folder);
    await git(['pull', '--ff-only'], folder);
    const commits = await subjects(folder, `${before}..HEAD`);
    this.updates.delete(folder);
    await this.reload();
    const problem = this.problems.get(id);
    if (problem) throw new Error(t(`更新后的包读不了（${problem}），继续用更新前读到的版本`, `Can't read the updated pack (${problem}); keeping the version loaded before the update`));
    return { info: this.get(id)!, commits };
  }

  /** 读出 zip 里的包（不安装）：解压到隐藏临时文件夹，读完删掉 */
  async readZip(file: string): Promise<Pack[]> {
    const tmp = join(this.dir, `.zip-import-${stamp()}`);
    try {
      await unzipTo(file, tmp);
      return await readPacksIn(await zipRoot(tmp), 'zip', false);
    } finally {
      await rm(tmp, { recursive: true, force: true });
    }
  }

  /** 把包连同它（递归）requires 的本机包打成 zip：<id>/pack.json + <id>/scripts/*.js；返回 zip 内容和包 id */
  exportZip(id: string): { zip: Uint8Array; ids: string[] } {
    const ids: string[] = [];
    const visit = (i: string) => {
      const entry = this.local.get(i);
      if (!entry || ids.includes(i)) return;
      ids.push(i);
      for (const r of Object.keys(entry.pack.requires)) visit(r);
    };
    if (!this.local.has(id)) throw new Error(t(`包「${id}」不存在`, `Pack "${id}" does not exist`));
    visit(id);
    const tree: Record<string, Uint8Array> = {};
    for (const i of ids) {
      const { pack, files: prev } = this.local.get(i)!;
      const { files, onDisk } = layout(pack, prev);
      tree[`${i}/${PACK_FILE}`] = strToU8(`${JSON.stringify(onDisk, null, 2)}\n`);
      for (const s of pack.scripts) tree[`${i}/${files.get(s.id)}`] = strToU8(s.code);
    }
    return { zip: zipSync(tree, { level: 6 }), ids };
  }

  async remove(id: string): Promise<void> {
    if (!this.local.has(id)) throw new Error(t(`包「${id}」不存在`, `Pack "${id}" does not exist`));
    await this.moveAway(id, 'deleted');
    this.local.delete(id);
    this.changed();
  }

  private async checkNewId(id: string): Promise<void> {
    if (!PACK_ID.test(id)) throw new Error(t('包 id 只能含小写字母、数字和横线，以字母或数字开头，最长 40 个字符', 'Pack id may contain only lowercase letters, digits and hyphens, must start with a letter or digit, and be at most 40 characters'));
    if (this.get(id)) throw new Error(t(`已有 id 为「${id}」的包`, `A pack with id "${id}" already exists`));
    // 文件夹在但读不了（正在手改）时也不能占用
    if ((await readdir(this.dir)).includes(id)) throw new Error(t(`packs 目录里已有文件夹「${id}」`, `The packs folder already contains a folder named "${id}"`));
  }

  private async moveAway(id: string, why: 'deleted' | 'replaced'): Promise<void> {
    this.writing++;
    this.writes++;
    try {
      const folder = this.folder(id);
      await renameDir(folder, join(dirname(folder), `${id}.${why}-${stamp()}`)).catch((e: NodeJS.ErrnoException) => {
        if (e.code !== 'ENOENT') throw e;
      });
    } finally {
      this.writing--;
    }
  }

  /** 写入包文件夹：脚本文件（沿用上次的文件名）→ 删掉不再引用的 → 原子写 pack.json */
  private async write(pack: Pack, revision: number): Promise<PackInfo> {
    const folder = this.folder(pack.id);
    const { files, onDisk } = layout(pack, this.local.get(pack.id)?.files ?? new Map<string, string>());
    const kept = new Set([...files.values()].map((f) => f.toLowerCase()));
    this.writing++;
    this.writes++;
    try {
      await mkdir(join(folder, SCRIPTS_DIR), { recursive: true });
      for (const s of pack.scripts) await writeFile(join(folder, files.get(s.id)!), s.code);
      for (const f of await readdir(join(folder, SCRIPTS_DIR))) {
        if (f.endsWith('.js') && !kept.has(`${SCRIPTS_DIR}/${f}`.toLowerCase())) await rm(join(folder, SCRIPTS_DIR, f));
      }
      await writeJsonAtomic(join(folder, PACK_FILE), onDisk);
    } finally {
      this.writing--;
    }
    const prev = this.local.get(pack.id);
    this.local.set(pack.id, { pack, revision, files, source: prev?.source, folder, repo: prev?.repo ?? folder });
    this.problems.delete(pack.id);
    this.changed();
    return { pack, revision };
  }

  /** 读一遍 packs 目录里的每个包文件夹，包括集合里的（只读，不改内存） */
  private async read(): Promise<Map<string, Located>> {
    const out = new Map<string, Located>();
    const put = (id: string, r: Located) => {
      const other = out.get(id);
      out.set(id, other
        ? { problem: t(`包 id 重复：${relative(this.dir, other.folder)} 和 ${relative(this.dir, r.folder)}`, `Duplicate pack id: ${relative(this.dir, other.folder)} and ${relative(this.dir, r.folder)}`), folder: other.folder, repo: other.repo }
        : r);
    };
    const entries = await readdir(this.dir, { withFileTypes: true }).catch(() => []);
    for (const e of entries) {
      if (!e.isDirectory() || !PACK_ID.test(e.name)) continue;
      const folder = join(this.dir, e.name);
      const names = await collectionPacks(folder);
      if (!names.length) {
        put(e.name, { ...(await readPackFolder(folder)), folder, repo: folder });
        continue;
      }
      const source = await gitSource(folder);
      for (const n of names) {
        const r = await readPackFolder(join(folder, n));
        put(n, { ...r, ...('pack' in r && { source }), folder: join(folder, n), repo: folder });
      }
    }
    return out;
  }

  /** 把读到的结果与内存比对、更新；返回新出现的问题 */
  private apply(read: Map<string, Located>): string[] {
    const issues: string[] = [];
    let changed = false;
    const seen = new Set(read.keys());
    for (const [id, r] of read) {
      const prev = this.local.get(id);
      const problem = 'problem' in r ? r.problem : r.pack.id !== id ? t(`文件夹名与包 id「${r.pack.id}」不一致`, `Folder name doesn't match pack id "${r.pack.id}"`) : '';
      if (problem) {
        if (this.problems.get(id) !== problem) issues.push(prev
          ? t(`包「${id}」读不了（${problem}），继续用上次读到的版本；改好后自动重新读入`, `Can't read pack "${id}" (${problem}); keeping the last loaded version. It will reload automatically once fixed`)
          : t(`包「${id}」读不了（${problem}）；改好后自动重新读入`, `Can't read pack "${id}" (${problem}). It will reload automatically once fixed`));
        this.problems.set(id, problem);
        continue;
      }
      this.problems.delete(id);
      const ok = r as Exclude<Read, { problem: string }> & Located;
      if (prev && isDeepStrictEqual(prev.pack, ok.pack) && prev.source === ok.source) {
        Object.assign(prev, { files: ok.files, folder: ok.folder, repo: ok.repo });
        continue;
      }
      this.local.set(id, { pack: ok.pack, revision: (prev?.revision ?? 0) + 1, files: ok.files, source: ok.source, folder: ok.folder, repo: ok.repo });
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
          this.take(read);
        })
        .catch(() => undefined);
    }, RELOAD_DEBOUNCE_MS);
  }

  /** 立即重新读入（文件是应用以外的程序改的，如 git pull） */
  private async reload(): Promise<void> {
    this.take(await this.read());
  }

  private take(read: Map<string, Located>): void {
    const before = this.changes;
    for (const m of this.apply(read)) this.onIssue(m);
    if (this.changes !== before) this.onChange();
  }

  private changed(): void {
    this.changes++;
    this.onChange();
  }
}
