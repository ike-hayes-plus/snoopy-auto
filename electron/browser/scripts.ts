/**
 * 用户脚本注入。
 *
 * - 用户代码包在 async 函数里执行，可用 snoopy.log / warn / error 写执行日志（经 Playwright binding 回传，校验后截断）。
 * - beforeLoad：addInitScript 安装，之后每个新文档都先于页面代码执行；同时在当前文档执行一次。
 *   同一脚本按内容版本去重：版本未变不重复安装；修改后替换旧的 init script。
 *   同一文档内用 window 标记防重复执行（修改后的新版本会在当前文档再执行一次，刷新页面后只保留新版本）。
 * - now：在当前文档立即执行，返回值交给调用方。
 */
import { createHash } from 'node:crypto';
import type { Disposable, Frame, Page } from 'playwright-core';
import { z } from 'zod';
import type { LogLevel } from '../../shared/ipc';
import type { UserScript } from '../../shared/types';

const LOG_BINDING = '__snoopyScriptLog';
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
function prelude(name: string): string {
  return `const snoopy = (() => {
  const fmt = (a) => { if (typeof a === 'string') return a; try { return JSON.stringify(a); } catch { return String(a); } };
  const send = (level, args) => { try { window.${LOG_BINDING}?.({ script: ${JSON.stringify(name)}, level, text: args.map(fmt).join(' ').slice(0, ${MAX_LOG}) }); } catch {} };
  return { log: (...a) => send('info', a), warn: (...a) => send('warn', a), error: (...a) => send('error', a) };
})();`;
}

/** 页面加载前注入用：带作用范围判断与同文档防重复 */
export function initCode(s: UserScript): string {
  const key = JSON.stringify(`__snoopyScript_${s.id}`);
  return `(async () => {
${s.scope === 'top' ? 'if (window.top !== window) return;' : ''}
if (window[${key}] === ${JSON.stringify(versionOf(s))}) return;
window[${key}] = ${JSON.stringify(versionOf(s))};
${prelude(s.name)}
try {
${s.code}
} catch (e) { snoopy.error('脚本出错：' + (e && e.stack || e)); }
})();`;
}

/** 立即执行用：错误抛给调用方 */
function evalCode(s: UserScript): string {
  return `(async () => {
${prelude(s.name)}
${s.code}
})()`;
}

function framesFor(page: Page, s: UserScript): Frame[] {
  return s.scope === 'top' ? [page.mainFrame()] : page.frames();
}

function withTimeout<T>(p: Promise<T>, ms: number, what: string): Promise<T> {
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

  private constructor(
    private readonly page: Page,
    private readonly onLog: (level: LogLevel, message: string) => void,
  ) {}

  static async attach(page: Page, onLog: (level: LogLevel, message: string) => void): Promise<ScriptHost> {
    const host = new ScriptHost(page, onLog);
    await page.exposeBinding(LOG_BINDING, (_source, payload: unknown) => {
      const p = LogSchema.safeParse(payload);
      if (p.success) onLog(p.data.level, `[脚本「${p.data.script || '未命名'}」] ${p.data.text.slice(0, MAX_LOG)}`);
    });
    return host;
  }

  /**
   * 应用脚本。beforeLoad 返回 undefined；now 返回各 frame 的返回值（仅顶层时为单值）。
   * @param auto 由“打开浏览器时自动注入”安装（取消勾选后可被 syncAuto 移除）
   */
  async apply(s: UserScript, timeoutMs: number, auto = false): Promise<unknown> {
    if (!s.code.trim()) throw new Error(`脚本「${s.name}」没有内容`);
    const label = `执行脚本「${s.name}」`;

    if (s.timing === 'now') {
      const results = await withTimeout(Promise.all(framesFor(this.page, s).map((f) => f.evaluate(evalCode(s)))), timeoutMs, label);
      return s.scope === 'top' ? results[0] : results;
    }

    const version = versionOf(s);
    const prev = this.installed.get(s.id);
    const code = initCode(s);
    if (prev?.version !== version) {
      await prev?.disposable.dispose().catch(() => undefined);
      const disposable = await this.page.addInitScript({ content: code });
      this.installed.set(s.id, { version, disposable, auto });
    } else if (!auto) {
      prev.auto = false; // 流程步骤显式应用后不再随自动注入设置移除
    }
    // 当前文档也执行一次（同版本不会重复执行）
    await withTimeout(
      Promise.all(framesFor(this.page, s).map((f) => f.evaluate(code).catch(() => undefined))),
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
