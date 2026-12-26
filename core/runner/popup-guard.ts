/**
 * 弹窗关闭策略：总开关开启且步骤未覆盖为“关”时，在步骤执行前及轮询等待中调用 sweep，
 * 只要识别到已启用规则对应的弹窗，就执行其关闭动作。只关规则里配置过的弹窗。
 */
import type { PopupOverride, PopupRule } from '../../shared/types';
import { sleep, StopError, type RunContext } from './context';
import { humanized, humanPress } from './humanize';
import { checkCondition, clickAt, locateTarget } from './targets';
import { t } from '../../shared/i18n';

/** 同一规则两次触发的最小间隔，避免关闭无效时刷屏 */
const COOLDOWN_MS = 1500;
/** 关闭后等待弹窗动画 */
const SETTLE_MS = 300;

export function popupEnabled(ctx: RunContext, override: PopupOverride): boolean {
  return override === 'inherit' ? ctx.config.popup.autoClose : override === 'on';
}

export class PopupGuard {
  private lastFired = new Map<string, number>();

  constructor(private readonly ctx: RunContext) {}

  private get rules(): PopupRule[] {
    return this.ctx.config.popup.rules.filter((r) => r.enabled);
  }

  /** 检查并关闭弹窗；返回本次关闭的数量 */
  async sweep(): Promise<number> {
    let closed = 0;
    for (const rule of this.rules) {
      const last = this.lastFired.get(rule.id);
      if (last !== undefined && Date.now() - last < COOLDOWN_MS) continue;
      const detected = await checkCondition(this.ctx, rule.detect);
      if (!detected.ok) continue;

      this.lastFired.set(rule.id, Date.now());
      const name = rule.name || rule.id;
      try {
        if (rule.close.kind === 'key') {
          if (!rule.close.key.trim()) throw new Error(t('未设置按键', 'No key set'));
          if (humanized(this.ctx.config)) await humanPress(this.ctx, rule.close.key);
          else await this.ctx.page.keyboard.press(rule.close.key);
        } else {
          const at = await locateTarget(this.ctx, rule.close.target);
          if (!at.ok) {
            this.ctx.log('warn', t(`识别到弹窗「${name}」，但关闭按钮不可点：${at.reason}`, `Detected popup "${name}", but its close button can't be clicked: ${at.reason}`));
            continue;
          }
          await clickAt(this.ctx, at.value);
        }
        closed++;
        this.ctx.log('info', t(`已关闭弹窗「${name}」`, `Closed popup "${name}"`), null);
        await sleep(this.ctx, SETTLE_MS);
      } catch (e) {
        if (e instanceof StopError) throw e;
        this.ctx.log('warn', t(`关闭弹窗「${name}」失败：${(e as Error).message.split('\n')[0]}`, `Failed to close popup "${name}": ${(e as Error).message.split('\n')[0]}`));
      }
    }
    return closed;
  }
}
