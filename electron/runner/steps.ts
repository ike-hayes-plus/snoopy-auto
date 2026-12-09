/**
 * 单个步骤的执行。失败时抛出带中文原因的 Error；失败策略由 flow-runner 处理。
 */
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import type { Step } from '../../shared/types';
import { poll, sleep, type Probe, type RunContext } from './context';
import { PopupGuard, popupEnabled } from './popup-guard';
import { checkCondition, clickAt, describeCondition, domLocator, findDom, locateTarget, resolveText, targetLabel } from './targets';

const ACTION_POLL_MS = 200;

function must<T>(p: Probe<T>): T {
  if (!p.ok) throw new Error(p.reason);
  return p.value;
}

export function describeStep(ctx: RunContext, step: Step): string {
  switch (step.type) {
    case 'navigate':
      return `打开网页 ${step.url}`;
    case 'click':
      return `点击 ${targetLabel(ctx, step.target)}`;
    case 'input':
      return `输入到 ${targetLabel(ctx, { kind: 'dom', componentId: step.componentId })}`;
    case 'wait':
      return `等待 ${describeCondition(ctx, step.condition)}`;
    case 'assert':
      return `断言 ${describeCondition(ctx, step.condition)}`;
    case 'sleep':
      return `延时 ${step.durationMs}ms`;
    case 'pressKey':
      return `按键 ${step.key}`;
    case 'screenshot':
      return '截图';
  }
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
      await sweep();
      await ctx.page.keyboard.press(step.key);
      return;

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
