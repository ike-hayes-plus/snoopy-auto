/**
 * 研究库（SQLite，数据目录 research/名称.db）：分析模式收集的原始序列，全部保留、不设上限。
 * sources 来源 → series 序列 → items 每一条，不管从哪里看到的都只存一份；records 为自己的记录，指向对应的那一条；
 *scores 为当前版本评分的缓存，按序列存，只算新增的；slots 为近几天的成绩再按时间分段；
 * 换了评分代码或参数，先把上一版的结论存进 reports 再全部重算。
 */
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import { t } from '../../shared/i18n';
import { ALL_KINDS, byCautious, kindOf, type Research, type ResearchAct, type ResearchPeriodRow, type ResearchQuery, type ResearchRecord, type ResearchReport, type ResearchStock, type ResearchView, type SavedReport } from '../../shared/research';

export type Cell = string | number | null;
/** 一个来源此刻的整条序列；live 为实时推送的（不是订阅时补发的） */
export interface Snapshot {
  code: string;
  seq: Cell[][];
  live: boolean;
}
export interface SeriesToScore {
  id: number;
  name: string;
  vendor: string;
  kind: string;
  /** 已经结束，不会再变长 */
  closed: boolean;
  items: Cell[][];
  /** 各条的时间；补发的一批到得同时，按平常的间隔往前推算 */
  at: number[];
}
/** 给一条补的细节：road 为从头到这一条的走势，index 为其中第几条 */
export interface Detail {
  code: string;
  road: Cell[];
  index: number;
  values: Cell[];
  at: number;
}
/** [方案, 参与, 赢, 输, 投入, 输赢, 预期输赢] */
export type Score = [string, number, number, number, number, number, number];
/** [段的开始, ...同 Score] */
export type SlotScore = [number, ...Score];
type Query = Omit<ResearchQuery, 'periods'>;
/** 看板「分析」要的、能直接从库里算出来的 */
export type StoredView = Omit<ResearchView, 'params'>;

/** 近几天的成绩按这么长一段分开存；更早的只按整条序列存 */
export const SLOT_MS = 10 * 60_000;
export const KEEP_MS = 3 * 24 * 3600_000;
const slotOf = (at: number) => Math.floor(at / SLOT_MS) * SLOT_MS;

/** 隔了这么久没看到，就算前面对得上也当作新的一条 */
const STALE_MS = 3 * 3600_000;
/** 两处看到同一条的先后差不会超过这么久 */
const LATE_MS = 10_000;
const SAME_MS = 60_000;

interface Last {
  id: number;
  at: number;
  /** 每一条的第一个字段；不知道的为 null */
  key: (string | null)[];
}

const keyOf = (x: readonly Cell[] | null | undefined): string | null => (x && x[0] !== null && x[0] !== undefined ? String(x[0]) : null);
/** 同时到的一批（订阅时补发的）只知道最后一条的时间：前面的按平常的间隔往前推，不早于再前一批 */
function spread(at: readonly number[]): number[] {
  const gaps = at.slice(1).map((x, i) => x - at[i]!).filter((x) => x > 0 && x < SLOT_MS).sort((a, b) => a - b);
  const usual = gaps[gaps.length >> 1] ?? 60_000;
  const out = [...at];
  for (let end = at.length - 1; end >= 0; ) {
    let first = end;
    while (first > 0 && at[first - 1] === at[end]) first--;
    const step = first ? Math.min(usual, Math.max(0, at[end]! - at[first - 1]!) / (end - first + 1)) : usual;
    for (let i = first; i <= end; i++) out[i] = Math.round(at[end]! - step * (end - i));
    end = first - 1;
  }
  return out;
}

/** 两段走势重叠的部分一致（不知道的不算不一致） */
const agree = (a: readonly (string | null)[], b: readonly (string | null)[]) => a.every((k, i) => i >= b.length || k === null || b[i] === null || k === b[i]);

export class ResearchStore {
  private readonly db: DatabaseSync;
  /** 来源编号 → 正在进行的序列 */
  private readonly last = new Map<string, Last | null>();

  constructor(
    file: string,
    private readonly fields: readonly string[],
    private readonly kinds: Research['kinds'] = [],
  ) {
    if (file !== ':memory:') mkdirSync(dirname(file), { recursive: true });
    this.db = new DatabaseSync(file);
    this.db.exec(`PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA busy_timeout = 3000;
      CREATE TABLE IF NOT EXISTS sources (id INTEGER PRIMARY KEY, vendor TEXT NOT NULL, code TEXT NOT NULL, name TEXT NOT NULL DEFAULT '', UNIQUE (vendor, code));
      -- count 为条数，其中 holes 条不知道内容（没从头看起）；gap 为 1 时结尾可能缺几条（结束时没在看）
      CREATE TABLE IF NOT EXISTS series (id INTEGER PRIMARY KEY, source_id INTEGER NOT NULL, started INTEGER NOT NULL, updated INTEGER NOT NULL, count INTEGER NOT NULL DEFAULT 0, holes INTEGER NOT NULL DEFAULT 0, closed INTEGER NOT NULL DEFAULT 0, gap INTEGER NOT NULL DEFAULT 0);
      CREATE INDEX IF NOT EXISTS series_source ON series (source_id, id);
      CREATE TABLE IF NOT EXISTS items (series_id INTEGER NOT NULL, idx INTEGER NOT NULL, at INTEGER NOT NULL, PRIMARY KEY (series_id, idx)) WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS records (id TEXT PRIMARY KEY, source_id INTEGER NOT NULL, series_id INTEGER, idx INTEGER, grp TEXT NOT NULL, at INTEGER NOT NULL, mode TEXT, plan TEXT, amount REAL, value REAL, expected REAL) WITHOUT ROWID;
      CREATE INDEX IF NOT EXISTS records_group ON records (source_id, grp);
      CREATE INDEX IF NOT EXISTS records_item ON records (series_id, idx);
      CREATE TABLE IF NOT EXISTS scores (series_id INTEGER NOT NULL, name TEXT NOT NULL, acted INTEGER NOT NULL, wins INTEGER NOT NULL, losses INTEGER NOT NULL, amount REAL NOT NULL, value REAL NOT NULL, expected REAL NOT NULL, PRIMARY KEY (series_id, name)) WITHOUT ROWID;
      -- 近几天的成绩再按时间分段存一份（at 为段的开始），短的时间范围要按每一条的时间算；name 为空的那行 acted 是条目数
      CREATE TABLE IF NOT EXISTS slots (series_id INTEGER NOT NULL, at INTEGER NOT NULL, name TEXT NOT NULL, acted INTEGER NOT NULL, wins INTEGER NOT NULL, losses INTEGER NOT NULL, amount REAL NOT NULL, value REAL NOT NULL, expected REAL NOT NULL, PRIMARY KEY (series_id, at, name)) WITHOUT ROWID;
      CREATE INDEX IF NOT EXISTS slots_at ON slots (at);
      CREATE TABLE IF NOT EXISTS scored (series_id INTEGER PRIMARY KEY, count INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS reports (id INTEGER PRIMARY KEY, at INTEGER NOT NULL, params TEXT NOT NULL, report TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);`);
    const have = new Set(this.all<{ name: string }>('PRAGMA table_info(items)').map((c) => c.name));
    for (const f of fields) if (!have.has(f)) this.db.exec(`ALTER TABLE items ADD COLUMN "${f}"`);
  }

  close(): void {
    this.db.close();
  }

  private all<T>(sql: string, ...args: SQLInputValue[]): T[] {
    return this.db.prepare(sql).all(...args) as T[];
  }

  private tx<T>(fn: () => T): T {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const r = fn();
      this.db.exec('COMMIT');
      return r;
    } catch (e) {
      this.db.exec('ROLLBACK');
      this.last.clear(); // 没写进去的不能留在缓存里
      throw e;
    }
  }

  private sourceId(vendor: string, code: string): number {
    this.db.prepare('INSERT INTO sources (vendor, code) VALUES (?, ?) ON CONFLICT DO NOTHING').run(vendor, code);
    return this.all<{ id: number }>('SELECT id FROM sources WHERE vendor = ? AND code = ?', vendor, code)[0]!.id;
  }

  private lastOf(sourceId: number): Last | null {
    const s = this.all<{ id: number }>('SELECT id FROM series WHERE source_id = ? AND closed = 0 ORDER BY id DESC LIMIT 1', sourceId)[0];
    return s ? this.load(s.id) : null;
  }

  private load(id: number): Last {
    return { id, at: this.all<{ updated: number }>('SELECT updated FROM series WHERE id = ?', id)[0]!.updated, key: this.keyOfSeries(id) };
  }

  private keyOfSeries(id: number): (string | null)[] {
    const key: (string | null)[] = Array.from({ length: this.all<{ count: number }>('SELECT count FROM series WHERE id = ?', id)[0]!.count }, () => null);
    for (const x of this.all<{ idx: number; k: Cell }>(`SELECT idx, "${this.fields[0]}" k FROM items WHERE series_id = ?`, id)) key[x.idx - 1] = String(x.k);
    return key;
  }

  /** 补上序列里还没有的条目（知道的才写），返回新增条数 */
  private extend(last: Last, seq: readonly (readonly Cell[] | null)[], at: number): number {
    const insert = this.db.prepare(`INSERT INTO items (series_id, idx, at, ${this.fields.map((f) => `"${f}"`).join(', ')}) VALUES (?, ?, ?${', ?'.repeat(this.fields.length)})`);
    let added = 0;
    seq.forEach((x, i) => {
      if (!x || (last.key[i] ?? null) !== null) return;
      insert.run(last.id, i + 1, at, ...this.fields.map((_, k) => x[k] ?? null));
      added++;
    });
    const key = Array.from({ length: Math.max(last.key.length, seq.length) }, (_, i) => last.key[i] ?? keyOf(seq[i]));
    last.key = key;
    last.at = Math.max(last.at, at);
    this.db.prepare('UPDATE series SET updated = ?, count = ?, holes = ? WHERE id = ?').run(last.at, key.length, key.filter((k) => k === null).length, last.id);
    return added;
  }

  private open(sourceId: number, at: number, closed: boolean): Last {
    const id = Number(this.db.prepare('INSERT INTO series (source_id, started, updated, closed, gap) VALUES (?, ?, ?, ?, ?)').run(sourceId, at, at, closed ? 1 : 0, closed ? 1 : 0).lastInsertRowid);
    return { id, at, key: [] };
  }

  /** 序列结束：有的方案等结束了才评分，所以重新算 */
  private end(id: number, gap: 0 | 1): void {
    this.db.prepare('UPDATE series SET closed = 1, gap = ? WHERE id = ?').run(gap, id);
    this.db.prepare('DELETE FROM scored WHERE series_id = ?').run(id);
  }

  /** 存下各来源此刻的序列：接得上的只补新增的条目，接不上的算新的一条。返回新增的条数 */
  take(vendor: string, list: readonly Snapshot[], at: number): number {
    return this.tx(() => {
      let added = 0;
      for (const { code, seq, live } of list) {
        const slot = `${vendor}\n${code}`;
        let last = this.last.get(slot);
        if (last === undefined) last = this.lastOf(this.sourceId(vendor, code));
        const key = seq.map(keyOf);
        // 别处（自己的记录）刚把最新一条补进来，这份是稍早的：不是换了新的一条
        if (last && key.length && key.length < last.key.length && at - last.at < LATE_MS && agree(key, last.key)) continue;
        if (!last || at - last.at >= STALE_MS || key.length < last.key.length || !agree(last.key, key)) {
          if (last) this.end(last.id, live ? 0 : 1);
          last = this.open(this.sourceId(vendor, code), at, false);
        }
        added += this.extend(last, seq, at);
        this.last.set(slot, last);
      }
      return added;
    });
  }

  /**
   * 存下数据集里的记录（自己参与过的、看得更细的条目）：和收集到的是同一条时只补细节，不另存一份。
   * 同一条的判断：同一来源、时间对得上、从头开始的走势一致。按 id 记住对应关系，重复同步不会变。返回新增的条数
   */
  record(list: readonly ResearchRecord[]): number {
    return this.tx(() => {
      let added = 0;
      for (const r of list) {
        const sourceId = this.sourceId(r.vendor, r.code);
        if (r.name) this.db.prepare('UPDATE sources SET name = ? WHERE id = ? AND name <> ?').run(r.name, sourceId, r.name);
        const known = this.all<{ s: number | null; idx: number | null }>('SELECT series_id s, idx FROM records WHERE id = ?', r.id)[0];
        let seriesId = known?.s ?? null;
        if (r.index !== null && seriesId === null) {
          const slot = `${r.vendor}\n${r.code}`;
          const current = this.last.get(slot) ?? this.lastOf(sourceId);
          const road = r.road.map((k) => (k === null ? null : String(k)));
          // 不知道开头的走势什么都像：只认记录方自己的编号，也不当作正在进行的那一条
          const whole = !road.includes(null);
          const own = r.group && this.all<{ s: number }>('SELECT series_id s FROM records WHERE source_id = ? AND grp = ? AND series_id IS NOT NULL LIMIT 1', sourceId, r.group)[0]?.s;
          const same = own ? (own === current?.id ? current : this.load(own)) : undefined;
          let hit = same && agree(same.key, road) ? same : whole ? this.find(sourceId, road, r.at, current) : undefined;
          if (!hit) {
            const newest = whole && (!current || r.at >= current.at);
            hit = this.open(sourceId, r.at, !newest);
            if (newest) {
              if (current) this.end(current.id, 1);
              this.last.set(slot, hit);
            }
          } else if (hit === current) this.last.set(slot, hit);
          added += this.extend(hit, r.road.map((k) => (k === null ? null : [k])), r.at);
          seriesId = hit.id;
        }
        if (seriesId !== null && r.index !== null) {
          this.db.prepare(`UPDATE items SET ${this.fields.map((f) => `"${f}" = COALESCE(?, "${f}")`).join(', ')} WHERE series_id = ? AND idx = ?`).run(...this.fields.map((_, k) => r.values[k] ?? null), seriesId, r.index);
          this.db.prepare('DELETE FROM scored WHERE series_id = ?').run(seriesId); // 评分可能用到刚补上的细节
        }
        const a = r.act;
        this.db
          .prepare('INSERT OR REPLACE INTO records (id, source_id, series_id, idx, grp, at, mode, plan, amount, value, expected) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
          .run(r.id, sourceId, seriesId, known?.idx ?? r.index, r.group, r.at, a?.mode ?? null, a?.plan ?? null, a?.amount ?? null, a?.value ?? null, a?.expected ?? null);
      }
      return added;
    });
  }

  /** 给已有的条目补上空着的字段，不新增条目。返回还没有对应条目的，等收集到了再补 */
  detail(vendor: string, list: readonly Detail[]): Detail[] {
    return this.tx(() =>
      list.filter(({ code, road, index, values, at }) => {
        const source = this.all<{ id: number }>('SELECT id FROM sources WHERE vendor = ? AND code = ?', vendor, code)[0]?.id;
        const last = source === undefined ? null : this.last.get(`${vendor}\n${code}`) ?? this.lastOf(source);
        const empty = this.fields.map((f, k) => [f, values[k] ?? null] as const).filter(([, v]) => v !== null);
        if (!empty.length) return false;
        const hit = source === undefined ? undefined : this.find(source, road.map(String), at, last, index);
        if (!hit) return true;
        const { changes } = this.db
          .prepare(`UPDATE items SET ${empty.map(([f]) => `"${f}" = COALESCE("${f}", ?)`).join(', ')} WHERE series_id = ? AND idx = ? AND (${empty.map(([f]) => `"${f}" IS NULL`).join(' OR ')})`)
          .run(...empty.map(([, v]) => v), hit.id, index);
        if (changes) this.db.prepare('DELETE FROM scored WHERE series_id IN (SELECT id FROM series WHERE id = ? AND closed = 1)').run(hit.id);
        return false;
      }),
    );
  }

  /** 走势属于哪一条序列，min 为至少要有几条；没有为 undefined */
  private find(sourceId: number, road: (string | null)[], at: number, current: Last | null, min = 0): Last | undefined {
    const near = this.all<{ id: number }>('SELECT id FROM series WHERE source_id = ? AND holes = 0 AND started <= ? AND updated >= ? ORDER BY id DESC', sourceId, at + STALE_MS, at - STALE_MS);
    for (const s of near) {
      const last = s.id === current?.id ? current : this.load(s.id);
      if (last.key.length < min || !agree(last.key, road)) continue;
      // 那一条早就存下了这个位置：是更早的、开头碰巧一样的另一条
      const seen = this.all<{ at: number }>('SELECT at FROM items WHERE series_id = ? AND idx = ?', s.id, road.length)[0]?.at;
      if (seen !== undefined && seen < at - SAME_MS) continue;
      return last;
    }
    return undefined;
  }

  /** 同步到数据集的哪个位置了（记录的修改时间） */
  syncedTo(key: string): number {
    return Number(this.all<{ value: string }>('SELECT value FROM meta WHERE key = ?', `synced:${key}`)[0]?.value ?? 0);
  }

  setSynced(key: string, up: number): void {
    this.db.prepare('INSERT INTO meta VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value').run(`synced:${key}`, String(up));
  }

  setNames(vendor: string, names: Record<string, string>): void {
    this.tx(() => {
      for (const [code, name] of Object.entries(names)) this.db.prepare('UPDATE sources SET name = ? WHERE vendor = ? AND code = ? AND name <> ?').run(name, vendor, code, name);
    });
  }

  /** 各厂商已经收集了多少，按厂商名排 */
  stock(): ResearchStock[] {
    const rows = this.all<{ vendor: string; name: string; series: number; items: number }>(
      'SELECT src.vendor, src.name, COUNT(*) series, SUM(s.count - s.holes) items FROM series s JOIN sources src ON src.id = s.source_id WHERE s.count > 0 GROUP BY src.id ORDER BY src.vendor');
    const stock = new Map<string, ResearchStock>();
    for (const r of rows) {
      const v = stock.get(r.vendor) ?? { vendor: r.vendor, sources: 0, series: 0, items: 0, kinds: [] };
      stock.set(r.vendor, v);
      v.sources++;
      v.series += r.series;
      v.items += r.items;
      const name = kindOf(this.kinds, r.name);
      const kind = v.kinds.find((k) => k.name === name);
      if (kind) kind.sources++;
      else v.kinds.push({ name, sources: 1 });
    }
    for (const v of stock.values()) v.kinds.sort((a, b) => b.sources - a.sources);
    return [...stock.values()];
  }

  /** 一个厂商已经收集了多少 */
  totals(vendor: string): { sources: number; series: number; items: number } {
    return this.all<{ sources: number; series: number; items: number }>(
      'SELECT COUNT(DISTINCT s.source_id) sources, COUNT(*) series, COALESCE(SUM(s.count - s.holes), 0) items FROM series s JOIN sources src ON src.id = s.source_id WHERE s.count > 0 AND src.vendor = ?', vendor)[0]!;
  }

  // ───────────── 评分 ─────────────

  /** 当前评分的版本；换了版本先存下上一版的结论，再清掉重算 */
  useVersion(version: string, params: string): void {
    const meta = new Map(this.all<{ key: string; value: string }>('SELECT key, value FROM meta').map((m) => [m.key, m.value]));
    if (meta.get('version') === version) return;
    // 划分过的只存训练段的：调参数时不能看到验证段的成绩
    const old = this.report({ since: null, vendor: '', source: '', kind: ALL_KINDS, part: 'train' });
    this.tx(() => {
      if (old.rows.length) this.db.prepare('INSERT INTO reports (at, params, report) VALUES (?, ?, ?)').run(Date.now(), meta.get('params') ?? '', JSON.stringify(old));
      this.db.exec('DELETE FROM scores; DELETE FROM slots; DELETE FROM scored');
      const put = this.db.prepare('INSERT INTO meta VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value');
      put.run('version', version);
      put.run('params', params);
    });
  }

  saved(): SavedReport[] {
    return this.all<{ id: number; at: number; params: string; report: string }>('SELECT * FROM reports ORDER BY id DESC LIMIT 50').map((r) => ({ ...r, report: JSON.parse(r.report) as ResearchReport }));
  }

  /** 还没算、或算完以后又变长了的序列；没从头看起的不算（判断会和实际不同）；不知道来源名称的先不算（评分脚本要靠名称判断适不适用） */
  toScore(limit: number): SeriesToScore[] {
    const list = this.all<{ id: number; name: string; vendor: string; closed: number }>(
      `SELECT s.id, src.name, src.vendor, s.closed FROM series s JOIN sources src ON src.id = s.source_id LEFT JOIN scored d ON d.series_id = s.id
       WHERE s.count > 0 AND s.holes = 0 AND src.name <> '' AND (d.count IS NULL OR d.count <> s.count) ORDER BY s.id LIMIT ?`, limit);
    const items = this.db.prepare(`SELECT at "@at", ${this.fields.map((f) => `"${f}"`).join(', ')} FROM items WHERE series_id = ? ORDER BY idx`);
    return list.map((s) => {
      const rows = items.all(s.id) as Record<string, Cell>[];
      return { ...s, kind: kindOf(this.kinds, s.name), closed: !!s.closed, items: rows.map((r) => this.fields.map((f) => r[f] ?? null)), at: spread(rows.map((r) => Number(r['@at']))) };
    });
  }

  /** at 为各条的时间，slots 为近几天各段的成绩 [段的开始, ...成绩] */
  saveScores(list: readonly { id: number; count: number; scores: readonly Score[]; at?: readonly number[]; slots?: readonly SlotScore[] }[], now = Date.now()): void {
    this.tx(() => {
      this.db.prepare('DELETE FROM slots WHERE at < ?').run(now - KEEP_MS - SLOT_MS);
      for (const { id, count, scores, at = [], slots = [] } of list) {
        this.db.prepare('DELETE FROM slots WHERE series_id = ?').run(id);
        const put = this.db.prepare('INSERT INTO slots VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)');
        const items = new Map<number, number>();
        for (const x of at) if (x >= now - KEEP_MS) items.set(slotOf(x), (items.get(slotOf(x)) ?? 0) + 1);
        for (const [x, n] of items) put.run(id, x, '', n, 0, 0, 0, 0, 0);
        for (const s of slots) if (s[2] > 0) put.run(id, ...s);
        this.db.prepare('DELETE FROM scores WHERE series_id = ?').run(id);
        for (const s of scores) if (s[1] > 0) this.db.prepare('INSERT INTO scores VALUES (?, ?, ?, ?, ?, ?, ?, ?)').run(id, ...s);
        this.db.prepare('INSERT INTO scored VALUES (?, ?) ON CONFLICT (series_id) DO UPDATE SET count = excluded.count').run(id, count);
      }
    });
  }

  /** 训练 / 验证的分界；没划分过为 null */
  splitAt(): number | null {
    const v = this.all<{ value: string }>("SELECT value FROM meta WHERE key = 'split'")[0]?.value;
    return v === undefined ? null : Number(v);
  }

  /**
   * 按时间划分：前七成的条目用来找规则、调参数，之后的（包括以后新收的）只用来验证。
   * 分界定下来就不动，整条序列归在一段里；on 为 false 时取消划分
   */
  setSplit(on: boolean): void {
    if (!on) return void this.db.exec("DELETE FROM meta WHERE key = 'split'");
    const at = this.all<{ at: number | null }>(
      `SELECT MIN(started) at FROM (SELECT started, SUM(count - holes) OVER (ORDER BY started RANGE UNBOUNDED PRECEDING) upto, SUM(count - holes) OVER () total FROM series WHERE count > 0) WHERE upto > total * 0.7
       AND started > (SELECT MIN(started) FROM series WHERE count > 0)`)[0]!.at;
    if (at === null) throw new Error(t('数据太少，还不能划分', 'Not enough data to split yet'));
    this.db.prepare("INSERT INTO meta VALUES ('split', ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value").run(String(at));
  }

  /** 看板「分析」一次要的全部；数据多时要算大半秒，放在单独的进程里跑 */
  view({ periods, ...query }: ResearchQuery, now = Date.now()): StoredView {
    const report = this.report(query, now);
    const place = new Map(report.rows.map((r, i) => [r.name, i]));
    const at = (r: ResearchPeriodRow) => place.get(r.name) ?? place.size;
    return { report, stock: this.stock(), periods: this.periods(query, periods, now).map((l) => l.sort((a, b) => at(a) - at(b))), saved: this.saved() };
  }

  /** 各方案在几个时段（都到现在为止）的输赢次数。近几天的和更早的存在两张表里，各扫一遍，不按时段一遍遍查 */
  periods(query: Query, starts: readonly (number | null)[], now = Date.now()): ResearchPeriodRow[][] {
    const out: ResearchPeriodRow[][] = starts.map(() => []);
    const list = starts.map((since, i) => ({ i, since: since ?? 0, sql: this.select({ ...query, since }, now) }));
    for (const same of [list.filter((p) => p.sql.fine), list.filter((p) => !p.sql.fine)]) {
      if (!same.length) continue;
      // 最长的那段包含其余的，用它的条件扫
      const { fine, slots, whole, args } = same.reduce((a, b) => (b.since < a.since ? b : a)).sql;
      const sum = same.map((p, k) => {
        const inside = fine ? `c.at >= ${slotOf(p.since)}` : `s.started >= ${p.since}`;
        return `SUM(CASE WHEN ${inside} THEN c.wins ELSE 0 END) w${k}, SUM(CASE WHEN ${inside} THEN c.losses ELSE 0 END) l${k}`;
      });
      for (const r of this.all<Record<string, number> & { name: string }>(`SELECT c.name, ${sum.join(', ')} ${fine ? `${slots} AND c.name <> ''` : whole} GROUP BY c.name`, ...args))
        same.forEach((p, k) => {
          const [wins, losses] = [r[`w${k}`]!, r[`l${k}`]!];
          if (wins || losses) out[p.i]!.push({ name: r.name, wins, losses });
        });
    }
    return out;
  }

  /** 查询条件换成 SQL */
  private select(query: Query, now: number) {
    const { vendor, source, kind } = query;
    // 近几天的范围按每一条的时间算，正在进行的序列只算范围里的那一段；更早的整条序列一起算
    const fine = query.since !== null && query.since >= now - KEEP_MS;
    const slotFrom = fine ? slotOf(query.since!) : 0;
    const split = this.splitAt();
    const part = split === null ? 'all' : query.part;
    const since = part === 'test' ? Math.max(fine ? 0 : (query.since ?? 0), split!) : fine ? null : query.since;
    const until = part === 'train' ? split : null;
    const sources = this.all<{ id: number; vendor: string; name: string }>('SELECT id, vendor, name FROM sources ORDER BY name').map((s) => ({ ...s, kind: kindOf(this.kinds, s.name) }));
    const base = new Set(this.kinds.filter((k) => k.base).map((k) => k.name));
    const ofKind = (s: { kind: string }) => kind === ALL_KINDS || (kind ? s.kind === kind : !base.size || base.has(s.kind));
    const chosen = `AND src.id IN (${sources.filter(ofKind).map((s) => s.id).join(',')})`;
    const both = (at: string) => `${since === null ? '' : ` AND ${at} >= ?`}${until === null ? '' : ` AND ${at} < ?`}${vendor ? ' AND src.vendor = ?' : ''}${source ? ' AND src.name = ?' : ''} ${chosen}`;
    const where = `s.count > 0${fine ? ` AND s.updated >= ${slotFrom}` : ''}${both('s.started')}`;
    const recordWhere = `1${fine ? ` AND r.at >= ${slotFrom}` : ''}${both('r.at')}`;
    const args: SQLInputValue[] = [...(since === null ? [] : [since]), ...(until === null ? [] : [until]), ...(vendor ? [vendor] : []), ...(source ? [source] : [])];
    const from = 'series s JOIN sources src ON src.id = s.source_id';
    const slots = `FROM slots c JOIN series s ON s.id = c.series_id JOIN sources src ON src.id = s.source_id WHERE c.at >= ${slotFrom} AND ${where}`;
    const whole = `FROM scores c JOIN series s ON s.id = c.series_id JOIN sources src ON src.id = s.source_id WHERE ${where}`;
    const scores = fine
      ? `SELECT c.name, '' mode, s.id grp, MIN(c.at) at, SUM(c.acted) acted, SUM(c.wins) wins, SUM(c.losses) losses, SUM(c.amount) amount, SUM(c.value) value, SUM(c.expected) expected ${slots} AND c.name <> '' GROUP BY c.name, s.id`
      : `SELECT c.name, '' mode, s.id grp, s.started at, c.acted, c.wins, c.losses, c.amount, c.value, c.expected ${whole}`;
    return { fine, split, part, sources, ofKind, chosen, where, recordWhere, args, from, slots, whole, scores };
  }

  report(query: Query, now = Date.now()): ResearchReport {
    const { fine, split, part, sources, ofKind, chosen, where, recordWhere, args, from, slots, scores } = this.select(query, now);
    const { vendor } = query;
    const sum = this.all<{ sources: number; series: number; items: number; start: number | null; stop: number | null }>(
      fine
        ? `SELECT COUNT(DISTINCT s.source_id) sources, COUNT(DISTINCT s.id) series, COALESCE(SUM(c.acted), 0) items, MIN(c.at) start, MAX(s.updated) stop ${slots} AND c.name = ''`
        : `SELECT COUNT(DISTINCT s.source_id) sources, COUNT(*) series, COALESCE(SUM(s.count - s.holes), 0) items, MIN(s.started) start, MAX(s.updated) stop FROM ${from} WHERE ${where}`, ...args)[0]!;
    const pending = this.all<{ n: number }>(`SELECT COUNT(*) n FROM ${from} LEFT JOIN scored d ON d.series_id = s.id WHERE ${where} AND s.holes = 0 AND src.name <> '' AND (d.count IS NULL OR d.count <> s.count)`, ...args)[0]!.n;
    // 没对上序列的各算各的
    const acts = `SELECT r.plan name, r.mode, COALESCE('s' || r.series_id, r.id) grp, MIN(r.at) at, COUNT(*) acted, SUM(r.value > 0) wins, SUM(r.value < 0) losses, SUM(r.amount) amount, SUM(r.value) value, SUM(r.expected) expected
      FROM records r JOIN sources src ON src.id = r.source_id WHERE r.amount > 0 AND r.value IS NOT NULL AND ${recordWhere} GROUP BY r.plan, r.mode, COALESCE('s' || r.series_id, r.id)`;
    return {
      sources: sum.sources,
      series: sum.series,
      items: sum.items,
      pending,
      from: sum.start,
      to: sum.stop,
      split: split === null ? null : { at: split, ...this.splitItems(split, chosen, query) },
      trained: part === 'test' ? this.report({ ...query, part: 'train' }, now).rows : [],
      rows: this.compare(scores, args),
      acts: this.compare(acts, args),
      vendors: [...new Set(sources.map((x) => x.vendor))].sort(),
      sourceNames: [...new Set(sources.filter((x) => x.name && (!vendor || x.vendor === vendor) && ofKind(x)).map((x) => x.name))],
      kinds: [...new Set(this.kinds.map((k) => k.name))].filter((k) => sources.some((x) => x.kind === k)),
    };
  }

  /** 选中的来源里，分界前后各有多少条 */
  private splitItems(at: number, chosen: string, { since, vendor, source }: Query): { train: number; test: number } {
    return this.all<{ train: number; test: number }>(
      `SELECT COALESCE(SUM(CASE WHEN s.started < ? THEN s.count - s.holes END), 0) train, COALESCE(SUM(CASE WHEN s.started >= ? THEN s.count - s.holes END), 0) test
       FROM series s JOIN sources src ON src.id = s.source_id WHERE s.count > 0 AND s.started >= ?${vendor ? ' AND src.vendor = ?' : ''}${source ? ' AND src.name = ?' : ''} ${chosen}`,
      at, at, since ?? 0, ...(vendor ? [vendor] : []), ...(source ? [source] : []))[0]!;
  }

  /** 各方案的成绩。per 为每个方案在每组（序列）里的合计：name、mode、grp、at、acted、wins、losses、amount、value、expected */
  private compare(per: string, args: SQLInputValue[]): ResearchAct[] {
    // 前后两半按时间分：两半的高低对不上，多半是运气
    const half = (n: number, f: string) => `SUM(CASE WHEN h = ${n} THEN ${f} ELSE 0 END)`;
    const rows = this.all<Record<string, number> & { name: string; mode: string }>(
      `WITH per AS (${per}), groups AS (SELECT grp, ROW_NUMBER() OVER (ORDER BY MIN(at), grp) k, COUNT(*) OVER () total FROM per GROUP BY grp),
       halves AS (SELECT per.*, CASE WHEN k <= total / 2 THEN 1 ELSE 2 END h FROM per JOIN groups USING (grp))
       SELECT name, mode, SUM(acted) acted, SUM(wins) wins, SUM(losses) losses, SUM(amount) amount, SUM(value) value, SUM(expected) expected, SUM(amount > 0) n,
         SUM(value * value) vv, SUM(value * amount) va, SUM(amount * amount) aa, ${half(1, 'value')} v1, ${half(1, 'amount')} a1, ${half(2, 'value')} v2, ${half(2, 'amount')} a2
       FROM halves GROUP BY mode, name`, ...args);
    const rate100 = (v: number, a: number) => (a ? (100 * v) / a : null);
    return rows
      .map((r): ResearchAct => {
        // 同一条序列里的输赢互相牵连，误差按序列算（比率估计的标准误）
        const rate = r.amount ? r.value! / r.amount : 0;
        const spread = Math.max(0, r.vv! - 2 * rate * r.va! + rate * rate * r.aa!);
        return {
          name: r.name, mode: r.mode, acted: r.acted!, wins: r.wins!, losses: r.losses!, amount: r.amount!, value: r.value!,
          per100: rate100(r.value!, r.amount!),
          margin: r.n! > 1 ? (196 * Math.sqrt((spread * r.n!) / (r.n! - 1))) / r.amount! : null,
          expected: rate100(r.expected!, r.amount!),
          firstHalf: rate100(r.v1!, r.a1!),
          secondHalf: rate100(r.v2!, r.a2!),
        };
      })
      .sort(byCautious);
  }

  /** 全部原始条目，逐行给出（导出 CSV 用，数据多时不整份放进内存） */
  *lines(): Generator<Cell[]> {
    yield ['vendor', 'source', 'code', 'series', 'index', 'at', ...this.fields, 'gap', 'mode', 'plan', 'amount', 'net'];
    const q = this.db.prepare(
      `SELECT src.vendor, src.name, src.code, s.id, i.idx, i.at, ${this.fields.map((f) => `i."${f}"`).join(', ')}, s.gap, r.mode, r.plan, r.amount, r.value
       FROM items i JOIN series s ON s.id = i.series_id JOIN sources src ON src.id = s.source_id LEFT JOIN records r ON r.series_id = i.series_id AND r.idx = i.idx ORDER BY i.series_id, i.idx`);
    q.setReturnArrays(true);
    for (const r of q.iterate()) yield r as unknown as Cell[];
  }
}
