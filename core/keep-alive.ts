/**
 * 会话保持：浏览器打开期间按配置定时请求网址或执行脚本，结果写入运行数据 keepAlive，
 * 失效规则可引用它（如 keepAlive.ok 等于 false）。与流程是否运行无关，配置修改后重新计时。
 */
import type { Page } from 'playwright-core';
import type { LogLevel } from '../shared/ipc';
import { t } from '../shared/i18n';
import { KEEP_ALIVE_DATA_KEY, type AppConfig, type KeepAlive } from '../shared/types';
import type { ScriptHost } from './browser/scripts';
import { resolveText } from './runner/targets';
import type { RuntimeData } from './runtime-data';

export interface KeepAliveDeps {
  getConfig(): AppConfig;
  getPage(): Page | null;
  getScripts(): ScriptHost | null;
  getData(): RuntimeData | null;
  log(level: LogLevel, message: string): void;
}

export interface KeepAliveResult {
  ok: boolean;
  status?: number;
  url?: string;
  error?: string;
  at: number;
}

/** 单次请求 / 脚本的超时 */
const TICK_TIMEOUT_MS = 30_000;

export class KeepAliveTimer {
  private timer: NodeJS.Timeout | null = null;
  /** 当前计时所依据的配置，未变化时保存配置不重新计时 */
  private armed = '';
  private lastOk: boolean | null = null;

  constructor(private readonly deps: KeepAliveDeps) {}

  /** 按最新配置开始 / 重新计时 / 停止（浏览器打开后与保存配置后调用） */
  sync(): void {
    const cfg = this.deps.getConfig().keepAlive;
    const key = cfg.enabled ? JSON.stringify(cfg) : '';
    if (key === this.armed && (this.timer || !key)) return;
    this.stop();
    this.armed = key;
    if (!key) return;
    const minutes = Math.round(cfg.intervalMs / 60_000 * 10) / 10;
    this.deps.log('info', cfg.action === 'request'
      ? t(`会话保持已开启：每 ${minutes} 分钟请求 ${cfg.url || '（未填写网址）'}`, `Keep-alive on: request ${cfg.url || '(no URL set)'} every ${minutes} min`)
      : t(`会话保持已开启：每 ${minutes} 分钟执行脚本`, `Keep-alive on: run script every ${minutes} min`));
    this.timer = setInterval(() => void this.tick(), cfg.intervalMs);
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    this.armed = '';
    this.lastOk = null;
  }

  /** 执行一次并记录结果 */
  async tick(): Promise<KeepAliveResult> {
    const cfg = this.deps.getConfig().keepAlive;
    let result: KeepAliveResult;
    try {
      result = { ...(await this.run(cfg)), at: Date.now() };
    } catch (e) {
      result = { ok: false, error: (e as Error).message, at: Date.now() };
    }
    try {
      this.deps.getData()?.set(KEEP_ALIVE_DATA_KEY, result);
    } catch {
      // 运行数据写入失败不影响会话保持本身
    }
    if (!result.ok) this.deps.log('warn', t(`会话保持失败：${result.error}`, `Keep-alive failed: ${result.error}`));
    else if (this.lastOk === false) this.deps.log('info', t('会话保持已恢复正常', 'Keep-alive is working again'));
    this.lastOk = result.ok;
    return result;
  }

  private async run(cfg: KeepAlive): Promise<Omit<KeepAliveResult, 'at'>> {
    const page = this.deps.getPage();
    if (!page) throw new Error(t('浏览器未打开', 'Browser is not open'));
    if (cfg.action === 'script') {
      const script = this.deps.getConfig().scripts.find((s) => s.id === cfg.scriptId);
      if (!script) throw new Error(t('未选择脚本或脚本已删除', 'No script selected, or the script was deleted'));
      const host = this.deps.getScripts();
      if (!host) throw new Error(t('脚本不可用', 'Script is unavailable'));
      const value = await host.apply({ ...script, timing: 'now' }, TICK_TIMEOUT_MS);
      const values = Array.isArray(value) && script.scope !== 'top' ? value : [value];
      if (values.some((v) => v === false)) return { ok: false, error: t(`脚本「${script.name}」返回 false`, `Script "${script.name}" returned false`) };
      return { ok: true };
    }
    const resolved = resolveText({ config: this.deps.getConfig(), data: this.deps.getData() }, cfg.url);
    if (!resolved.ok) throw new Error(resolved.reason);
    if (!resolved.value.trim()) throw new Error(t('未填写网址', 'No URL set'));
    // 在页面中发起请求：自动带上该站点的 Cookie，相对地址按当前页解析
    const r = await page.evaluate(
      async ({ url, timeout }) => {
        const res = await fetch(new URL(url, location.href), { credentials: 'include', cache: 'no-store', signal: AbortSignal.timeout(timeout) });
        return { status: res.status, redirected: res.redirected, url: res.url };
      },
      { url: resolved.value.trim(), timeout: TICK_TIMEOUT_MS },
    );
    if (r.status < 200 || r.status >= 300) return { ok: false, status: r.status, url: r.url, error: `HTTP ${r.status}` };
    if (cfg.failOnRedirect && r.redirected) return { ok: false, status: r.status, url: r.url, error: t(`被重定向到 ${r.url}`, `Redirected to ${r.url}`) };
    return { ok: true, status: r.status, url: r.url };
  }
}
