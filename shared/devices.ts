/**
 * 视口机型与报给网站的浏览器身份。
 *
 * - 机型：尺寸预设，H5 模式下选机型时尺寸、UA、像素比一起切换（与 Chrome 开发者工具的设备模式一致）。
 * - 身份：UA、navigator.platform 与 UA Client Hints（navigator.userAgentData 和 sec-ch-ua* 请求头）
 *   必须相互一致，否则网站一比对就能识别出模拟：
 *   iPhone / iPad 的 Safari 没有 Client Hints；Android 与桌面 Chrome 有，品牌列表按 Chrome 的规则生成。
 * - 不报本机的真实信息：系统版本、架构、显卡都按机型（桌面按系统种类）报固定的常见值；
 *   系统种类本身已在 UA 里，桌面身份沿用本机系统种类。
 */
import { t } from './i18n';
import type { BrowserSettings } from './types';

/** CDP Emulation.UserAgentMetadata */
export interface UserAgentMetadata {
  brands: { brand: string; version: string }[];
  fullVersionList: { brand: string; version: string }[];
  platform: string;
  platformVersion: string;
  architecture: string;
  model: string;
  mobile: boolean;
  bitness: string;
  wow64: boolean;
  formFactors: string[];
}

/** 报给页面的显卡：WebGL 的 UNMASKED_VENDOR / UNMASKED_RENDERER 与 WebGPU 适配器信息 */
export interface GpuInfo {
  vendor: string;
  renderer: string;
  webgpuVendor: string;
  webgpuArchitecture: string;
}

/** 页面看到的浏览器身份：UA 部分对应 CDP Emulation.setUserAgentOverride 的参数 */
export interface BrowserIdentity {
  userAgent: string;
  /** navigator.platform；空串为不覆盖 */
  platform: string;
  /** 无则没有 Client Hints（Safari） */
  userAgentMetadata?: UserAgentMetadata;
  gpu: GpuInfo;
  /** 机型的 CPU 核数与内存（GB，null 为像 Safari 一样没有 deviceMemory）；无则沿用本机（桌面身份）。只在反检测时报 */
  hardware?: { cores: number; memory: number | null };
}

export interface MobileProfile extends BrowserIdentity {
  deviceScaleFactor: number;
  /** 机型的屏幕尺寸（CSS 像素）；反检测时 screen 报这个，不随自定义 / 自适应视口变 */
  screen: { width: number; height: number };
}

/** Safari 把 hardwareConcurrency 限定为 4 或 8（WebKit r286550），六核的 iPhone 报 4；没有 deviceMemory */
const APPLE_HARDWARE = { cores: 4, memory: null };

export type DesktopOs = 'macOS' | 'Windows' | 'Linux';

/** 桌面身份按系统种类报固定的常见值，不报本机真实的系统版本、架构与显卡 */
const DESKTOP: Record<DesktopOs, Pick<UserAgentMetadata, 'platformVersion' | 'architecture' | 'bitness'> & { gpu: GpuInfo }> = {
  macOS: {
    platformVersion: '15.6.1',
    architecture: 'arm',
    bitness: '64',
    gpu: {
      vendor: 'Google Inc. (Apple)',
      renderer: 'ANGLE (Apple, ANGLE Metal Renderer: Apple M1, Unspecified Version)',
      webgpuVendor: 'apple',
      webgpuArchitecture: 'metal-3',
    },
  },
  // Windows 11 24H2 起 Chrome 报 19.0.0
  Windows: {
    platformVersion: '19.0.0',
    architecture: 'x86',
    bitness: '64',
    gpu: {
      vendor: 'Google Inc. (Intel)',
      renderer: 'ANGLE (Intel, Intel(R) UHD Graphics 620 (0x00005917) Direct3D11 vs_5_0 ps_5_0, D3D11)',
      webgpuVendor: 'intel',
      webgpuArchitecture: 'gen-9',
    },
  },
  Linux: {
    platformVersion: '6.8.0',
    architecture: 'x86',
    bitness: '64',
    gpu: {
      vendor: 'Google Inc. (Intel)',
      renderer: 'ANGLE (Intel, Mesa Intel(R) UHD Graphics 620 (KBL GT2), OpenGL 4.6)',
      webgpuVendor: 'intel',
      webgpuArchitecture: 'gen-9',
    },
  },
};

const APPLE_GPU: GpuInfo = { vendor: 'Apple Inc.', renderer: 'Apple GPU', webgpuVendor: 'apple', webgpuArchitecture: 'metal-3' };
/** Galaxy S21（SM-G991B，Exynos 2100） */
const MALI_GPU: GpuInfo = { vendor: 'ARM', renderer: 'Mali-G78', webgpuVendor: 'arm', webgpuArchitecture: 'valhall' };

const IOS = '18_0';
export const IPHONE_UA = `Mozilla/5.0 (iPhone; CPU iPhone OS ${IOS} like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1`;
const IPAD_UA = `Mozilla/5.0 (iPad; CPU OS ${IOS} like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1`;
/** Android Chrome 的精简 UA（Chrome 110 起的标准格式）；%s 为浏览器内核主版本号 */
const ANDROID_UA = 'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/%s.0.0.0 Mobile Safari/537.36';

type Kind = 'iphone' | 'ipad' | 'android';
const IPHONE = { kind: 'iphone' as Kind, deviceScaleFactor: 3 };

export interface DevicePreset {
  w: number;
  h: number;
  /** 界面上的名称（桌面尺寸的名称随界面语言） */
  label(): string;
  /** H5 模式下的设备参数；桌面尺寸没有，按默认 iPhone */
  mobile?: { kind: Kind; deviceScaleFactor: number };
}

export const DEVICE_PRESETS: DevicePreset[] = [
  { w: 390, h: 844, label: () => 'iPhone 15 Pro', mobile: IPHONE },
  { w: 393, h: 852, label: () => 'iPhone 16', mobile: IPHONE },
  { w: 375, h: 667, label: () => 'iPhone SE', mobile: { kind: 'iphone', deviceScaleFactor: 2 } },
  { w: 414, h: 896, label: () => 'iPhone 11', mobile: { kind: 'iphone', deviceScaleFactor: 2 } },
  { w: 360, h: 800, label: () => 'Android', mobile: { kind: 'android', deviceScaleFactor: 3 } },
  { w: 768, h: 1024, label: () => 'iPad', mobile: { kind: 'ipad', deviceScaleFactor: 2 } },
  { w: 1280, h: 800, label: () => t('笔记本', 'Laptop') },
  { w: 1440, h: 900, label: () => t('桌面', 'Desktop') },
  { w: 1920, h: 1080, label: () => t('全高清', 'Full HD') },
];

const majorOf = (version: string) => /^\d+/.exec(version)?.[0] ?? '0';

/**
 * Chrome 的品牌列表（含 GREASE 假品牌），与 Chromium GenerateBrandVersionList 一致：
 * 假品牌的字符、版本和三者顺序都由主版本号决定，真 Chrome 158 为 Chromium, Not.A/Brand(24), Google Chrome。
 */
export function chromeBrands(fullVersion: string): Pick<UserAgentMetadata, 'brands' | 'fullVersionList'> {
  const major = majorOf(fullVersion);
  const seed = Number(major);
  const chars = [' ', '(', ':', '-', '.', '/', ')', ';', '=', '?', '_'];
  const greaseBrand = `Not${chars[seed % 11]}A${chars[(seed + 1) % 11]}Brand`;
  const greaseVersion = ['8', '99', '24'][seed % 3]!;
  const order = [
    [0, 1, 2],
    [0, 2, 1],
    [1, 0, 2],
    [1, 2, 0],
    [2, 0, 1],
    [2, 1, 0],
  ][seed % 6]!;
  const list = (grease: string, chrome: string) => {
    const out: { brand: string; version: string }[] = [];
    out[order[0]!] = { brand: greaseBrand, version: grease };
    out[order[1]!] = { brand: 'Chromium', version: chrome };
    out[order[2]!] = { brand: 'Google Chrome', version: chrome };
    return out;
  };
  return { brands: list(greaseVersion, major), fullVersionList: list(`${greaseVersion}.0.0.0`, fullVersion) };
}

/**
 * 桌面身份：沿用浏览器自己的 UA（系统种类与本机一致），版本号精简为 主版本.0.0.0（真 Chrome 的格式），
 * 系统版本、架构、显卡按系统种类报固定值
 */
export function desktopIdentity(userAgent: string, chromeVersion: string, os: DesktopOs): BrowserIdentity {
  const { gpu, ...platform } = DESKTOP[os];
  return {
    userAgent: userAgent.replace('HeadlessChrome/', 'Chrome/').replace(/Chrome\/[\d.]+/, `Chrome/${majorOf(chromeVersion)}.0.0.0`),
    platform: '',
    userAgentMetadata: { ...chromeBrands(chromeVersion), platform: os, ...platform, model: '', mobile: false, wow64: false, formFactors: ['Desktop'] },
    gpu,
  };
}

/** 实际模拟的设置：viewport 为页面真正的大小，device 为所选机型的 */
export type EmulatedSettings = BrowserSettings & { device?: BrowserSettings['viewport'] };

/**
 * H5 模式下按所选机型（视口尺寸）给出身份与像素比；自定义尺寸、自适应、桌面尺寸按默认 iPhone。
 * device 为机型的尺寸：视口比机型的屏幕矮时（页面高度跟着窗口走）按它认机型。
 * chromeVersion 为实际浏览器内核版本（如 156.0.8078.129），用于 Android Chrome 的 UA 与 Client Hints。
 */
export function mobileProfile(settings: Pick<EmulatedSettings, 'viewport' | 'responsive' | 'device'>, chromeVersion: string): MobileProfile {
  const { width, height } = settings.device ?? settings.viewport;
  const preset = settings.responsive ? undefined : DEVICE_PRESETS.find((p) => p.w === width && p.h === height)?.mobile;
  const { kind, deviceScaleFactor } = preset ?? IPHONE;
  // 没对上机型（自定义、自适应、桌面尺寸）时按默认 iPhone 15 Pro 的屏幕
  const screen = preset ? { width, height } : { width: 390, height: 844 };
  if (kind === 'iphone') return { userAgent: IPHONE_UA, platform: 'iPhone', deviceScaleFactor, screen, gpu: APPLE_GPU, hardware: APPLE_HARDWARE };
  if (kind === 'ipad') return { userAgent: IPAD_UA, platform: 'iPad', deviceScaleFactor, screen, gpu: APPLE_GPU, hardware: APPLE_HARDWARE };
  return {
    userAgent: ANDROID_UA.replace('%s', majorOf(chromeVersion)),
    platform: 'Linux armv81',
    deviceScaleFactor,
    screen,
    gpu: MALI_GPU,
    // Exynos 2100 八核、8GB（deviceMemory 最大只报 8）
    hardware: { cores: 8, memory: 8 },
    // 360×800 @3x 对应 Galaxy S21
    userAgentMetadata: {
      ...chromeBrands(chromeVersion),
      platform: 'Android',
      platformVersion: '14.0.0',
      architecture: '',
      model: 'SM-G991B',
      mobile: true,
      bitness: '',
      wow64: false,
      formFactors: ['Mobile'],
    },
  };
}

/**
 * Client Hints 请求头：低熵的三项 Chrome 对每个安全来源的请求都发送；
 * 高熵的只在服务器用 Accept-CH 要过之后发送（requested 为该来源要过的请求头名，小写）。
 * 身份无 Client Hints（Safari）时为 null。
 */
export function clientHintHeaders(identity: BrowserIdentity, requested: ReadonlySet<string> = new Set()): Record<string, string> | null {
  const m = identity.userAgentMetadata;
  if (!m) return null;
  const quote = (s: string) => `"${s}"`;
  const brandList = (list: { brand: string; version: string }[]) => list.map((b) => `"${b.brand}";v="${b.version}"`).join(', ');
  const headers: Record<string, string> = {
    'sec-ch-ua': brandList(m.brands),
    'sec-ch-ua-mobile': m.mobile ? '?1' : '?0',
    'sec-ch-ua-platform': quote(m.platform),
  };
  const full = m.fullVersionList.find((b) => b.brand === 'Google Chrome') ?? m.fullVersionList.find((b) => b.brand === 'Chromium');
  const high: Record<string, string> = {
    'sec-ch-ua-arch': quote(m.architecture),
    'sec-ch-ua-bitness': quote(m.bitness),
    'sec-ch-ua-full-version': quote(full?.version ?? ''),
    'sec-ch-ua-full-version-list': brandList(m.fullVersionList),
    'sec-ch-ua-model': quote(m.model),
    'sec-ch-ua-platform-version': quote(m.platformVersion),
    'sec-ch-ua-wow64': m.wow64 ? '?1' : '?0',
    'sec-ch-ua-form-factors': m.formFactors.map(quote).join(', '),
  };
  for (const name of requested) if (name in high) headers[name] = high[name]!;
  return headers;
}

/** 解析 Accept-CH 响应头：要求的请求头名（小写） */
export function acceptedClientHints(header: string): Set<string> {
  return new Set(
    header
      .split(',')
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean),
  );
}

/** Chrome 只对安全来源发送 Client Hints：https / wss 与本机地址 */
export function sendsClientHints(url: string): boolean {
  try {
    const u = new URL(url);
    if (u.protocol === 'https:' || u.protocol === 'wss:') return true;
    if (u.protocol !== 'http:' && u.protocol !== 'ws:') return false;
    const host = u.hostname;
    return host === 'localhost' || host.endsWith('.localhost') || host === '[::1]' || /^127\./.test(host);
  } catch {
    return false;
  }
}
