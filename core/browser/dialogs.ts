/**
 * 原生对话框（alert / confirm / prompt）处理。
 *
 * 对话框会阻塞页面脚本，必须立即处理。按配置自动确定或取消；“视为失败”时取消，
 * 并记下原因，由执行器让当前步骤失败（从而走重试 / 跳过 / 中止策略）。
 *
 * 主要在页面内处理：页面加载前（每个 frame）替换 alert / confirm / prompt，按策略同步返回，
 * 经页面通道回报内容。策略与原函数记在通道的 kit 里；开了反检测时替换的函数伪装成原生（指纹脚本先注入时
 * 这里直接伪装，后注入时由它补上）。原因是内嵌的 Electron 视图会自己弹出 / 关闭对话框，抢在 CDP 处理之前，
 * Playwright 的 dialog 事件来不及应答。外部 Chrome 中漏网的原生对话框（如替换前已缓存了原函数）
 * 仍由 dialog 事件兜底；离开页面确认（beforeunload）总是放行。
 */
import type { Dialog, Disposable, Page } from 'playwright-core';
import { z } from 'zod';
import type { LogLevel } from '../../shared/ipc';
import { t } from '../../shared/i18n';
import type { NativeDialogSettings } from '../../shared/types';
import { BRIDGE_JS, type PageBridge } from './page-bridge';

function typeLabel(type: string): string | undefined {
  const labels: Record<string, string> = {
    alert: t('提示框', 'alert'),
    confirm: t('确认框', 'confirm dialog'),
    prompt: t('输入框', 'prompt dialog'),
  };
  return labels[type];
}

const ReportSchema = z.object({ type: z.enum(['alert', 'confirm', 'prompt']), message: z.string() });

/** 页面内替换对话框函数；已替换过时只更新策略。store.dialog 的结构指纹脚本也认（见 fingerprint-mask.ts） */
function pageCode(settings: NativeDialogSettings): string {
  return `(() => {
  ${BRIDGE_JS}
  const settings = ${JSON.stringify(settings)};
  const store = bridge.kit().store;
  if (store.dialog) { store.dialog.settings = settings; return; }
  const d = { settings, native: { alert: window.alert, confirm: window.confirm, prompt: window.prompt }, impl: {} };
  store.dialog = d;
  const report = (type, message) => bridge.send('dialog', { type, message: String(message ?? '').slice(0, 500) });
  d.impl.alert = (message) => { report('alert', message); };
  d.impl.confirm = (message) => { report('confirm', message); return d.settings.policy === 'accept'; };
  d.impl.prompt = (message) => { report('prompt', message); return d.settings.policy === 'accept' ? d.settings.promptText : null; };
  const native = bridge.kit().native;
  for (const k of ['alert', 'confirm', 'prompt']) {
    window[k] = native ? native(d.native[k], (t, self, args) => d.impl[k](...args)) : { [k]: (...args) => d.impl[k](...args) }[k];
  }
})();`;
}

export class DialogGuard {
  private failure: string | null = null;
  private script: Disposable | null = null;
  private applied = '';

  private constructor(
    private readonly page: Page,
    private readonly getSettings: () => NativeDialogSettings,
    private readonly onLog: (level: LogLevel, message: string) => void,
  ) {}

  static async attach(
    page: Page,
    bridge: PageBridge,
    getSettings: () => NativeDialogSettings,
    onLog: (level: LogLevel, message: string) => void,
  ): Promise<DialogGuard> {
    const guard = new DialogGuard(page, getSettings, onLog);
    bridge.on('dialog', (_frame, payload) => {
      const r = ReportSchema.safeParse(payload);
      if (r.success) guard.report(r.data.type, r.data.message);
    });
    page.on('dialog', (d) => void guard.handleNative(d));
    await guard.sync();
    return guard;
  }

  /** 配置变化后更新页面内策略（新文档与已打开的各 frame） */
  async sync(): Promise<void> {
    const settings = this.getSettings();
    const code = pageCode(settings);
    if (code === this.applied) return;
    this.applied = code;
    const old = this.script;
    this.script = await this.page.addInitScript({ content: code });
    await old?.dispose().catch(() => undefined);
    await Promise.all(this.page.frames().map((f) => f.evaluate(code).catch(() => undefined)));
  }

  /** 取出并清除“视为失败”记录 */
  takeFailure(): string | null {
    const f = this.failure;
    this.failure = null;
    return f;
  }

  private report(type: string, message: string): void {
    const { policy } = this.getSettings();
    const text = message.replace(/\s+/g, ' ').trim().slice(0, 200);
    const label = typeLabel(type) ?? t('对话框', 'dialog');
    const what = t(`页面弹出${label}${text ? `「${text}」` : ''}`, `The page showed a${label === 'alert' ? 'n' : ''} ${label}${text ? ` "${text}"` : ''}`);
    if (policy === 'fail') {
      this.failure = what;
      this.onLog('warn', t(`${what}，已取消并视为步骤失败`, `${what}; canceled it and failed the step`));
    } else {
      this.onLog(
        'info',
        type === 'alert'
          ? t(`${what}，已关闭`, `${what}; closed it`)
          : t(`${what}，已点${policy === 'accept' ? '确定' : '取消'}`, `${what}; clicked ${policy === 'accept' ? 'OK' : 'Cancel'}`),
      );
    }
  }

  private async handleNative(d: Dialog): Promise<void> {
    try {
      if (d.type() === 'beforeunload') return await d.accept();
      const { policy, promptText } = this.getSettings();
      if (policy === 'accept') await d.accept(d.type() === 'prompt' ? promptText : undefined);
      else await d.dismiss();
      this.report(d.type(), d.message());
    } catch {
      // 对话框已被关闭（页面跳转、或内嵌视图已自行处理）
    }
  }
}
