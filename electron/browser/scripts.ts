/**
 * 用户脚本注入。
 *
 * - 用户代码包在 async 函数里执行，可用 snoopy.log / warn / error 写执行日志（经 Playwright binding 回传，校验后截断）。
 * - beforeLoad：addInitScript 安装，之后每个新文档都先于页面代码执行；同时在当前文档执行一次。
 *   同一脚本按内容版本去重：版本未变不重复安装；修改后替换旧的 init script。
 *   同一文档内用 window 标记防重复执行（修改后的新版本会在当前文档再执行一次，刷新页面后只保留新版本）。
 * - now：在当前文档立即执行，返回值交给调用方。
 * - 运行数据：snoopy.set(key, value, { ttl }) / snoopy.get(key) / snoopy.del(key)，均返回 Promise；
 *   写入出错（数据名不合法、过大等）时 Promise 失败，并在执行日志中提示（同一错误 5 秒内只提示一次）。
 * - snoopy.account：当前账号名（未配置账号时为空字符串）。
 * - snoopy.pixels(ctx, x, y, w, h)：读 Canvas 原始像素。页面里的 getImageData 带指纹噪声（边缘像素低位会变），
 *   按精确颜色判断时用这个。
 * - 持久数据集：snoopy.dataset(name).add(row) / update(id, patch) / get(id) / list({ limit })，按方案保存到磁盘；
 *   get / list 返回记录字段（含 id），出错同上。
 */
import { createHash } from 'node:crypto';
import type { Disposable, Frame, Page } from 'playwright-core';
import { z } from 'zod';
import type { LogLevel } from '../../shared/ipc';
import type { UserScript } from '../../shared/types';
import { MAX_LIST, type Datasets } from '../datasets';
import { resolveFrame } from '../runner/targets';
import type { RuntimeData } from '../runtime-data';
import { RAW_PIXELS } from './fingerprint-mask';

const LOG_BINDING = '__snoopyScriptLog';
const DATA_BINDING = '__snoopyData';
const DATASET_BINDING = '__snoopyDataset';
const WARN_DEDUPE_MS = 5000;

const DataCallSchema = z.discriminatedUnion('op', [
  z.object({ op: z.literal('set'), script: z.string().max(200), key: z.string().max(200), value: z.unknown(), ttl: z.number().optional() }),
  z.object({ op: z.literal('get'), script: z.string().max(200), key: z.string().max(200) }),
  z.object({ op: z.literal('del'), script: z.string().max(200), key: z.string().max(200) }),
]);
const DatasetCallSchema = z.discriminatedUnion('op', [
  z.object({ op: z.literal('add'), script: z.string().max(200), name: z.string().max(200), row: z.unknown() }),
  z.object({ op: z.literal('update'), script: z.string().max(200), name: z.string().max(200), id: z.unknown(), patch: z.unknown() }),
  z.object({ op: z.literal('get'), script: z.string().max(200), name: z.string().max(200), id: z.unknown() }),
  z.object({ op: z.literal('list'), script: z.string().max(200), name: z.string().max(200), limit: z.number().int().min(1).max(MAX_LIST).optional() }),
]);
const MAX_LOG = 4000;

const LogSchema = z.object({
  script: z.string().max(200),
  level: z.enum(['info', 'warn', 'error']),
  text: z.string(),
});

function versionOf(s: UserScript): string {
  return createHash('sha1').update(JSON.stringify([s.code, s.scope, s.name])).digest('hex').slice(0, 10);
}

/** 页面内的 snoopy 日志对象 */
function prelude(name: string, account: string): string {
  return `const snoopy = (() => {
  const fmt = (a) => { if (typeof a === 'string') return a; try { return JSON.stringify(a); } catch { return String(a); } };
  const send = (level, args) => { try { window.${LOG_BINDING}?.({ script: ${JSON.stringify(name)}, level, text: args.map(fmt).join(' ').slice(0, ${MAX_LOG}) }); } catch {} };
  const data = (op, key, rest) => window.${DATA_BINDING} ? window.${DATA_BINDING}({ op, script: ${JSON.stringify(name)}, key: String(key), ...rest }) : Promise.reject(new Error('运行数据不可用'));
  const ds = (op, name, rest) => window.${DATASET_BINDING} ? window.${DATASET_BINDING}({ op, script: ${JSON.stringify(name)}, name: String(name), ...rest }) : Promise.reject(new Error('数据集不可用'));
  return {
    account: ${JSON.stringify(account)},
    dataset: (name) => ({
      add: (row) => ds('add', name, { row }),
      update: (id, patch) => ds('update', name, { id, patch }),
      get: (id) => ds('get', name, { id }),
      list: (opts) => ds('list', name, { limit: opts && opts.limit }),
    }),
    pixels: (ctx, x, y, w, h) => ctx.getImageData(x, y, w, h, { ${JSON.stringify(RAW_PIXELS)}: true }),
    log: (...a) => send('info', a), warn: (...a) => send('warn', a), error: (...a) => send('error', a),
    set: (key, value, opts) => data('set', key, { value, ttl: opts && opts.ttl }),
    get: (key) => data('get', key, {}),
    del: (key) => data('del', key, {}),
  };
})();`;
}

/** 页面加载前注入用：带作用范围判断与同文档防重复 */
export function initCode(s: UserScript, account = ''): string {
  const key = JSON.stringify(`__snoopyScript_${s.id}`);
  return `(async () => {
${s.scope === 'top' ? 'if (window.top !== window) return;' : ''}
if (window[${key}] === ${JSON.stringify(versionOf(s))}) return;
window[${key}] = ${JSON.stringify(versionOf(s))};
${prelude(s.name, account)}
try {
${s.code}
} catch (e) { snoopy.error('脚本出错：' + (e && e.stack || e)); }
})();`;
}

/** 立即执行用：错误抛给调用方 */
function evalCode(s: UserScript, account: string): string {
  return `(async () => {
${prelude(s.name, account)}
${s.code}
})()`;
}

/** 脚本在哪些框架里执行：所有框架；或指定的那一层（包里的脚本为入口框架，空为顶层页面） */
async function framesFor(page: Page, s: UserScript): Promise<Frame[]> {
  if (s.scope === 'all') return page.frames();
  if (!s.framePath.length) return [page.mainFrame()];
  const frame = await resolveFrame(page, s.framePath);
  if (!frame) throw new Error(`脚本「${s.name}」所在的框架（${s.framePath.join(' → ')}）还没有出现`);
  return [frame];
}

/** ms = 0 不限时 */
function withTimeout<T>(p: Promise<T>, ms: number, what: string): Promise<T> {
  if (ms <= 0) return p;
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(`${what}超时（${ms}ms）`)), ms);
    p.then(
      (v) => (clearTimeout(t), resolve(v)),
      (e) => (clearTimeout(t), reject(e)),
    );
  });
}

export class ScriptHost {
  private installed = new Map<string, { version: string; disposable: Disposable; auto: boolean }>();

  private lastWarn = new Map<string, number>();

  private constructor(
    private readonly page: Page,
    private readonly onLog: (level: LogLevel, message: string) => void,
    private readonly account: string,
  ) {}

  /** @param data 运行数据（随浏览器存在）；为 null 时页面里的 snoopy.set/get/del 会失败 */
  static async attach(
    page: Page,
    onLog: (level: LogLevel, message: string) => void,
    data: RuntimeData | null = null,
    getDatasets: () => Datasets | null = () => null,
    account = '',
  ): Promise<ScriptHost> {
    const host = new ScriptHost(page, onLog, account);
    await page.exposeBinding(LOG_BINDING, (_source, payload: unknown) => {
      const p = LogSchema.safeParse(payload);
      if (p.success) onLog(p.data.level, `[脚本「${p.data.script || '未命名'}」] ${p.data.text.slice(0, MAX_LOG)}`);
    });
    await page.exposeBinding(DATA_BINDING, (_source, payload: unknown) => host.dataCall(data, payload));
    await page.exposeBinding(DATASET_BINDING, (_source, payload: unknown) => host.datasetCall(getDatasets(), payload));
    return host;
  }

  private datasetCall(store: Datasets | null, payload: unknown): unknown {
    const p = DatasetCallSchema.safeParse(payload);
    if (!p.success) throw new Error('数据集调用参数不正确');
    const call = p.data;
    if (!store) throw new Error('数据集不可用');
    try {
      switch (call.op) {
        case 'add':
          return store.add(call.name, call.row).row;
        case 'update':
          return store.update(call.name, call.id, call.patch).row;
        case 'get':
          return store.get(call.name, call.id)?.row;
        case 'list':
          return store.rows(call.name, call.limit ?? 100).map((r) => r.row);
      }
    } catch (e) {
      this.warnOnce(`[脚本「${call.script || '未命名'}」] ${(e as Error).message}`);
      throw e;
    }
  }

  /** 同一提示 5 秒内只写一次日志 */
  private warnOnce(message: string): void {
    const now = Date.now();
    if ((this.lastWarn.get(message) ?? 0) + WARN_DEDUPE_MS < now) {
      this.lastWarn.set(message, now);
      this.onLog('warn', message);
    }
  }

  private dataCall(data: RuntimeData | null, payload: unknown): unknown {
    const p = DataCallSchema.safeParse(payload);
    if (!p.success) throw new Error('运行数据调用参数不正确');
    const call = p.data;
    if (!data) throw new Error('运行数据不可用');
    try {
      switch (call.op) {
        case 'set':
          data.set(call.key, call.value, call.ttl);
          return undefined;
        case 'get':
          return data.get(call.key)?.value;
        case 'del':
          data.delete(call.key);
          return undefined;
      }
    } catch (e) {
      this.warnOnce(`[脚本「${call.script || '未命名'}」] ${(e as Error).message}`);
      throw e;
    }
  }

  /**
   * 应用脚本。beforeLoad 返回 undefined；now 返回各 frame 的返回值（仅顶层时为单值）。
   * @param auto 由“打开浏览器时自动注入”安装（取消勾选后可被 syncAuto 移除）
   */
  async apply(s: UserScript, timeoutMs: number, auto = false): Promise<unknown> {
    if (!s.code.trim()) throw new Error(`脚本「${s.name}」没有内容`);
    const label = `执行脚本「${s.name}」`;

    if (s.timing === 'now') {
      const frames = await framesFor(this.page, s);
      const results = await withTimeout(Promise.all(frames.map((f) => f.evaluate(evalCode(s, this.account)))), timeoutMs, label);
      return s.scope === 'top' ? results[0] : results;
    }

    const version = versionOf(s);
    const prev = this.installed.get(s.id);
    const code = initCode(s, this.account);
    if (prev?.version !== version) {
      await prev?.disposable.dispose().catch(() => undefined);
      const disposable = await this.page.addInitScript({ content: code });
      this.installed.set(s.id, { version, disposable, auto });
    } else if (!auto) {
      prev.auto = false; // 流程步骤显式应用后不再随自动注入设置移除
    }
    // 当前文档也执行一次（同版本不会重复执行）
    const frames = await framesFor(this.page, s).catch(() => [] as Frame[]);
    await withTimeout(
      Promise.all(frames.map((f) => f.evaluate(code).catch(() => undefined))),
      timeoutMs,
      label,
    );
    return undefined;
  }

  /** 按配置同步“自动注入”的脚本：新增/修改的安装，取消或删除的移除 */
  async syncAuto(scripts: readonly UserScript[]): Promise<void> {
    const wanted = scripts.filter((s) => s.autoInject && s.timing === 'beforeLoad' && s.code.trim());
    for (const [id, entry] of this.installed) {
      if (entry.auto && !wanted.some((s) => s.id === id)) {
        await entry.disposable.dispose().catch(() => undefined);
        this.installed.delete(id);
      }
    }
    for (const s of wanted) {
      const prev = this.installed.get(s.id);
      if (prev?.version === versionOf(s)) continue;
      await this.apply(s, 5000, prev ? prev.auto : true).catch((e) => this.onLog('warn', `自动注入脚本「${s.name}」失败：${(e as Error).message}`));
    }
  }
}
