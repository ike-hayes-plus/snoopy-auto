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
 * - 导出可选择清空密码类变量的值；导入校验后作为新方案加入（不覆盖现有方案）。
 */
import { randomBytes } from 'node:crypto';
import { access, readdir, readFile, rename } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { z } from 'zod';
import type { LoadResult } from './config-store';
import { LEGACY_CONFIG_FILE, loadConfigFile, saveConfigFile, writeJsonAtomic } from './config-store';
import type { SchemeMeta, WorkspaceState } from '../shared/ipc';
import { AppConfigSchema, createDefaultConfig, type AppConfig } from '../shared/types';

const INDEX_FILE = 'app.json';
const SCHEMES_DIR = 'schemes';
export const SCHEME_ID = /^[a-z0-9]{6,32}$/;
export const EXPORT_FORMAT = 'snoopy-scheme';
const MAX_NAME = 40;

const IndexSchema = z.object({
  version: z.literal(1).default(1),
  activeId: z.string(),
  schemes: z.array(z.object({ id: z.string().regex(SCHEME_ID), name: z.string() })).min(1),
});
type Index = z.infer<typeof IndexSchema>;

const ExportSchema = z.object({ format: z.literal(EXPORT_FORMAT), version: z.literal(1), name: z.string(), config: z.unknown() });

const newId = () => randomBytes(6).toString('hex');
const stamp = () => new Date().toISOString().replace(/[:.]/g, '-');
const exists = (file: string) => access(file).then(() => true, () => false);

function cleanName(name: string): string {
  const n = name.replace(/\s+/g, ' ').trim().slice(0, MAX_NAME);
  if (!n) throw new Error('方案名称不能为空');
  return n;
}

export class Workspace {
  private constructor(
    readonly dataDir: string,
    private index: Index,
  ) {}

  /** 打开数据目录；必要时迁移旧配置或重建索引。issue 为需要提示用户的说明 */
  static async open(dataDir: string): Promise<{ workspace: Workspace; issue?: string }> {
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
        return { workspace: new Workspace(dataDir, index) };
      } catch {
        const backup = join(dataDir, `app.invalid-${stamp()}.json`);
        await rename(indexFile, backup);
        const ws = await Workspace.rebuild(dataDir);
        return { workspace: ws, issue: `方案列表文件损坏，已按 schemes 目录重建（原文件备份到 ${backup}），方案名称需重新设置` };
      }
    }

    // 首次使用多方案：迁移旧 config.json
    const legacy = join(dataDir, LEGACY_CONFIG_FILE);
    const id = newId();
    let issue: string | undefined;
    let config = createDefaultConfig();
    if (await exists(legacy)) {
      const r = await loadConfigFile(legacy);
      config = r.config;
      issue = r.issue;
    }
    const ws = new Workspace(dataDir, { version: 1, activeId: id, schemes: [{ id, name: '默认方案' }] });
    await saveConfigFile(ws.file(id), config);
    await ws.persist();
    if (await exists(legacy)) await rename(legacy, join(dataDir, 'config.migrated.json'));
    return { workspace: ws, issue };
  }

  private static async rebuild(dataDir: string): Promise<Workspace> {
    const dir = join(dataDir, SCHEMES_DIR);
    const files = await readdir(dir).catch(() => [] as string[]);
    const ids = files.map((f) => /^([a-z0-9]{6,32})\.json$/.exec(f)?.[1]).filter((x): x is string => !!x);
    if (!ids.length) {
      const id = newId();
      const ws = new Workspace(dataDir, { version: 1, activeId: id, schemes: [{ id, name: '默认方案' }] });
      await saveConfigFile(ws.file(id), createDefaultConfig());
      await ws.persist();
      return ws;
    }
    const ws = new Workspace(dataDir, { version: 1, activeId: ids[0]!, schemes: ids.map((id, i) => ({ id, name: `方案 ${i + 1}` })) });
    await ws.persist();
    return ws;
  }

  state(): WorkspaceState {
    return structuredClone({ activeId: this.index.activeId, schemes: this.index.schemes });
  }

  get activeId(): string {
    return this.index.activeId;
  }

  meta(id: string): SchemeMeta {
    const m = this.index.schemes.find((s) => s.id === id);
    if (!SCHEME_ID.test(id) || !m) throw new Error('方案不存在');
    return m;
  }

  file(id: string): string {
    if (!SCHEME_ID.test(id)) throw new Error('方案 id 不合法');
    return join(this.dataDir, SCHEMES_DIR, `${id}.json`);
  }

  async load(id: string): Promise<LoadResult> {
    this.meta(id);
    return loadConfigFile(this.file(id));
  }

  async save(id: string, input: unknown): Promise<AppConfig> {
    this.meta(id);
    return saveConfigFile(this.file(id), input);
  }

  async setActive(id: string): Promise<void> {
    this.meta(id);
    this.index.activeId = id;
    await this.persist();
  }

  /** 新建方案（不切换）；config 为空时用默认配置 */
  async create(name: string, config: AppConfig = createDefaultConfig()): Promise<SchemeMeta> {
    const meta = { id: newId(), name: this.uniqueName(cleanName(name)) };
    await saveConfigFile(this.file(meta.id), config);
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
    if (id === this.index.activeId) throw new Error('不能删除当前方案，请先切换到其他方案');
    const file = this.file(id);
    if (await exists(file)) await rename(file, file.replace(/\.json$/, `.deleted-${stamp()}.json`));
    this.index.schemes = this.index.schemes.filter((s) => s.id !== id);
    await this.persist();
  }

  async exportTo(id: string, path: string, includeSecrets: boolean): Promise<void> {
    const { name } = this.meta(id);
    const { config } = await this.load(id);
    if (!includeSecrets) {
      const secret = new Set(config.variables.filter((v) => v.kind === 'secret').map((v) => v.id));
      config.variables = config.variables.map((v) => (secret.has(v.id) ? { ...v, value: '' } : v));
      config.accounts = config.accounts.map((a) => ({ ...a, values: Object.fromEntries(Object.entries(a.values).filter(([k]) => !secret.has(k))) }));
    }
    await writeJsonAtomic(path, { format: EXPORT_FORMAT, version: 1, name, config });
  }

  /** 导入为新方案；支持导出格式与裸配置 JSON */
  async importFrom(path: string): Promise<SchemeMeta> {
    let json: unknown;
    try {
      json = JSON.parse(await readFile(path, 'utf8'));
    } catch (e) {
      throw new Error(`无法读取方案文件：${(e as Error).message}`);
    }
    const wrapped = ExportSchema.safeParse(json);
    const parsed = AppConfigSchema.safeParse(wrapped.success ? wrapped.data.config : json);
    if (!parsed.success) throw new Error(`方案文件格式不符：\n${z.prettifyError(parsed.error)}`);
    const name = wrapped.success ? wrapped.data.name : basename(path).replace(/(\.snoopy)?\.json$/i, '');
    return this.create(name || '导入的方案', parsed.data);
  }

  private uniqueName(name: string, exceptId?: string): string {
    const taken = new Set(this.index.schemes.filter((s) => s.id !== exceptId).map((s) => s.name));
    if (!taken.has(name)) return name;
    for (let i = 2; ; i++) if (!taken.has(`${name} (${i})`)) return `${name} (${i})`;
  }

  private persist(): Promise<void> {
    return writeJsonAtomic(join(this.dataDir, INDEX_FILE), this.index);
  }
}
