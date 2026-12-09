/**
 * 单个步骤的执行。失败时抛出带中文原因的 Error；失败策略由 flow-runner 处理。
 */
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { getPath, preview } from '../../shared/data-match';
import type { Step } from '../../shared/types';
import type { DataEntry } from '../runtime-data';
import { fail, ok, poll, sleep, type Probe, type RunContext } from './context';
import { PopupGuard, popupEnabled } from './popup-guard';
import { checkCondition, checkDataValue, clickAt, domLocator, findDom, locateTarget, resolveText } from './targets';

const ACTION_POLL_MS = 200;
/** 等待数据更新：匹配由写入事件触发，这里只决定发现匹配后的响应延迟 */
const DATA_POLL_MS = 50;

function requireData(ctx: RunContext) {
  if (!ctx.data) throw new Error('运行数据不可用（请先打开浏览器）');
  return ctx.data;
}

function must<T>(p: Probe<T>): T {
  if (!p.ok) throw new Error(p.reason);
  return p.value;
}

/** 延时时长：maxDurationMs 大于 durationMs 时在两者之间随机（含两端） */
export function sleepDuration(step: { durationMs: number; maxDurationMs: number }, random = Math.random): number {
  if (step.maxDurationMs <= step.durationMs) return step.durationMs;
  return step.durationMs + Math.floor(random() * (step.maxDurationMs - step.durationMs + 1));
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

    case 'sleep': {
      const ms = sleepDuration(step);
      if (step.maxDurationMs > step.durationMs) ctx.log('info', `随机延时 ${ms}ms`);
      await sleep(ctx, ms);
      return;
    }

    case 'scroll': {
      const container = step.containerId ? findDom(ctx, step.containerId) : null;
      const scrollOnce = async () => {
        await sweep();
        if (container) {
          await domLocator(ctx, container).evaluate((el, d) => el.scrollBy(0, d), step.distance, { timeout: step.timeoutMs });
        } else {
          await ctx.page.evaluate((d) => (document.scrollingElement ?? document.documentElement).scrollBy(0, d), step.distance);
        }
      };
      if (!step.until) return scrollOnce();
      for (let n = 0; ; n++) {
        await ctx.waitIfPaused();
        const r = await checkCondition(ctx, step.until);
        ctx.progress?.();
        if (r.ok) {
          if (n > 0) ctx.log('info', `滚动 ${n} 次后条件成立`);
          return;
        }
        if (n >= step.maxTimes) throw new Error(`滚动 ${step.maxTimes} 次后条件仍未满足：${r.reason}`);
        await scrollOnce();
        await sleep(ctx, step.intervalMs);
      }
    }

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
      if (script.timing === 'beforeLoad') {
        ctx.log('info', `已注入脚本「${script.name}」，之后打开的页面会先执行它`);
        return;
      }
      if (result !== undefined) ctx.log('info', `脚本「${script.name}」返回：${JSON.stringify(result)?.slice(0, 500)}`);
      if (step.saveAs.trim()) {
        requireData(ctx).set(step.saveAs.trim(), result === undefined ? null : result);
        ctx.log('info', `已存入运行数据「${step.saveAs.trim()}」`);
      }
      return;
    }

    case 'waitData': {
      const data = requireData(ctx);
      const key = step.key.trim();
      if (!key) throw new Error('未填写数据名');
      // 只认本步骤开始之后的写入；逐次检查每一次写入，两次轮询之间被覆盖的匹配也不会漏掉
      let matched: DataEntry | null = null;
      let lastDetail = '';
      let configError: unknown = null;
      const off = data.onSet((k, entry) => {
        if (k !== key || matched || configError) return;
        try {
          const r = checkDataValue(ctx, step, entry.value);
          if (r.value) matched = entry;
          else lastDetail = r.detail;
        } catch (e) {
          configError = e;
        }
      });
      try {
        await poll(ctx, step.timeoutMs, DATA_POLL_MS, async () => {
          if (configError) throw configError;
          if (!matched) await sweep();
          if (matched) return ok(undefined);
          return fail(lastDetail ? `数据「${key}」已更新但不满足条件（${lastDetail}）` : `数据「${key}」尚未更新`);
        });
      } finally {
        off();
      }
      const hit = matched as DataEntry | null;
      if (!hit) return;
      // 取用后删除：只删刚匹配的这一条，更新的数据已经写入时保留
      if (step.consume && data.get(key)?.seq === hit.seq) data.delete(key);
      ctx.log('info', `数据「${key}」已更新：${preview(getPath(hit.value, step.path))}${step.consume ? '（已取用删除）' : ''}`);
      return;
    }

    case 'clearData': {
      const data = requireData(ctx);
      if (step.key.trim()) data.delete(step.key.trim());
      else data.clear();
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
