/**
 * 指纹改写：浏览器内核改不了的指纹，在页面代码之前注入脚本改写。
 * 页面与各层 iframe（含 JS 新建的空白 iframe）经 addInitScript 注入；Worker 由 WorkerMask 注入同一段脚本。
 *
 * - 显卡：WebGL / WebGL2 的 UNMASKED_VENDOR_WEBGL / UNMASKED_RENDERER_WEBGL 与 WebGPU 适配器信息报固定值；
 * - Canvas：读出像素（getImageData、readPixels、toDataURL、toBlob、convertToBlob）时加噪声；
 * - Audio：AudioBuffer 的采样与 AnalyserNode 的频谱加噪声。
 *
 * 噪声由种子（按账号固定）和像素位置 / 采样序号决定：同一账号多次读取结果一致，不同账号各不相同；
 * Canvas 只改颜色与右侧相邻像素不同的像素（文字、图形边缘），纯色区域保持纯色，避免被"同色像素不一致"识破。
 * 用户脚本要按精确颜色判断时用 snoopy.pixels(ctx, x, y, w, h)：getImageData 的第 5 个参数带 RAW_PIXELS 时不加噪声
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
  gpu: GpuInfo;
  /** 噪声种子（32 位无符号整数） */
  seed: number;
  /** 仅 Worker 用：报给 Worker 的身份 */
  navigator?: Pick<BrowserIdentity, 'userAgent' | 'platform' | 'userAgentMetadata'>;
}

/** getImageData 设置对象里带上此字段为 true 时返回不加噪声的像素；maskFingerprint 内按同名字面量判断 */
export const RAW_PIXELS = '__snoopyRawPixels';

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
  const MARK = 'snoopy-fingerprint-mask';
  const toString = Function.prototype.toString;
  if (Reflect.apply(toString, toString, [MARK, mask]) === MARK) return;
  let cfg = mask;
  Function.prototype.toString = disguise(toString, (t, self, args) => {
    if (args[0] !== MARK) return Reflect.apply(t, original.get(self) ?? self, args);
    if (args[1]) cfg = args[1];
    return MARK;
  });

  // ── 显卡 ──
  for (const ctx of [g.WebGLRenderingContext, g.WebGL2RenderingContext]) {
    patch(ctx?.prototype, 'getParameter', (t, self, args) => {
      const value = Reflect.apply(t, self, args);
      // 未启用扩展时原样返回（null 并报 INVALID_ENUM），与真实行为一致
      if (value == null) return value;
      if (args[0] === 0x9245) return cfg.gpu.vendor;
      if (args[0] === 0x9246) return cfg.gpu.renderer;
      return value;
    });
  }
  const adapterInfo = g.GPUAdapterInfo?.prototype;
  patchGetter(adapterInfo, 'vendor', () => cfg.gpu.webgpuVendor);
  patchGetter(adapterInfo, 'architecture', () => cfg.gpu.webgpuArchitecture);
  patchGetter(adapterInfo, 'device', () => '');
  patchGetter(adapterInfo, 'description', () => '');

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
    let h = (cfg.seed ^ Math.imul(a, 0x9e3779b1) ^ Math.imul(b + 0x632be5ab, 0x85ebca6b)) >>> 0;
    h = Math.imul(h ^ (h >>> 16), 0x45d9f3b);
    h = Math.imul(h ^ (h >>> 16), 0x45d9f3b);
    return (h ^ (h >>> 16)) >>> 0;
  };
  /** RGBA 像素加噪声；(x0, y0) 为数据左上角在画布上的位置，同一像素无论怎么读都得到同样的噪声 */
  const noisePixels = (data: Uint8Array | Uint8ClampedArray, width: number, x0: number, y0: number) => {
    if (!(width > 0)) return;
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
      if (args[4]?.__snoopyRawPixels === true) return image;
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
    patch(g.HTMLCanvasElement?.prototype, key, (t, self, args) => Reflect.apply(t, noisyCopy(self, elementCopy) ?? self, args));
  }
  patch(g.OffscreenCanvas?.prototype, 'convertToBlob', (t, self, args) => Reflect.apply(t, noisyCopy(self, offscreenCopy) ?? self, args));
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
    if (done.has(channel)) return samples;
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
    for (let i = 0; i < data.length; i++) {
      if (Number.isFinite(data[i])) data[i]! += ((hash(i, 0x27d4eb2f) % 2001) - 1000) * 1e-7;
    }
    return result;
  });
}
