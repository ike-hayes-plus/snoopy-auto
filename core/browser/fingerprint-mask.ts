/**
 * 指纹改写：浏览器内核改不了的指纹，在页面代码之前注入脚本改写。
 * 页面与各层 iframe（含 JS 新建的空白 iframe）经 addInitScript 注入；Worker 由 WorkerMask 注入同一段脚本。
 *
 * 反检测（stealth）按方案开关，默认开：关闭时页面不注入；Worker 仍注入以保持与页面相同的机型身份，
 * 其余改写在调用时按当前配置原样放行。开启时：
 * - 自动化痕迹：navigator.webdriver 报 false（开了调试端口 Chromium 会置为 true）；页面里本脚本最后注入，
 *   把页面通道与 Playwright 留下的全局收进闭包、从 window 删掉（见 shared/page-bridge.ts），
 *   已被替换的 alert / confirm / prompt 伪装成原生；
 * - 机型：CPU 核数、内存按机型报（Safari 身份没有 deviceMemory 和 window.chrome）；Android 身份不报语音合成的语音；
 * - 显卡：WebGL / WebGL2 的 UNMASKED_VENDOR_WEBGL / UNMASKED_RENDERER_WEBGL 与 WebGPU 适配器信息报固定值；
 * - Canvas：读出像素（getImageData、readPixels、toDataURL、toBlob、convertToBlob）时加噪声；
 * - Audio：AudioBuffer 的采样与 AnalyserNode 的频谱加噪声。
 *
 * 噪声由种子（按账号固定）和像素位置 / 采样序号决定：同一账号多次读取结果一致，不同账号各不相同；
 * Canvas 只改颜色与右侧相邻像素不同的像素（文字、图形边缘），纯色区域保持纯色，避免被"同色像素不一致"识破。
 * 用户脚本要按精确颜色判断时用 auto.pixels(ctx, x, y, w, h)：getImageData 的第 5 个参数带 RAW_PIXELS 时不加噪声
 * （原生会忽略设置对象里不认识的字段，没有注入时同样返回原始像素）。
 * 改写后的函数用 Proxy 包装，name / length 不变，toString 仍显示原生代码。
 *
 * - Worker 里的 navigator：页面的 UA / platform / Client Hints 由 CDP 设置，Worker 里没有对应的覆盖
 *   （共享 Worker、Service Worker 连 UA 都不跟随），按 navigator 字段改写，与页面一致。
 *
 * maskFingerprint 会被序列化到页面和 Worker 里执行，必须自包含（不引用外部变量），并兼容没有 DOM 的 Worker。
 */
import type { BrowserIdentity, GpuInfo } from '../../shared/devices';

export interface FingerprintMask {
  /** 反检测；不开时为 undefined */
  stealth?: {
    gpu: GpuInfo;
    /** 噪声种子（32 位无符号整数） */
    seed: number;
    hardware?: BrowserIdentity['hardware'];
    /** Safari 身份：去掉 window.chrome */
    safari: boolean;
    /** 语音合成不报语音（Android 身份：本机是 macOS / Windows 的语音，一看就不是手机） */
    noVoices: boolean;
  };
  /** 仅页面：收起页面通道。token 为取 kit 的暗号，hide 为要删掉的全局，binding / kit / controller 为其中各自的名字 */
  bridge?: { token: string; hide: string[]; binding: string; kit: string; controller: string };
  /** 仅 Worker 用：报给 Worker 的身份 */
  navigator?: Pick<BrowserIdentity, 'userAgent' | 'platform' | 'userAgentMetadata'>;
}

/** getImageData 设置对象里带上此字段为 true 时返回不加噪声的像素；maskFingerprint 内按同名字面量判断 */
export const RAW_PIXELS = '__rawPixels';

/** 由账号标识生成噪声种子（FNV-1a） */
export function fingerprintSeed(key: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < key.length; i++) h = Math.imul(h ^ key.charCodeAt(i), 0x01000193);
  return h >>> 0;
}

/** 供 Worker 里执行的脚本文本 */
export function fingerprintScript(mask: FingerprintMask): string {
  return `(${maskFingerprint.toString()})(${JSON.stringify(mask)})`;
}

export function maskFingerprint(mask: FingerprintMask): void {
  // 页面与 Worker 的全局对象类型不同，这里按名称取用，统一当作宽松类型
  type Any = any;
  const g: Any = globalThis;
  const original = new WeakMap<object, object>();
  const capture = Error.captureStackTrace;
  const frames = (stack: unknown) => (typeof stack === 'string' ? stack.split('\n').slice(1) : []);
  /** 栈帧所在脚本（去掉行列号） */
  const scriptOf = (frame: string | undefined) => frame?.replace(/:\d+:\d+\)?$/, '').replace(/^\s*at (?:.*\()?/, '');
  const ours = scriptOf(frames(new Error().stack)[0]);
  const disguise = <T extends object>(target: T, apply: (target: Any, self: Any, args: Any[]) => unknown): T => {
    // 原生函数抛错时栈顶会多出本脚本的帧，检测脚本据此识破改写：
    // 栈 = 本脚本的帧 + 调用方 时（原生直接抛出）去掉这些帧；其他错误（如参数的 valueOf 里抛出）保持原样
    const trap = (t: Any, self: Any, args: Any[]): unknown => {
      try {
        return apply(t, self, args);
      } catch (e) {
        if (capture && ours && e !== null && typeof e === 'object') {
          const here: { stack?: string } = {};
          capture(here, trap);
          const caller = frames(here.stack);
          const thrown = frames((e as { stack?: unknown }).stack);
          let i = 1;
          while (i < thrown.length && !thrown.slice(i).every((line, j) => line === caller[j])) i++;
          if (i < thrown.length && thrown.slice(0, i).every((line) => scriptOf(line) === ours)) capture(e, trap);
        }
        throw e;
      }
    };
    const proxy = new Proxy(target, { apply: trap });
    original.set(proxy, target);
    return proxy;
  };
  const patch = (proto: Any, key: string, apply: (target: Any, self: Any, args: Any[]) => unknown) => {
    if (proto && typeof proto[key] === 'function') proto[key] = disguise(proto[key], apply);
  };
  /** 改写访问器；value 可调用 real() 取原值 */
  const patchGetter = (proto: Any, key: string, value: (real: () => unknown) => unknown) => {
    const desc = proto && Object.getOwnPropertyDescriptor(proto, key);
    if (desc?.get) Object.defineProperty(proto, key, { ...desc, get: disguise(desc.get, (t, self) => value(() => Reflect.apply(t, self, []))) });
  };

  // 同一环境只改写一次：重复改写会让 Canvas 噪声（按位异或）互相抵消、Audio 噪声叠加。
  // 再次执行（如换了机型后接管仍在运行的 Service Worker）只把新配置交给已有的改写，改写在调用时读取当前配置。
  // 暗号经改写后的 toString 传递（原生 toString 忽略参数），不留任何可枚举的标记
  const MARK = 'fingerprint-mask';
  const toString = Function.prototype.toString;
  if (Reflect.apply(toString, toString, [MARK, mask]) === MARK) return;
  let cfg = mask;
  let kit: Any = null;
  let token: unknown = null;
  // 收起页面通道；在后面定义（要用到 disguise 等），先注入的本脚本收到带 bridge 的配置时调用
  let seal: (bridge: NonNullable<FingerprintMask['bridge']>) => void = () => undefined;
  /**
   * 别的 frame（realm）改写过的函数记在它自己的 WeakMap 里，用本 realm 的 toString 读会露出 Proxy
   * （"function () { [native code] }"，没有名字）。交给函数所属 realm 的 toString：经原型找到它，不是本 realm 的才用。
   * 页面自己可能换过 toString（如 core-js），换上的实现会再调到这里：本 realm 的函数不转交，转交途中再进来的也不再转交，否则无限递归
   */
  const own = Function.prototype;
  let asking = false;
  const foreign = (self: unknown): Any => {
    if (typeof self !== 'function' || asking) return null;
    try {
      const proto = Reflect.getPrototypeOf(self);
      // 只认别的 realm 的 Function.prototype（原型链上再往上只剩 Object.prototype），不是子类的父类
      const parent = proto && proto !== own ? Reflect.getPrototypeOf(proto) : null;
      if (!proto || !parent || Reflect.getPrototypeOf(parent)) return null;
      const ts = Reflect.getOwnPropertyDescriptor(proto, 'toString')?.value;
      return typeof ts === 'function' && ts !== patched && ts !== toString ? ts : null;
    } catch {
      return null;
    }
  };
  const patched = disguise(toString, (t, self, args) => {
    if (args[0] !== MARK) {
      const real = original.get(self);
      if (real) return Reflect.apply(t, real, args);
      const other = foreign(self);
      if (!other) return Reflect.apply(t, self, args);
      asking = true;
      try {
        return Reflect.apply(other, self, args);
      } finally {
        asking = false;
      }
    }
    if (args[1]) {
      cfg = args[1];
      if (cfg.bridge && !kit) seal(cfg.bridge);
    }
    return MARK;
  });
  Function.prototype.toString = patched;

  // ── 自动化标记 ──
  // 页面通道也从这里取：this 为暗号时交出 kit（见 shared/page-bridge.ts）
  const webdriver = g.Navigator && Object.getOwnPropertyDescriptor(g.Navigator.prototype, 'webdriver');
  if (webdriver?.get) {
    const get = disguise(webdriver.get, (t, self) => {
      if (kit && self === token) return kit;
      const real = Reflect.apply(t, self, []); // this 不对时按原样报错
      return cfg.stealth ? false : real;
    });
    Object.defineProperty(g.Navigator.prototype, 'webdriver', { ...webdriver, get });
  }

  // ── 页面通道 ──
  // 带 bridge 的配置在页面里最后注入（见 sessions.ts 的 seal）：这时 Playwright 的 binding 与控制器、页面通道的 kit
  // 都已就位，收起后删掉。Playwright 每次调用都按名字找这些全局，send 时同步放回、调用完立即删掉；它的返回值改由
  // 主进程直接交回，留在控制器里永远等不到结果的回调一并清掉（私有字段，版本变了只是不清，不出错）
  seal = (bridge) => {
    token = bridge.token;
    const held = new Map<string, PropertyDescriptor>();
    for (const name of bridge.hide) {
      const desc = Object.getOwnPropertyDescriptor(g, name);
      if (desc && delete g[name]) held.set(name, desc);
    }
    const others = [...held].filter(([name]) => name !== bridge.kit);
    const binding = held.get(bridge.binding)?.value;
    const controller = held.get(bridge.controller)?.value;
    kit = held.get(bridge.kit)?.value ?? { store: {} };
    kit.native = disguise;
    kit.send = (msg: unknown) => {
      if (typeof binding !== 'function') return;
      for (const [name, desc] of others) Object.defineProperty(g, name, desc);
      try {
        binding(msg)?.catch?.(() => undefined);
      } finally {
        for (const [name] of others) delete g[name];
        try {
          controller?._bindings?.get(bridge.binding)?.callbacks?.clear();
        } catch {
          // 同上
        }
      }
    };
    // 对话框处理在本脚本之前替换过 alert / confirm / prompt：补上伪装
    const dialog = kit.store.dialog;
    if (dialog) {
      for (const k of ['alert', 'confirm', 'prompt']) {
        if (typeof dialog.native?.[k] === 'function') g[k] = disguise(dialog.native[k], (_t, _self, args) => dialog.impl[k](...args));
      }
    }
  };
  if (mask.bridge) seal(mask.bridge);

  // ── 机型：CPU 核数、内存（页面与 Worker） ──
  const hardware = () => cfg.stealth?.hardware;
  for (const proto of [g.Navigator?.prototype, g.WorkerNavigator?.prototype]) {
    patchGetter(proto, 'hardwareConcurrency', (real) => hardware()?.cores ?? real());
    // Safari 没有 deviceMemory：删掉属性，'deviceMemory' in navigator 为 false
    if (hardware()?.memory === null) {
      if (proto && Object.getOwnPropertyDescriptor(proto, 'deviceMemory')) delete proto.deviceMemory;
    } else patchGetter(proto, 'deviceMemory', (real) => hardware()?.memory ?? real());
  }
  // ── 语音列表 ──
  patch(g.SpeechSynthesis?.prototype, 'getVoices', (t, self, args) => (cfg.stealth?.noVoices ? [] : Reflect.apply(t, self, args)));

  // Safari 身份：没有 window.chrome，也没有 Client Hints（navigator.userAgentData 整个不存在，页面与 Worker）
  if (cfg.stealth?.safari) {
    if (g.window === g && Object.getOwnPropertyDescriptor(g, 'chrome')?.configurable) delete g.chrome;
    for (const proto of [g.Navigator?.prototype, g.WorkerNavigator?.prototype]) {
      if (proto && Object.getOwnPropertyDescriptor(proto, 'userAgentData')) delete proto.userAgentData;
    }
  }

  // ── 显卡 ──
  for (const ctx of [g.WebGLRenderingContext, g.WebGL2RenderingContext]) {
    patch(ctx?.prototype, 'getParameter', (t, self, args) => {
      const value = Reflect.apply(t, self, args);
      // 未启用扩展时原样返回（null 并报 INVALID_ENUM），与真实行为一致
      const gpu = cfg.stealth?.gpu;
      if (value == null || !gpu) return value;
      if (args[0] === 0x9245) return gpu.vendor;
      if (args[0] === 0x9246) return gpu.renderer;
      return value;
    });
  }
  const adapterInfo = g.GPUAdapterInfo?.prototype;
  const gpuGetter = (key: string, value: (gpu: GpuInfo) => string) => patchGetter(adapterInfo, key, (real) => (cfg.stealth ? value(cfg.stealth.gpu) : real()));
  gpuGetter('vendor', (gpu) => gpu.webgpuVendor);
  gpuGetter('architecture', (gpu) => gpu.webgpuArchitecture);
  gpuGetter('device', () => '');
  gpuGetter('description', () => '');

  // ── Worker 里的 navigator ──
  const workerNavigator = g.WorkerNavigator?.prototype;
  if (mask.navigator && workerNavigator) {
    // 页面脚本不带 navigator（页面的身份由 CDP 设置），Worker 脚本总是带
    const nav = () => cfg.navigator!;
    patchGetter(workerNavigator, 'userAgent', () => nav().userAgent);
    patchGetter(workerNavigator, 'appVersion', () => nav().userAgent.replace(/^Mozilla\//, ''));
    // 空串为不覆盖（桌面身份沿用真实值）
    patchGetter(workerNavigator, 'platform', (real) => nav().platform || real());
    const uaData = g.NavigatorUAData?.prototype;
    // 品牌数组与真实一样每次返回同一个冻结对象，配置变化时才重建
    const brandsOf = new WeakMap<object, readonly object[]>();
    const noBrands = Object.freeze([]);
    const brands = () => {
      const meta = nav().userAgentMetadata;
      if (!meta) return noBrands;
      const cached = brandsOf.get(meta) ?? Object.freeze(meta.brands.map((b) => ({ ...b })));
      brandsOf.set(meta, cached);
      return cached;
    };
    // 无 Client Hints 的身份（Safari）：与页面一致，报空品牌
    const low = () => ({ brands: brands().map((b) => ({ ...b })), mobile: nav().userAgentMetadata?.mobile ?? false, platform: nav().userAgentMetadata?.platform ?? '' });
    patchGetter(uaData, 'brands', brands);
    patchGetter(uaData, 'mobile', () => nav().userAgentMetadata?.mobile ?? false);
    patchGetter(uaData, 'platform', () => nav().userAgentMetadata?.platform ?? '');
    patch(uaData, 'toJSON', () => low());
    patch(uaData, 'getHighEntropyValues', (t, self, args) => {
      // 先调用原函数：参数不合法时按原样拒绝
      const real: Promise<unknown> = Reflect.apply(t, self, args);
      const meta = nav().userAgentMetadata;
      const values: Record<string, unknown> = {
        architecture: meta?.architecture ?? '',
        bitness: meta?.bitness ?? '',
        model: meta?.model ?? '',
        platformVersion: meta?.platformVersion ?? '',
        fullVersionList: (meta?.fullVersionList ?? []).map((b) => ({ ...b })),
        uaFullVersion: meta?.fullVersionList.find((b) => b.brand === 'Google Chrome')?.version ?? '',
        formFactors: [...(meta?.formFactors ?? [])],
        wow64: meta?.wow64 ?? false,
      };
      return real.then(() => {
        const out: Record<string, unknown> = low();
        for (const hint of args[0] as string[]) if (hint in values) out[hint] = values[hint];
        return out;
      });
    });
  }

  // ── 噪声 ──
  const hash = (a: number, b: number) => {
    let h = ((cfg.stealth?.seed ?? 0) ^ Math.imul(a, 0x9e3779b1) ^ Math.imul(b + 0x632be5ab, 0x85ebca6b)) >>> 0;
    h = Math.imul(h ^ (h >>> 16), 0x45d9f3b);
    h = Math.imul(h ^ (h >>> 16), 0x45d9f3b);
    return (h ^ (h >>> 16)) >>> 0;
  };
  /** RGBA 像素加噪声；(x0, y0) 为数据左上角在画布上的位置，同一像素无论怎么读都得到同样的噪声 */
  const noisePixels = (data: Uint8Array | Uint8ClampedArray, width: number, x0: number, y0: number) => {
    if (!cfg.stealth || !(width > 0)) return;
    for (let i = 0; i + 7 < data.length; i += 4) {
      const px = i >> 2;
      const x = px % width;
      if (x === width - 1 || data[i + 3] === 0) continue;
      if (data[i] === data[i + 4] && data[i + 1] === data[i + 5] && data[i + 2] === data[i + 6] && data[i + 3] === data[i + 7]) continue;
      const h = hash(x0 + x, y0 + Math.floor(px / width));
      if (h % 8 !== 0) continue;
      data[i + ((h >>> 3) % 3)]! ^= 1;
    }
  };

  // Canvas：读像素时加噪声
  const rawGetImageData = new Map<Any, Any>();
  for (const ctx of [g.CanvasRenderingContext2D, g.OffscreenCanvasRenderingContext2D]) {
    if (!ctx) continue;
    rawGetImageData.set(ctx.prototype, ctx.prototype.getImageData);
    patch(ctx.prototype, 'getImageData', (t, self, args) => {
      const image: Any = Reflect.apply(t, self, args);
      // 与 RAW_PIXELS 一致：自动化自己的脚本读原始像素
      if (args[4]?.__rawPixels === true) return image;
      noisePixels(image.data, image.width, Math.trunc(Number(args[0])) || 0, Math.trunc(Number(args[1])) || 0);
      return image;
    });
  }
  /** 加了噪声的副本（不改动原画布）；画布受跨域污染等无法读取时返回 null，交给原函数按原样报错 */
  const noisyCopy = (source: Any, make: (w: number, h: number) => Any) => {
    try {
      const { width, height } = source;
      if (!width || !height) return null;
      const copy = make(width, height);
      const ctx = copy.getContext('2d');
      ctx.drawImage(source, 0, 0);
      const image: Any = Reflect.apply(rawGetImageData.get(Object.getPrototypeOf(ctx)), ctx, [0, 0, width, height]);
      noisePixels(image.data, width, 0, 0);
      ctx.putImageData(image, 0, 0);
      return copy;
    } catch {
      return null;
    }
  };
  const elementCopy = (w: number, h: number) => Object.assign(g.document.createElement('canvas'), { width: w, height: h });
  const offscreenCopy = (w: number, h: number) => new g.OffscreenCanvas(w, h);
  for (const key of ['toDataURL', 'toBlob']) {
    patch(g.HTMLCanvasElement?.prototype, key, (t, self, args) => Reflect.apply(t, (cfg.stealth && noisyCopy(self, elementCopy)) || self, args));
  }
  patch(g.OffscreenCanvas?.prototype, 'convertToBlob', (t, self, args) => Reflect.apply(t, (cfg.stealth && noisyCopy(self, offscreenCopy)) || self, args));
  for (const ctx of [g.WebGLRenderingContext, g.WebGL2RenderingContext]) {
    patch(ctx?.prototype, 'readPixels', (t, self, args) => {
      const result = Reflect.apply(t, self, args);
      const [x, y, width, , format, type, pixels] = args;
      // 只处理最常见的 RGBA / UNSIGNED_BYTE 读到数组
      if (pixels instanceof Uint8Array && format === 0x1908 && type === 0x1401) noisePixels(pixels, width, x, y);
      return result;
    });
  }

  // Audio：每个声道的采样只加一次噪声（getChannelData 返回的是缓冲区本身）
  const noisedChannels = new WeakMap<object, Set<number>>();
  const bufferProto = g.AudioBuffer?.prototype;
  const rawGetChannelData = bufferProto?.getChannelData;
  const noiseChannel = (buffer: Any, channel: number) => {
    const done = noisedChannels.get(buffer) ?? new Set<number>();
    noisedChannels.set(buffer, done);
    const samples: Float32Array = Reflect.apply(rawGetChannelData, buffer, [channel]);
    if (!cfg.stealth || done.has(channel)) return samples;
    done.add(channel);
    for (let i = 0; i < samples.length; i++) {
      if (samples[i] === 0) continue;
      const h = hash(i, channel + 0x5bd1e995);
      if (h % 64 === 0) samples[i]! *= 1 + (h & 64 ? 1e-6 : -1e-6);
    }
    return samples;
  };
  patch(bufferProto, 'getChannelData', (t, self, args) => {
    Reflect.apply(t, self, args); // 参数不合法时按原样报错
    return noiseChannel(self, Number(args[0]));
  });
  patch(bufferProto, 'copyFromChannel', (t, self, args) => {
    try {
      noiseChannel(self, Number(args[1]));
    } catch {
      // 参数不合法交给原函数报错
    }
    return Reflect.apply(t, self, args);
  });
  patch(g.AnalyserNode?.prototype, 'getFloatFrequencyData', (t, self, args) => {
    const result = Reflect.apply(t, self, args);
    const data: Float32Array = args[0];
    if (!cfg.stealth) return result;
    for (let i = 0; i < data.length; i++) {
      if (Number.isFinite(data[i])) data[i]! += ((hash(i, 0x27d4eb2f) % 2001) - 1000) * 1e-7;
    }
    return result;
  });
}
