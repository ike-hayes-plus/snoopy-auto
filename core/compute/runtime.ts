/**
 * 计算脚本运行时：一段自包含的 JS（installRuntime 的源码），在隐藏的沙箱渲染进程中安装为 __computeRun。
 * 测试中可在 Node 的 vm 里安装同一段代码，行为一致。
 *
 * 计算脚本可用：
 * - data：开始时运行数据的快照；vars：按当前账号取值的变量；account：当前账号名；observing：是否观察模式
 * - lib(名称)：引用库脚本（同步求值，同一次运行内缓存；检测循环引用）。库脚本用 exports.x = … 或 return { … } 导出
 * - log / warn(...)：写执行日志
 * - set(数据名, 值, { ttl })：写运行数据
 * - highlight([{ name, text, color }], { ms })：在页面上闪两下高亮组件再消失（默认共 4.2 秒）；页面上没有的不显示
 * - observe()：打开观察模式（同顶栏的开关），马上生效；只能打开，不能关
 * - stopFlow()：停止正在运行的流程（同顶栏的「停止」），用户再次运行前分析模式也不会自己启动流程
 * - notify(哪一种, 原因, 怎么继续)：停止投注了，按用户的设置发手机通知；种类为 profit（止盈）、loss（止损）、kicked（账号被挤）、fault（故障）；怎么继续可以不填，填了消息下面带按钮：live（关掉观察模式）、resume（解除暂停）、board（计分板清零）、start（启动流程）。观察模式、流程没在运行时不发
 * - dataset(名称).list({ limit, where: { 字段: 值 }, fields: [字段] }) / get(id) / add(row) / update(id, patch)：读写持久数据集（返回 Promise）
 * - decide({ plan, reason, ... }) → { act: true, ... }；skip(reason) → { act: false, reason }
 * 返回值经 JSON 转换后交回主进程；出错时返回错误信息（Electron 的 executeJavaScript 会丢掉异常详情）。
 */

import type { Lang } from '../../shared/i18n';

export interface ComputeJob {
  id: string;
  /** 计算脚本名（日志用） */
  script: string;
  code: string;
  /** 库脚本：名称 → 代码 */
  libs: Record<string, string>;
  data: Record<string, unknown>;
  vars: Record<string, string>;
  account: string;
  observing: boolean;
  /** 报错文字的语言（运行时在另一个环境里，用不了 t()）；宿主执行时填 */
  lang?: Lang;
}

export type ComputeOutcome = { ok: true; value: unknown } | { ok: false; error: string };

/** 宿主调用：运行时经 globalThis.__computeHost(jobId, op, args) 回到主进程 */
export type HostOp = 'log' | 'set' | 'highlight' | 'observe' | 'stopFlow' | 'notify' | 'list' | 'get' | 'add' | 'update';

/* 注意：此函数会被转成源码字符串在另一个环境执行，不能引用外部变量 */
function installRuntime(): void {
  const g = globalThis as unknown as {
    __computeHost: (jobId: string, op: string, args: unknown) => Promise<unknown>;
    __computeRun: (job: ComputeJob) => Promise<ComputeOutcome>;
  };
  const fmt = (a: unknown) => {
    if (typeof a === 'string') return a;
    try {
      return JSON.stringify(a);
    } catch {
      return String(a);
    }
  };
  // 宿主抛回的错误来自另一个环境，不能用 instanceof Error 判断
  const message = (e: unknown) => (e && typeof e === 'object' && 'message' in e ? String((e as { message: unknown }).message) : String(e));
  g.__computeRun = async (job) => {
    const tr = (zh: string, en: string) => (job.lang === 'en' ? en : zh);
    // Electron 的 invoke 会给错误加上 "Error invoking remote method …" 前缀，去掉
    const host = (op: string, args: unknown) =>
      g.__computeHost(job.id, op, args).catch((e: unknown) => {
        throw new Error(message(e).replace(/^Error invoking remote method '[^']*': (Error: )?/, ''));
      });
    const send = (level: string) => (...a: unknown[]) => {
      host('log', { level, text: a.map(fmt).join(' ').slice(0, 4000) }).catch(() => undefined);
    };
    const log = send('info');
    const warn = send('warn');
    const cache = new Map<string, unknown>();
    const loading: string[] = [];
    /** 库加载出的错（已带库名），外层不再包一层 */
    const libErrors = new WeakSet<object>();
    const libError = (m: string) => {
      const err = new Error(m);
      libErrors.add(err);
      return err;
    };
    const lib = (name: string): unknown => {
      const key = String(name).trim();
      if (cache.has(key)) return cache.get(key);
      const code = Object.prototype.hasOwnProperty.call(job.libs, key) ? job.libs[key] : undefined;
      if (code === undefined) throw libError(tr(`库「${key}」不存在（在脚本库中新建类型为“库”的脚本，名称与此一致）`, `Library "${key}" not found (create a script of type "Library" with this name in the script library)`));
      if (loading.includes(key)) throw libError(tr(`库循环引用：${[...loading, key].join(' → ')}`, `Circular library reference: ${[...loading, key].join(' → ')}`));
      loading.push(key);
      try {
        const module = { exports: {} as unknown };
        const ret = new Function('module', 'exports', 'lib', 'log', 'warn', code)(module, module.exports, lib, log, warn);
        const value = ret !== undefined ? ret : module.exports;
        cache.set(key, value);
        return value;
      } catch (e) {
        throw e && typeof e === 'object' && libErrors.has(e) ? e : libError(tr(`库「${key}」出错：${message(e)}`, `Library "${key}" failed: ${message(e)}`));
      } finally {
        loading.pop();
      }
    };
    const dataset = (name: string) => ({
      list: (opts?: { limit?: number; where?: Record<string, unknown>; fields?: string[] }) => host('list', { name, limit: opts?.limit, where: opts?.where, fields: opts?.fields }),
      get: (id: unknown) => host('get', { name, id }),
      add: (row: unknown) => host('add', { name, row }),
      update: (id: unknown, patch: unknown) => host('update', { name, id, patch }),
    });
    const api: Record<string, unknown> = {
      data: job.data,
      vars: job.vars,
      account: job.account,
      observing: job.observing,
      lib,
      log,
      warn,
      dataset,
      set: (key: string, value: unknown, opts?: { ttl?: number }) => host('set', { key, value, ttl: opts?.ttl }),
      highlight: (items: unknown, opts?: { ms?: number }) => host('highlight', { items, ms: opts?.ms }),
      observe: () => host('observe', {}),
      stopFlow: () => host('stopFlow', {}),
      notify: (kind: string, text: string, next?: string) => host('notify', { kind, text, next }),
      // 带上观察模式标记：观察时做的决策，之后关掉观察模式也不会被点击（见步骤“执行点击计划”）
      decide: (o: Record<string, unknown> = {}) => ({ ...o, act: true, ...(job.observing ? { observing: true } : {}) }),
      skip: (reason = '') => ({ act: false, reason }),
    };
    try {
      const AsyncFunction = Object.getPrototypeOf(async () => undefined).constructor as new (...args: string[]) => (...a: unknown[]) => Promise<unknown>;
      const value = await new AsyncFunction(...Object.keys(api), job.code)(...Object.values(api));
      return { ok: true, value: value === undefined ? undefined : JSON.parse(JSON.stringify(value)) };
    } catch (e) {
      return { ok: false, error: message(e) };
    }
  };
}

export const RUNTIME_JS = `(${installRuntime.toString()})();`;
