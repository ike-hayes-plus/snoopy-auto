/**
 * 页面与主进程之间的通道（页面一侧）。我们注入页面的代码（标记层、对话框处理、用户脚本的 auto 对象）都经它收发：
 *
 * - 发：kit.send({ ch, id, payload }) 调用唯一的 Playwright binding（BRIDGE_BINDING）；id 不为 0 时主进程算完后
 *   用 frame.evaluate 调 deliver 交回结果（不用 Playwright 自带的返回值，见下）。
 * - kit.store：同一文档里各段注入代码共用的状态（标记层接口、对话框策略、脚本防重复标记、待返回的调用）。
 *
 * kit 放在哪：
 * - 没开反检测：全局 KIT_GLOBAL（不可枚举）；
 * - 开了反检测：指纹脚本（最后注入）把 KIT_GLOBAL、Playwright 的两个全局与 binding 函数收进闭包后从 window 删掉，
 *   kit 只能把暗号当作 this 调用改写后的 navigator.webdriver 的 getter 取到（this 不对时与原生一样报错，页面无从发现）。
 *   不用 Function.prototype.toString 传：core-js 等会把它换成不转交参数的实现，通道就断了，写入全部悄悄丢失。
 *   Playwright 每次调用都要按名字找这些全局，所以 send 调用前同步放回、调用后立刻删掉；它的返回值要经全局才送得回来，
 *   于是结果改由主进程自己交回。
 *
 * pageBridge 会被序列化进页面，必须自包含。
 */

export const BRIDGE_BINDING = '__pageBridge';
export const KIT_GLOBAL = '__pageKit';
/** exposeBinding 留在页面里的全局（Playwright 1.65） */
export const PLAYWRIGHT_GLOBALS = ['__playwright__binding__', '__playwright__binding__controller__'] as const;

export interface BridgeMessage {
  ch: string;
  /** 0 为不要结果 */
  id: number;
  payload: unknown;
}

export interface PageKit {
  send(msg: BridgeMessage): void;
  store: Record<string, unknown> & { pending?: Map<number, { resolve(v: unknown): void; reject(e: Error): void }>; next?: number };
  /** 开了反检测时有：把函数伪装成原生（toString 显示 [native code]、栈不露注入脚本） */
  native?: <T extends object>(target: T, apply: (target: T, self: unknown, args: unknown[]) => unknown) => T;
}

export interface PageBridge {
  kit(): PageKit;
  /** 要结果的调用 */
  call(ch: string, payload: unknown): Promise<unknown>;
  /** 不要结果 */
  send(ch: string, payload: unknown): void;
}

export function pageBridge(token: string): PageBridge {
  const kit = (): PageKit => {
    let hidden: unknown;
    try {
      hidden = Reflect.apply(Object.getOwnPropertyDescriptor(Navigator.prototype, 'webdriver')!.get!, token, []);
    } catch {
      // 没开反检测，或还没收起：在全局上
    }
    if (hidden && typeof hidden === 'object') return hidden as PageKit;
    const g = globalThis as unknown as Record<string, unknown>;
    if (!g.__pageKit) {
      const send = (msg: BridgeMessage) => void (g.__pageBridge as ((m: BridgeMessage) => Promise<unknown>) | undefined)?.(msg)?.catch(() => undefined);
      Object.defineProperty(g, '__pageKit', { value: { send, store: {} }, configurable: true });
    }
    return g.__pageKit as PageKit;
  };
  return {
    kit,
    call: (ch, payload) =>
      new Promise((resolve, reject) => {
        const k = kit();
        const pending = (k.store.pending ??= new Map());
        // 从随机数开始：上一个文档没送到的结果，不会被换页后的新文档当成自己的
        const id = (k.store.next = (k.store.next ?? Math.floor(Math.random() * 1e12)) + 1);
        pending.set(id, { resolve, reject });
        try {
          k.send({ ch, id, payload });
        } catch (e) {
          pending.delete(id);
          reject(e as Error);
        }
      }),
    send: (ch, payload) => {
      try {
        kit().send({ ch, id: 0, payload });
      } catch {
        // 通道不可用（页面正在卸载等）
      }
    },
  };
}

/** 主进程交回结果：在发起调用的 frame 里执行（自包含） */
export function deliverResult({ token, id, ok, value }: { token: string; id: number; ok: boolean; value: unknown }): void {
  let k: unknown;
  try {
    k = Reflect.apply(Object.getOwnPropertyDescriptor(Navigator.prototype, 'webdriver')!.get!, token, []);
  } catch {
    // 同 pageBridge
  }
  const kit = (k && typeof k === 'object' ? k : (globalThis as unknown as Record<string, unknown>).__pageKit) as PageKit | undefined;
  const p = kit?.store.pending?.get(id);
  if (!p) return;
  kit!.store.pending!.delete(id);
  if (ok) p.resolve(value);
  else p.reject(new Error(String(value)));
}
