/**
 * 页面通道（主进程一侧），页面一侧与 kit 的藏法见 shared/page-bridge.ts。
 * 每个页面只暴露一个 binding；各功能按 ch 注册处理函数，要结果的调用由这里用 frame.evaluate 交回。
 */
import { randomBytes } from 'node:crypto';
import type { Frame, Page } from 'playwright-core';
import { z } from 'zod';
import { t } from '../../shared/i18n';
import { BRIDGE_BINDING, deliverResult, KIT_GLOBAL, pageBridge, PLAYWRIGHT_GLOBALS } from '../../shared/page-bridge';

/** 取 kit 的暗号：每次启动应用随机生成，页面猜不到 */
export const BRIDGE_TOKEN = randomBytes(12).toString('hex');

/** 开了反检测时交给页面里指纹脚本的配置：收起并从 window 删掉这些全局，kit 凭暗号取 */
export const BRIDGE_MASK = {
  token: BRIDGE_TOKEN,
  hide: [...PLAYWRIGHT_GLOBALS, BRIDGE_BINDING, KIT_GLOBAL],
  binding: BRIDGE_BINDING,
  kit: KIT_GLOBAL,
  controller: PLAYWRIGHT_GLOBALS[1],
};

/** 页面代码里的通道：`const bridge = …;` 之后用 bridge.call / bridge.send / bridge.kit() */
export const BRIDGE_JS = `const bridge = (${pageBridge.toString()})(${JSON.stringify(BRIDGE_TOKEN)});`;

/** 页面里取 kit.store 的表达式（字符串 evaluate 用，不受页面 CSP 限制） */
export const KIT_STORE_EXPR = `(${pageBridge.toString()})(${JSON.stringify(BRIDGE_TOKEN)}).kit().store`;

const MessageSchema = z.object({ ch: z.string(), id: z.number().int().min(0), payload: z.unknown() });

type Handler = (frame: Frame, payload: unknown) => unknown;

export class PageBridge {
  private handlers = new Map<string, Handler>();

  private constructor() {}

  static async attach(page: Page): Promise<PageBridge> {
    const bridge = new PageBridge();
    await page.exposeBinding(BRIDGE_BINDING, (source, msg: unknown) => void bridge.dispatch(source.frame, msg));
    return bridge;
  }

  on(ch: string, handler: Handler): void {
    this.handlers.set(ch, handler);
  }

  private async dispatch(frame: Frame, msg: unknown): Promise<void> {
    const m = MessageSchema.safeParse(msg);
    if (!m.success) return;
    const { ch, id, payload } = m.data;
    let ok = true;
    let value: unknown;
    try {
      const handler = this.handlers.get(ch);
      if (!handler) throw new Error(t(`页面通道「${ch}」未注册`, `Page channel "${ch}" is not registered`));
      value = await handler(frame, payload);
    } catch (e) {
      ok = false;
      value = (e as Error).message;
    }
    if (!id) return;
    // 正在换页时可能送不到，而调用方会一直等：稍后再送。文档已经换掉的，新文档不认这个 id
    for (let i = 0; i < 3 && !frame.isDetached(); i++) {
      if (i) await new Promise((r) => setTimeout(r, 300));
      if (await frame.evaluate(deliverResult, { token: BRIDGE_TOKEN, id, ok, value }).then(() => true, () => false)) return;
    }
  }
}
