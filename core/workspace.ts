/**
 * 多方案存储。数据目录结构：
 *
 *   app.json               方案列表与当前方案
 *   schemes/<id>.json      每个方案一份完整配置（AppConfig）
 *
 * - 旧版 config.json 首次启动时迁移为“默认方案”，原文件改名为 config.migrated.json 保留。
 * - 方案 id 只含小写字母与数字（会拼进文件路径，且来自界面，必须校验）。
 * - 删除方案只把文件改名为 <id>.deleted-<时间>.json，可手动找回。
 * - app.json 损坏时备份后按 schemes/ 目录重建。
 * - 密码（见 secrets.ts）加密写盘，读出时解密；导出可选择清空密码，否则导出明文（换了电脑也能导入）；
 *   导出带上方案用到的本地包；导入校验后作为新方案加入（不覆盖现有方案），包由调用方装上。
 */
import { randomBytes } from 'node:crypto';
import { access, copyFile, readdir, readFile, rename } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { z } from 'zod';
import type { LoadResult } from './config-store';
import { loadConfigFile, saveConfigFile, writeJsonAtomic } from './config-store';
import type { SchemeMeta, WorkspaceState } from '../shared/ipc';
import { createDefaultConfig, type AppConfig, type Pack } from '../shared/types';
import { adoptLogins } from '../shared/accounts';
import { mapSecrets, SecretBox } from './secrets';
import { EXPORT_FORMAT, parseSchemeFile, type SchemeFileData } from '../shared/scheme-file';
import { parseLang, t, type Lang } from '../shared/i18n';
import { NotifySettingsSchema, type NotifySettings } from '../shared/notify';

const INDEX_FILE = 'app.json';
const SCHEMES_DIR = 'schemes';
export const SCHEME_ID = /^[a-z0-9]{6,32}$/;
const MAX_NAME = 40;

const IndexSchema = z.object({
  version: z.literal(1).default(1),
  /** 界面语言；没有时跟随系统 */
  language: z.enum(['zh', 'en']).optional(),
  /** 「分析模式」开关：用户最后的选择 */
  analysis: z.boolean().optional(),
  /** 手机通知；token 加密 */
  notify: NotifySettingsSchema.optional(),
  activeId: z.string(),
  schemes: z.array(z.object({ id: z.string().regex(SCHEME_ID), name: z.string() })).min(1),
});
type Index = z.infer<typeof IndexSchema>;

export type SchemeFile = SchemeFileData & { path: string };

/** 读出导出的方案文件 */
export async function readSchemeFile(path: string): Promise<SchemeFile> {
  let json: unknown;
  try {
    json = JSON.parse(await readFile(path, 'utf8'));
  } catch (e) {
    throw new Error(t(`无法读取方案文件：${(e as Error).message}`, `Can't read scheme file: ${(e as Error).message}`));
  }
  const file = parseSchemeFile(json);
  return { ...file, name: file.name.trim() || basename(path).replace(/(\.scheme)?\.json$/i, '') || t('导入的方案', 'Imported scheme'), path };
}

const newId = () => randomBytes(6).toString('hex');
const stamp = () => new Date().toISOString().replace(/[:.]/g, '-');
const exists = (file: string) => access(file).then(() => true, () => false);

function cleanName(name: string): string {
  const n = name.replace(/\s+/g, ' ').trim().slice(0, MAX_NAME);
  if (!n) throw new Error(t('方案名称不能为空', 'Scheme name cannot be empty'));
  return n;
}

/** 设置里的界面语言（启动时在打开数据目录之前要用）；没设或读不了返回 undefined */
export async function savedLanguage(dataDir: string): Promise<Lang | undefined> {
  const raw = await readFile(join(dataDir, INDEX_FILE), 'utf8').catch(() => '');
  try {
    return parseLang((JSON.parse(raw) as { language?: unknown }).language);
  } catch {
    return undefined;
  }
}

export class Workspace {
  private writing: Promise<void> = Promise.resolve();

  private constructor(
    readonly dataDir: string,
    private readonly box: SecretBox,
    private index: Index,
  ) {}

  /** 打开数据目录；必要时迁移旧配置或重建索引。issue 为需要提示用户的说明 */
  static async open(dataDir: string): Promise<{ workspace: Workspace; issue?: string }> {
    const box = await SecretBox.open(dataDir);
    const indexFile = join(dataDir, INDEX_FILE);
    let raw: string | null = null;
    try {
      raw = await readFile(indexFile, 'utf8');
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
    }

    if (raw !== null) {
      try {
        const index = IndexSchema.parse(JSON.parse(raw));
        if (!index.schemes.some((s) => s.id === index.activeId)) index.activeId = index.schemes[0]!.id;
        return { workspace: new Workspace(dataDir, box, index) };
      } catch {
        const backup = join(dataDir, `app.invalid-${stamp()}.json`);
        await rename(indexFile, backup);
        const ws = await Workspace.rebuild(dataDir, box);
        return { workspace: ws, issue: t(`方案列表文件损坏，已按 schemes 目录重建（原文件备份到 ${backup}），方案名称需重新设置`, `The scheme list file was corrupted and has been rebuilt from the schemes folder (original backed up to ${backup}); scheme names need to be set again`) };
      }
    }

    // 首次使用：建一个空白的默认方案
    const id = newId();
    const ws = new Workspace(dataDir, box, { version: 1, activeId: id, schemes: [{ id, name: t('默认方案', 'Default scheme') }] });
    await ws.save(id, createDefaultConfig(), false);
    await ws.persist();
    return { workspace: ws };
  }

  private static async rebuild(dataDir: string, box: SecretBox): Promise<Workspace> {
    const dir = join(dataDir, SCHEMES_DIR);
    const files = await readdir(dir).catch(() => [] as string[]);
    const ids = files.map((f) => /^([a-z0-9]{6,32})\.json$/.exec(f)?.[1]).filter((x): x is string => !!x);
    if (!ids.length) {
      const id = newId();
      const ws = new Workspace(dataDir, box, { version: 1, activeId: id, schemes: [{ id, name: t('默认方案', 'Default scheme') }] });
      await ws.save(id, createDefaultConfig(), false);
      await ws.persist();
      return ws;
    }
    const ws = new Workspace(dataDir, box, { version: 1, activeId: ids[0]!, schemes: ids.map((id, i) => ({ id, name: t(`方案 ${i + 1}`, `Scheme ${i + 1}`) })) });
    await ws.persist();
    return ws;
  }

  state(): WorkspaceState {
    return structuredClone({ activeId: this.index.activeId, schemes: this.index.schemes });
  }

  get activeId(): string {
    return this.index.activeId;
  }

  /** 保存界面语言（下次启动时用；环境变量指定的优先） */
  async setLanguage(language: Lang): Promise<void> {
    this.index.language = language;
    await this.persist();
  }

  get analysis(): boolean {
    return this.index.analysis ?? false;
  }

  /** 记住「分析模式」开关，重启后照旧 */
  async setAnalysis(on: boolean): Promise<void> {
    this.index.analysis = on;
    await this.persist();
  }

  get notify(): NotifySettings {
    const s = NotifySettingsSchema.parse(this.index.notify ?? {});
    return { ...s, token: this.box.reveal(s.token) };
  }

  async setNotify(s: NotifySettings): Promise<void> {
    this.index.notify = { ...s, token: this.box.seal(s.token) };
    await this.persist();
  }

  meta(id: string): SchemeMeta {
    const m = this.index.schemes.find((s) => s.id === id);
    if (!SCHEME_ID.test(id) || !m) throw new Error(t('方案不存在', 'Scheme does not exist'));
    return m;
  }

  file(id: string): string {
    if (!SCHEME_ID.test(id)) throw new Error(t('方案 id 不合法', 'Invalid scheme id'));
    return join(this.dataDir, SCHEMES_DIR, `${id}.json`);
  }

  async load(id: string): Promise<LoadResult> {
    this.meta(id);
    const result = await loadConfigFile(this.file(id));
    return { ...result, config: adoptLogins(mapSecrets(result.config, (v) => this.box.reveal(v))) };
  }

  /** 校验后加密密码写盘，返回明文配置；listed 为 false 时不检查方案是否已在列表里（新建方案时） */
  async save(id: string, input: unknown, listed = true): Promise<AppConfig> {
    if (listed) this.meta(id);
    return saveConfigFile(this.file(id), input, (config) => mapSecrets(config, (v) => this.box.seal(v)));
  }

  async setActive(id: string): Promise<void> {
    this.meta(id);
    this.index.activeId = id;
    await this.persist();
  }

  /** 新建方案（不切换）；config 为空时用默认配置 */
  async create(name: string, config: AppConfig = createDefaultConfig()): Promise<SchemeMeta> {
    const meta = { id: newId(), name: this.uniqueName(cleanName(name)) };
    await this.save(meta.id, config, false);
    this.index.schemes.push(meta);
    await this.persist();
    return meta;
  }

  async rename(id: string, name: string): Promise<void> {
    const m = this.meta(id);
    m.name = this.uniqueName(cleanName(name), id);
    await this.persist();
  }

  /** 删除非当前方案：文件改名保留 */
  async remove(id: string): Promise<void> {
    this.meta(id);
    if (id === this.index.activeId) throw new Error(t('不能删除当前方案，请先切换到其他方案', "Can't delete the current scheme; switch to another scheme first"));
    const file = this.file(id);
    if (await exists(file)) await rename(file, file.replace(/\.json$/, `.deleted-${stamp()}.json`));
    this.index.schemes = this.index.schemes.filter((s) => s.id !== id);
    await this.persist();
  }

  async exportTo(id: string, path: string, includeSecrets: boolean, packs: Pack[] = []): Promise<void> {
    const { name } = this.meta(id);
    const { config } = await this.load(id);
    const clear = <T extends { kind: string; value: string }>(v: T): T => (v.kind === 'secret' ? { ...v, value: '' } : v);
    await writeJsonAtomic(path, {
      format: EXPORT_FORMAT,
      version: 1,
      name,
      config: includeSecrets ? config : mapSecrets(config, () => ''),
      packs: includeSecrets ? packs : packs.map((p) => ({ ...p, variables: p.variables.map(clear) })),
    });
  }

  /** 导入为新方案（方案带的包不在这里装） */
  async importFrom(file: SchemeFile): Promise<SchemeMeta> {
    return this.create(file.name, file.config);
  }

  /** 同名的方案（导入时问要不要覆盖它） */
  findByName(name: string): SchemeMeta | undefined {
    const n = cleanName(name);
    return this.index.schemes.find((s) => s.name === n);
  }

  /** 覆盖方案的配置：原文件另存一份保留，id 不变，所以登录状态、数据集都还在 */
  async overwrite(id: string, config: AppConfig): Promise<void> {
    const file = this.file(id);
    await copyFile(file, file.replace(/\.json$/, `.replaced-${stamp()}.json`));
    await this.save(id, config);
  }

  private uniqueName(name: string, exceptId?: string): string {
    const taken = new Set(this.index.schemes.filter((s) => s.id !== exceptId).map((s) => s.name));
    if (!taken.has(name)) return name;
    for (let i = 2; ; i++) if (!taken.has(`${name} (${i})`)) return `${name} (${i})`;
  }

  /** 连着存几次时按先后写，旧的不会盖掉新的 */
  private persist(): Promise<void> {
    const write = this.writing.then(() => writeJsonAtomic(join(this.dataDir, INDEX_FILE), this.index));
    this.writing = write.catch(() => undefined);
    return write;
  }
}
