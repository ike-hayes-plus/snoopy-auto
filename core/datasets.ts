/**
 * 持久数据集：保存在磁盘上的记录表（如抓取的结果、操作记录），跨浏览器会话、跨重启保留。
 *
 * - 按名称分发（DatasetRouter）：被引用的包声明了的数据集存在 datasets/pack-<包id>/，引用同一个包的方案写进同一份；
 *   其他数据集按方案存在 datasets/<方案id>/。页面脚本、计算脚本、界面共用这一个路由。
 * - 每个数据集一个 JSONL 文件 <名称>.jsonl，每行一条完整记录 { id, at, up, src, row }（src 为首次写入的方案 id）；
 *   新增和修改都追加一行（同步写入，崩溃不丢已确认的写入），读取时同一 id 以最后一行为准、保持首次出现的顺序。
 * - 冗余行过多时整体重写（先写临时文件再改名）。超过条数上限时，最早的一成移到 archive/<名称>.jsonl：
 *   不再读入内存，也不参与列表、统计和导出，但不会丢。
 * - 首次访问时才读入内存；单条大小、条数、数据集个数都有上限，防止页面脚本写爆磁盘和内存。
 */
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { DatasetInfo, DatasetRow } from '../shared/ipc';
import { t } from '../shared/i18n';

/** 数据集的读写（DatasetStore 与 DatasetRouter 都实现） */
export interface Datasets {
  list(): DatasetInfo[];
  add(name: string, row: unknown): DatasetRow;
  update(name: string, id: unknown, patch: unknown): DatasetRow;
  get(name: string, id: unknown): DatasetRow | undefined;
  rows(name: string, limit?: number): DatasetRow[];
  clear(name: string): void;
}

export const MAX_DATASET_ROWS = 100_000;
export const MAX_ROW_BYTES = 16 * 1024;
export const MAX_DATASETS = 50;
/** 页面脚本与界面单次读取的条数上限 */
export const MAX_LIST = 5000;
/** 数据集名：同运行数据名，另外不能含文件名非法字符 */
const NAME = /^[^\s.{}/\\:*?"<>|]{1,64}$/;

export class DatasetError extends Error {}

interface Table {
  rows: Map<string, DatasetRow>;
  /** 文件中的行数（含被覆盖的旧行） */
  lines: number;
}

export function datasetName(name: string): string {
  if (!NAME.test(name)) throw new DatasetError(t(`数据集名「${name.slice(0, 64)}」不合法：1–64 个字符，不能含空白、点、花括号和 / \\ : * ? " < > |`, `Invalid dataset name "${name.slice(0, 64)}": 1–64 characters, no whitespace, dots, braces or / \\ : * ? " < > |`));
  return name;
}

export class DatasetStore {
  private tables = new Map<string, Table>();
  private autoId = 0;

  constructor(
    readonly dir: string,
    /** 数据集有变化（新增、修改、清空） */
    private readonly onChange: (name: string) => void = () => undefined,
    private readonly now: () => number = Date.now,
    private readonly maxRows = MAX_DATASET_ROWS,
  ) {}

  list(): DatasetInfo[] {
    if (!existsSync(this.dir)) return [];
    return readdirSync(this.dir)
      .filter((f) => f.endsWith('.jsonl'))
      .map((f) => {
        const name = f.slice(0, -'.jsonl'.length);
        const rows = [...this.table(name).rows.values()];
        return { name, rows: rows.length, updatedAt: rows.reduce((m, r) => Math.max(m, r.up), 0) || statSync(join(this.dir, f)).mtimeMs };
      })
      .sort((a, b) => b.updatedAt - a.updatedAt);
  }

  /** 新增一条；row.id（字符串或数字）可省略，自动生成。id 已存在时报错。src 为写入的方案 id */
  add(name: string, row: unknown, src?: string): DatasetRow {
    const table = this.table(datasetName(name), true);
    const fields = plainObject(row, name);
    const id = fields.id === undefined ? this.nextId() : idOf(fields.id);
    if (table.rows.has(id)) throw new DatasetError(t(`数据集「${name}」中已有 id 为「${id}」的记录，修改请用 update`, `Dataset "${name}" already has a record with id "${id}"; use update to modify it`));
    const now = this.now();
    return this.write(name, table, { id, at: now, up: now, ...(src ? { src } : {}), row: { ...fields, id } });
  }

  /** 按 id 浅合并修改 */
  update(name: string, id: unknown, patch: unknown): DatasetRow {
    const table = this.table(datasetName(name));
    const key = idOf(id);
    const prev = table.rows.get(key);
    if (!prev) throw new DatasetError(t(`数据集「${name}」中没有 id 为「${key}」的记录`, `Dataset "${name}" has no record with id "${key}"`));
    return this.write(name, table, { ...prev, up: this.now(), row: { ...prev.row, ...plainObject(patch, name), id: prev.row.id } });
  }

  get(name: string, id: unknown): DatasetRow | undefined {
    return this.table(datasetName(name)).rows.get(idOf(id));
  }

  /** 最近 limit 条，按写入顺序（旧在前） */
  rows(name: string, limit = 100): DatasetRow[] {
    const all = [...this.table(datasetName(name)).rows.values()];
    return all.slice(-Math.max(1, Math.floor(limit)));
  }

  clear(name: string): void {
    rmSync(this.file(datasetName(name)), { force: true });
    rmSync(this.archive(name), { force: true });
    this.tables.delete(name);
    this.onChange(name);
  }

  private write(name: string, table: Table, rec: DatasetRow): DatasetRow {
    const line = JSON.stringify(rec);
    if (line.length > MAX_ROW_BYTES) throw new DatasetError(t(`数据集「${name}」的记录过大（${line.length} 字节，上限 ${MAX_ROW_BYTES}）`, `Record in dataset "${name}" is too large (${line.length} bytes, limit ${MAX_ROW_BYTES})`));
    mkdirSync(this.dir, { recursive: true });
    appendFileSync(this.file(name), `${line}\n`);
    table.rows.set(rec.id, rec);
    table.lines++;
    if (table.rows.size > this.maxRows || table.lines > table.rows.size * 2 + 100) this.compact(name, table);
    this.onChange(name);
    return rec;
  }

  /** 去掉被覆盖的旧行，整体重写；超过上限时先把最早的一成移到归档（成批移，不用每次新增都重写） */
  private compact(name: string, table: Table): void {
    if (table.rows.size > this.maxRows) {
      const old = [...table.rows.values()].slice(0, table.rows.size - Math.floor(this.maxRows * 0.9));
      mkdirSync(join(this.dir, 'archive'), { recursive: true });
      appendFileSync(this.archive(name), old.map((r) => `${JSON.stringify(r)}\n`).join(''));
      for (const r of old) table.rows.delete(r.id);
    }
    const file = this.file(name);
    const tmp = `${file}.tmp`;
    writeFileSync(tmp, [...table.rows.values()].map((r) => `${JSON.stringify(r)}\n`).join(''));
    renameSync(tmp, file);
    table.lines = table.rows.size;
  }

  private table(name: string, creating = false): Table {
    let table = this.tables.get(name);
    if (table) return table;
    table = { rows: new Map(), lines: 0 };
    const file = this.file(name);
    if (existsSync(file)) {
      for (const line of readFileSync(file, 'utf8').split('\n')) {
        if (!line) continue;
        table.lines++;
        try {
          const rec = JSON.parse(line) as DatasetRow;
          if (typeof rec?.id === 'string' && rec.row && typeof rec.row === 'object') table.rows.set(rec.id, rec);
        } catch {
          // 断电等造成的半行：忽略，下次重写时清掉
        }
      }
    } else if (creating && this.list().length >= MAX_DATASETS) {
      throw new DatasetError(t(`数据集已达 ${MAX_DATASETS} 个上限，无法新建「${name}」`, `Reached the limit of ${MAX_DATASETS} datasets; can't create "${name}"`));
    }
    this.tables.set(name, table);
    return table;
  }

  private file(name: string): string {
    return join(this.dir, `${name}.jsonl`);
  }

  private archive(name: string): string {
    return join(this.dir, 'archive', `${name}.jsonl`);
  }

  private nextId(): string {
    return `${this.now().toString(36)}-${(this.autoId++).toString(36)}`;
  }
}

function idOf(id: unknown): string {
  if ((typeof id === 'string' && id.length > 0 && id.length <= 200) || (typeof id === 'number' && Number.isFinite(id))) return String(id);
  throw new DatasetError(t('记录 id 应为非空字符串（200 字符以内）或数字', 'Record id must be a non-empty string (up to 200 characters) or a number'));
}

function plainObject(v: unknown, name: string): Record<string, unknown> {
  if (!v || typeof v !== 'object' || Array.isArray(v)) throw new DatasetError(t(`数据集「${name}」的记录应为对象`, `Records in dataset "${name}" must be objects`));
  try {
    return JSON.parse(JSON.stringify(v)) as Record<string, unknown>;
  } catch (e) {
    throw new DatasetError(t(`数据集「${name}」的记录无法转成 JSON：${(e as Error).message}`, `Record in dataset "${name}" can't be converted to JSON: ${(e as Error).message}`));
  }
}

/** 导出 CSV：列为 id、时间与各记录字段的并集；对象值写 JSON；带 BOM 便于 Excel 识别中文 */
export function toCsv(rows: readonly DatasetRow[]): string {
  const keys: string[] = [];
  for (const r of rows) for (const k of Object.keys(r.row)) if (k !== 'id' && !keys.includes(k)) keys.push(k);
  const cell = (v: unknown) => {
    const s = v === undefined || v === null ? '' : typeof v === 'object' ? JSON.stringify(v) : String(v);
    return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const stamp = (t: number) => new Date(t).toLocaleString('zh-CN', { hour12: false });
  const lines = [['id', t('创建时间', 'Created'), t('更新时间', 'Updated'), ...keys].map(cell).join(',')];
  for (const r of rows) lines.push([r.id, stamp(r.at), stamp(r.up), ...keys.map((k) => r.row[k])].map(cell).join(','));
  return `﻿${lines.join('\r\n')}\r\n`;
}

/** 数据集的归属：名称 → 包 id（被引用的包声明的数据集），以及包名 */
export interface DatasetRouting {
  schemeId: string;
  owners: ReadonlyMap<string, string>;
  packNames: ReadonlyMap<string, string>;
}

/** 按名称分发到方案或包的数据集目录；切换方案、包变化时更新路由，已读入的表按目录缓存 */
export class DatasetRouter implements Datasets {
  private stores = new Map<string, DatasetStore>();
  private routing: DatasetRouting = { schemeId: 'default', owners: new Map(), packNames: new Map() };
  private key = '';

  constructor(
    readonly root: string,
    private readonly onChange: () => void = () => undefined,
  ) {}

  setRouting(routing: DatasetRouting): void {
    const key = JSON.stringify([routing.schemeId, [...routing.owners], [...routing.packNames]]);
    if (key === this.key) return;
    this.key = key;
    this.routing = routing;
    this.onChange();
  }

  /** 归哪个包（null 为方案自己的） */
  owner(name: string): string | null {
    return this.routing.owners.get(name) ?? null;
  }

  list(): DatasetInfo[] {
    const { owners, packNames } = this.routing;
    const scheme = this.dir(this.routing.schemeId)
      .list()
      .map((d) => (owners.has(d.name) ? { ...d, shadowedBy: packNames.get(owners.get(d.name)!) ?? owners.get(d.name)! } : d));
    const packs = [...new Set(owners.values())].flatMap((packId) =>
      this.dir(`pack-${packId}`)
        .list()
        .filter((d) => owners.get(d.name) === packId)
        .map((d) => ({ ...d, pack: { id: packId, name: packNames.get(packId) ?? packId } })),
    );
    return [...packs, ...scheme].sort((a, b) => b.updatedAt - a.updatedAt);
  }

  add(name: string, row: unknown): DatasetRow {
    return this.store(name).add(name, row, this.routing.schemeId);
  }

  update(name: string, id: unknown, patch: unknown): DatasetRow {
    return this.store(name).update(name, id, patch);
  }

  get(name: string, id: unknown): DatasetRow | undefined {
    return this.store(name).get(name, id);
  }

  rows(name: string, limit?: number): DatasetRow[] {
    return this.store(name).rows(name, limit);
  }

  clear(name: string): void {
    this.store(name).clear(name);
  }

  private store(name: string): DatasetStore {
    const owner = this.owner(name);
    return this.dir(owner ? `pack-${owner}` : this.routing.schemeId);
  }

  private dir(sub: string): DatasetStore {
    let store = this.stores.get(sub);
    if (!store) this.stores.set(sub, (store = new DatasetStore(join(this.root, sub), () => this.onChange())));
    return store;
  }
}
