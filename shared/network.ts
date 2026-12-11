/**
 * 网络设置的解析：当前选中的代理（或直连）、出口检查、时区与语言。主进程打开浏览器时用，界面上的即时校验也用。
 *
 * 时区与语言要和出口 IP 对得上（IP 在马尼拉、时区却是上海，是常见的风控信号），
 * 所以时区可以跟随出口检查的结果；语言按设置，同时决定 navigator.language 与 Accept-Language。
 */
import { t } from './i18n';
import type { NetworkSettings, ProxyProfile } from './types';

export type ProxyScheme = 'http' | 'https' | 'socks4' | 'socks5';

export interface ProxyConfig {
  /** 规范化后的地址：scheme://host:port */
  server: string;
  scheme: ProxyScheme;
  host: string;
  port: number;
  username: string;
  password: string;
  /** 不走代理的地址，逗号分隔 */
  bypass: string;
}

/** 解析好的网络设置：打开浏览器时按它配置代理、检查出口、设置时区与语言 */
export interface NetworkPlan {
  proxy: ProxyConfig | null;
  /** 需要检查出口时为检查地址，否则为 null */
  checkUrl: string | null;
  /** 期望的出口国家或地区代码（大写）；空为不限 */
  expect: string[];
  /** 空为跟随系统，auto 为跟随出口，否则为 IANA 时区名 */
  timezone: string;
  /** 空为跟随系统 */
  language: string;
}

/** 出口检查的结果 */
export interface ExitInfo {
  ip: string;
  /** 国家或地区代码（大写），查不到为空 */
  country: string;
  /** IANA 时区名，查不到为空 */
  timezone: string;
}

/** 报给页面的时区与语言；未设置的项跟随系统 */
export interface Region {
  timezone?: string;
  locale?: string;
}

const PROXY = /^(https?|socks[45]):\/\/([^\s/:@[\]]+|\[[0-9a-fA-F:.]+\]):(\d{1,5})\/?$/i;

/** 解析代理地址；格式不对时抛出说明 */
export function parseProxy(text: string): Pick<ProxyConfig, 'server' | 'scheme' | 'host' | 'port'> {
  const s = text.trim();
  if (/^[a-z0-9]+:\/\/[^/]*@/i.test(s))
    throw new Error(t('代理地址里不要写账号密码，请填在“代理账号”“代理密码”里', `Don't put the username and password in the proxy address; fill in "Username" and "Password" instead`));
  const m = PROXY.exec(s);
  const port = m ? Number(m[3]) : 0;
  if (!m || port < 1 || port > 65535)
    throw new Error(t(`代理地址格式应为 http://主机:端口 或 socks5://主机:端口：${s}`, `Proxy address should look like http://host:port or socks5://host:port: ${s}`));
  const scheme = m[1]!.toLowerCase() as ProxyScheme;
  const host = m[2]!;
  return { server: `${scheme}://${host}:${port}`, scheme, host, port };
}

export function isValidTimezone(tz: string): boolean {
  try {
    new Intl.DateTimeFormat('en', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

export function isValidLanguage(tag: string): boolean {
  try {
    return Intl.getCanonicalLocales(tag).length === 1;
  } catch {
    return false;
  }
}

/** 直连：不检查出口，时区与语言跟随系统 */
export const DIRECT: NetworkPlan = { proxy: null, checkUrl: null, expect: [], timezone: '', language: '' };

/** 代理在界面和日志里的名称 */
export const proxyLabel = (p: ProxyProfile) => p.name.trim() || p.proxy.trim() || t('未命名代理', 'Unnamed proxy');

/** 当前选中的代理；直连为 null。选中的代理已被删除时抛出说明（不会悄悄改成直连） */
export function activeProxy(settings: NetworkSettings): ProxyProfile | null {
  if (!settings.activeProxyId) return null;
  const p = settings.proxies.find((x) => x.id === settings.activeProxyId);
  if (!p) throw new Error(t('选中的代理已被删除，请在“网络”里重新选择代理或直连', 'The selected proxy was deleted; choose a proxy or direct again in "Network"'));
  return p;
}

/** 校验当前选择（某个代理或直连）；格式不对时抛出说明 */
export function resolveNetwork(settings: NetworkSettings): NetworkPlan {
  const p = activeProxy(settings);
  return p ? resolveProxy(p, settings.ipCheckUrl) : DIRECT;
}

/** 校验一个代理；出错时说明带上代理的名称 */
export function resolveProxy(profile: ProxyProfile, ipCheckUrl: string): NetworkPlan {
  try {
    return resolve(profile, ipCheckUrl);
  } catch (e) {
    const name = proxyLabel(profile);
    throw new Error(t(`代理「${name}」：${(e as Error).message}`, `Proxy "${name}": ${(e as Error).message}`));
  }
}

/** 一个代理的设置问题（说明不带代理名称，列出代理时显示）；没有问题返回 null */
export function proxyProblem(profile: ProxyProfile, ipCheckUrl: string): string | null {
  try {
    resolve(profile, ipCheckUrl);
    return null;
  } catch (e) {
    return (e as Error).message;
  }
}

function resolve(profile: ProxyProfile, ipCheckUrl: string): NetworkPlan {
  const v = {
    proxy: profile.proxy.trim(),
    username: profile.username.trim(),
    password: profile.password.trim(),
    bypass: profile.bypass.trim(),
    checkUrl: ipCheckUrl.trim(),
    expect: profile.expectCountry.trim(),
    timezone: profile.timezone.trim(),
    language: profile.language.trim(),
  };

  if (!v.proxy) throw new Error(t('没有填代理地址', 'No proxy address'));
  const p = parseProxy(v.proxy);
  if (p.scheme.startsWith('socks') && (v.username || v.password))
    throw new Error(t('SOCKS 代理不支持账号密码（Chromium 的限制），请改用 HTTP 代理', `SOCKS proxies don't support username and password (a Chromium limitation); use an HTTP proxy instead`));
  if (v.password && !v.username) throw new Error(t('填了代理密码但没有代理账号', 'Proxy password is set but username is empty'));
  const proxy: ProxyConfig = { ...p, username: v.username, password: v.password, bypass: v.bypass };

  const expect = v.expect
    .split(/[\s,，]+/)
    .filter(Boolean)
    .map((c) => c.toUpperCase());
  const bad = expect.find((c) => !/^[A-Z]{2}$/.test(c));
  if (bad) throw new Error(t(`期望地区应为两位国家或地区代码（如 PH、SG）：${bad}`, `Expected region should be a two-letter country or region code (e.g. PH, SG): ${bad}`));

  const timezone = v.timezone.toLowerCase() === 'auto' ? 'auto' : v.timezone;
  if (timezone && timezone !== 'auto' && !isValidTimezone(timezone))
    throw new Error(t(`时区无效：${timezone}（应为 IANA 名称，如 Asia/Manila）`, `Invalid time zone: ${timezone} (use an IANA name, e.g. Asia/Manila)`));
  if (v.language && !isValidLanguage(v.language)) throw new Error(t(`语言无效：${v.language}（如 en-PH、zh-CN）`, `Invalid language: ${v.language} (e.g. en-PH, zh-CN)`));

  if (!v.checkUrl && (expect.length > 0 || timezone === 'auto'))
    throw new Error(t('设了期望地区或时区跟随出口，需要填写出口检查地址', 'An expected region or a time zone that follows the exit IP needs an exit check URL'));
  if (v.checkUrl && !/^https?:\/\//i.test(v.checkUrl))
    throw new Error(t(`出口检查地址应以 http:// 或 https:// 开头：${v.checkUrl}`, `Exit check URL should start with http:// or https://: ${v.checkUrl}`));

  return { proxy, checkUrl: v.checkUrl || null, expect, timezone, language: v.language };
}

const pick = (o: Record<string, unknown>, keys: string[]) => {
  for (const k of keys) {
    const x = o[k];
    if (typeof x === 'string' && x.trim()) return x.trim();
    if (x && typeof x === 'object' && typeof (x as { id?: unknown }).id === 'string') return (x as { id: string }).id;
  }
  return '';
};

/** 从查 IP 服务的 JSON 里取出 IP、国家、时区（兼容 ipinfo.io、ip-api.com、ipapi.co 等常见字段名） */
export function parseExitInfo(json: unknown): ExitInfo {
  if (!json || typeof json !== 'object' || Array.isArray(json)) throw new Error(t('出口检查地址返回的不是 JSON 对象', 'The exit check URL did not return a JSON object'));
  const o = json as Record<string, unknown>;
  const ip = pick(o, ['ip', 'query', 'ip_address', 'origin']);
  if (!ip) throw new Error(t('出口检查地址返回的 JSON 里没有 IP', 'The JSON from the exit check URL has no IP'));
  const country = [pick(o, ['country_code', 'countryCode']), pick(o, ['country'])].find((c) => /^[A-Za-z]{2}$/.test(c)) ?? '';
  const timezone = pick(o, ['timezone', 'time_zone']);
  return { ip, country: country.toUpperCase(), timezone: isValidTimezone(timezone) ? timezone : '' };
}

/** 出口不符合期望时返回说明，符合返回空串 */
export function exitProblem(plan: NetworkPlan, exit: ExitInfo): string {
  if (plan.expect.length && !plan.expect.includes(exit.country)) {
    const where = exit.country || t('未知地区', 'an unknown region');
    const expect = plan.expect.join(' / ');
    return t(`出口 IP ${exit.ip} 在 ${where}，不是期望的 ${expect}`, `Exit IP ${exit.ip} is in ${where}, not the expected ${expect}`);
  }
  if (plan.timezone === 'auto' && !exit.timezone) return t('出口检查没有返回时区，无法让时区跟随出口', `The exit check returned no time zone, so the time zone can't follow the exit IP`);
  return '';
}

/** 页面的时区与语言：时区跟随出口时取检查结果 */
export function regionOf(plan: NetworkPlan, exit: ExitInfo | null): Region {
  const timezone = plan.timezone === 'auto' ? exit?.timezone || undefined : plan.timezone || undefined;
  return { timezone, locale: plan.language || undefined };
}

/** Accept-Language / navigator.languages：en-PH → en-PH,en（权重由浏览器补上） */
export function acceptLanguage(locale: string): string {
  const base = locale.split('-')[0]!;
  return base && base !== locale ? `${locale},${base}` : locale;
}
