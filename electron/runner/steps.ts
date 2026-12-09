/**
 * 单个步骤的执行。失败时抛出带中文原因的 Error；失败策略由 flow-runner 处理。
 */
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import type { Step } from '../../shared/types';
import { poll, sleep, type Probe, type RunContext } from './context';
import { PopupGuard, popupEnabled } from './popup-guard';
import { checkCondition, clickAt, domLocator, findDom, locateTarget, resolveText } from './targets';

const ACTION_POLL_MS = 200;

function must<T>(p: Probe<T>): T {
  if (!p.ok) throw new Error(p.reason);
  return p.value;
}

export async function executeStep(ctx: RunContext, step: Step, guard: PopupGuard): Promise<void> {
  const guardOn = popupEnabled(ctx, step.autoClosePopup);
  const sweep = async () => {
    if (guardOn) await guard.sweep();
  };

  switch (step.type) {
    case 'navigate': {
      const url = must(resolveText(ctx, step.url));
      await ctx.page.goto(url, { timeout: step.timeoutMs, waitUntil: 'domcontentloaded' });
      return;
    }

    case 'click': {
      const point = await poll(ctx, step.timeoutMs, ACTION_POLL_MS, async () => {
        await sweep();
        return locateTarget(ctx, step.target);
      });
      await clickAt(ctx, point);
      return;
    }

    case 'input': {
      const value = must(resolveText(ctx, step.value));
      await poll(ctx, step.timeoutMs, ACTION_POLL_MS, async () => {
        await sweep();
        return locateTarget(ctx, { kind: 'dom', componentId: step.componentId });
      });
      const loc = domLocator(ctx, findDom(ctx, step.componentId));
      if (step.clear) await loc.fill(value, { timeout: step.timeoutMs });
      else await loc.pressSequentially(value, { timeout: step.timeoutMs });
      return;
    }

    case 'wait':
      await poll(ctx, step.timeoutMs, step.pollIntervalMs, async () => {
        await sweep();
        return checkCondition(ctx, step.condition);
      });
      return;

    case 'assert':
      await sweep();
      must(await checkCondition(ctx, step.condition));
      return;

    case 'sleep':
      await sleep(ctx, step.durationMs);
      return;

    case 'pressKey':
      if (!step.key.trim()) throw new Error('未设置按键');
      await sweep();
      await ctx.page.keyboard.press(step.key);
      return;

    case 'injectScript': {
      if (!step.scriptId) throw new Error('未选择脚本');
      const script = ctx.config.scripts.find((s) => s.id === step.scriptId);
      if (!script) throw new Error(`脚本不存在（${step.scriptId}）`);
      if (!ctx.scripts) throw new Error('当前浏览器不支持脚本注入');
      await sweep();
      const result = await ctx.scripts.apply(script, step.timeoutMs);
      if (script.timing === 'beforeLoad') ctx.log('info', `已注入脚本「${script.name}」，之后打开的页面会先执行它`);
      else if (result !== undefined) ctx.log('info', `脚本「${script.name}」返回：${JSON.stringify(result)?.slice(0, 500)}`);
      return;
    }

    case 'screenshot': {
      await mkdir(ctx.screenshotDir, { recursive: true });
      const stamp = new Date().toISOString().replace(/[:.]/g, '-');
      const name = (step.name || 'screenshot').replace(/[\\/:*?"<>|\s]+/g, '_');
      const path = join(ctx.screenshotDir, `${stamp}-${name}.png`);
      await ctx.page.screenshot({ path, timeout: step.timeoutMs });
      ctx.log('info', `截图已保存：${path}`);
      return;
    }
  }
}
