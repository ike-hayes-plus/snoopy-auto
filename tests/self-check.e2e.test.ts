/**
 * 反检测自检端到端：本机 Chrome（无头）挂上与主进程相同的页面级功能（页面通道、标记层、对话框处理、用户脚本）
 * 后跑自检页。开了反检测时自动化痕迹与身份检查全部通过，挂着的功能照常可用；没开时能查出 webdriver 等痕迹。
 */
import { isDeepStrictEqual } from 'node:util';
import { afterEach, describe, expect, it } from 'vitest';
import { DialogGuard } from '../core/browser/dialogs';
import { OverlayController } from '../core/browser/overlay';
import { PageBridge } from '../core/browser/page-bridge';
import { ScriptHost } from '../core/browser/scripts';
import { runSelfCheck, type SelfCheckRow } from '../core/browser/self-check';
import { launchChrome, type BrowserSession } from '../core/browser/sessions';
import type { LogEntry } from '../shared/ipc';
import { startCrossFrame } from './fixtures/cross-frame';
import { AppConfigSchema, BrowserSettingsSchema, UserScriptSchema } from '../shared/types';

let session: BrowserSession | null = null;
afterEach(async () => {
  await session?.close();
  session = null;
});

async function attach(viewport: { width: number; height: number }, antiDetect: boolean, pageMode: 'h5' | 'web' = 'h5') {
  const browser = BrowserSettingsSchema.parse({ kind: 'chrome', pageMode, viewport, antiDetect });
  session = await launchChrome(browser, { headless: true, seed: 's' });
  const config = AppConfigSchema.parse({ browser });
  const logs: string[] = [];
  const push = (_level: LogEntry['level'], message: string) => logs.push(message);
  const bridge = await PageBridge.attach(session.page);
  const overlay = await OverlayController.attach(session, bridge, () => config, { event: () => undefined, status: () => undefined });
  const dialogs = await DialogGuard.attach(session.page, bridge, () => config.dialogs, push);
  const scripts = await ScriptHost.attach(session.page, bridge, push);
  await session.seal();
  return { session, overlay, dialogs, scripts, logs };
}

const failed = (rows: SelfCheckRow[]) => rows.filter((r) => r.ok === false).map((r) => `${r.name}：${r.detail}`);

describe('反检测自检', () => {
  it.each([
    ['Android', { width: 360, height: 800 }, 'h5'],
    ['iPhone', { width: 390, height: 844 }, 'h5'],
    ['Web 模式', { width: 1280, height: 720 }, 'web'],
  ] as const)('开了反检测（%s）：全部通过，跨站框架里也一样，脚本日志、运行数据与对话框照常', async (_label, viewport, pageMode) => {
    const { session, scripts, logs } = await attach(viewport, true, pageMode);
    const cross = await startCrossFrame();
    try {
      const both = async () => {
        await session.page.goto(cross.url);
        return session.page.evaluate<{ page: object; frame: object }>('window.both');
      };
      // Chrome 刚启动、还在加载自带扩展时，会把去掉的 window.chrome 又装回来：不一致就重新打开再比
      await expect
        .poll(async () => {
          const { page, frame } = await both();
          return isDeepStrictEqual(page, frame);
        })
        .toBe(true);
      const { page, frame } = await both();
      expect(frame).toEqual(page);
      expect(frame).toMatchObject({ webdriver: false, leaks: [] });
    } finally {
      cross.close();
    }
    const rows = await runSelfCheck(session.page);
    expect(failed(rows)).toEqual([]);
    expect(rows.filter((r) => r.ok).length).toBeGreaterThan(15);

    // 页面通道收起后：日志（不要结果）、数据集（要结果，未配置时报错）与对话框都还能用
    const code = "auto.log('你好'); return await auto.dataset('d').list().catch((e) => e.message)";
    const result = await scripts.apply(UserScriptSchema.parse({ id: 'x', name: '测试', code, timing: 'now' }), 5000);
    expect(result).toBe('数据集不可用');
    await expect.poll(() => logs.some((l) => l.includes('你好'))).toBe(true);
    expect(await session.page.evaluate(() => confirm('确定？'))).toBe(true);
    await expect.poll(() => logs.some((l) => l.includes('确定？'))).toBe(true);
  });

  it('网页换掉 Function.prototype.toString（core-js 的做法，不转交参数）后，脚本的日志与写入照常', async () => {
    const { session, scripts, logs } = await attach({ width: 360, height: 800 }, true);
    await session.page.goto('about:blank');
    await session.page.evaluate(() => {
      const original = Function.prototype.toString;
      Function.prototype.toString = function toString(this: unknown) {
        return original.call(this as () => void);
      };
    });
    const code = "auto.log('还在'); return await auto.dataset('d').list().catch((e) => e.message)";
    expect(await scripts.apply(UserScriptSchema.parse({ id: 'x', name: '测试', code, timing: 'now' }), 5000)).toBe('数据集不可用');
    await expect.poll(() => logs.some((l) => l.includes('还在'))).toBe(true);
    // 与原生一样：this 不对时报错，不露出改写
    expect(await session.page.evaluate(() => { try { return String(Reflect.get(Navigator.prototype, 'webdriver')); } catch (e) { return (e as Error).message; } })).toBe('Illegal invocation');
  });

  it('没开反检测：查出 webdriver 与全局变量', async () => {
    const { session } = await attach({ width: 360, height: 800 }, false);
    const rows = await runSelfCheck(session.page);
    const bad = rows.filter((r) => r.ok === false).map((r) => r.name);
    expect(bad).toContain('navigator.webdriver');
    expect(bad).toContain('页面全局变量');
  });
});
