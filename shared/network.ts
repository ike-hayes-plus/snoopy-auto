/**
 * 网络设置的解析：代理地址、出口检查、时区与语言。主进程打开浏览器时用，界面上的即时校验也用。
 *
 * 时区与语言要和出口 IP 对得上（IP 在马尼拉、时区却是上海，是常见的风控信号），
 * 所以时区可以跟随出口检查的结果；语言按设置，同时决定 navigator.language 与 Accept-Language。
 */
import type { NetworkSettings, Variable } from './types';
import { interpolate } from './variables';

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
  const t = text.trim();
  if (/^[a-z0-9]+:\/\/[^/]*@/i.test(t)) throw new Error('代理地址里不要写账号密码，请填在“代理账号”“代理密码”里');
  const m = PROXY.exec(t);
  const port = m ? Number(m[3]) : 0;
  if (!m || port < 1 || port > 65535) throw new Error(`代理地址格式应为 http://主机:端口 或 socks5://主机:端口：${t}`);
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

/** 按变量取值并校验；变量未定义或格式不对时抛出说明 */
export function resolveNetwork(settings: NetworkSettings, variables: readonly Variable[]): NetworkPlan {
  const missing = new Set<string>();
  const fill = (s: string) => {
    const r = interpolate(s, variables);
    r.missing.forEach((m) => missing.add(m));
    return r.text.trim();
  };
  const v = {
    proxy: fill(settings.proxy),
    username: fill(settings.proxyUsername),
    password: fill(settings.proxyPassword),
    bypass: fill(settings.proxyBypass),
    checkUrl: fill(settings.ipCheckUrl),
    expect: fill(settings.expectCountry),
    timezone: fill(settings.timezone),
    language: fill(settings.language),
  };
  if (missing.size) throw new Error(`网络设置中的变量未定义：${[...missing].join('、')}`);

  let proxy: ProxyConfig | null = null;
  if (v.proxy) {
    const p = parseProxy(v.proxy);
    if (p.scheme.startsWith('socks') && (v.username || v.password)) throw new Error('SOCKS 代理不支持账号密码（Chromium 的限制），请改用 HTTP 代理');
    if (v.password && !v.username) throw new Error('填了代理密码但没有代理账号');
    proxy = { ...p, username: v.username, password: v.password, bypass: v.bypass };
  }

  const expect = v.expect
    .split(/[\s,，]+/)
    .filter(Boolean)
    .map((c) => c.toUpperCase());
  const bad = expect.find((c) => !/^[A-Z]{2}$/.test(c));
  if (bad) throw new Error(`期望地区应为两位国家或地区代码（如 PH、SG）：${bad}`);

  const timezone = v.timezone.toLowerCase() === 'auto' ? 'auto' : v.timezone;
  if (timezone && timezone !== 'auto' && !isValidTimezone(timezone)) throw new Error(`时区无效：${timezone}（应为 IANA 名称，如 Asia/Manila）`);
  if (v.language && !isValidLanguage(v.language)) throw new Error(`语言无效：${v.language}（如 en-PH、zh-CN）`);

  const needCheck = !!proxy || expect.length > 0 || timezone === 'auto';
  if (needCheck && !v.checkUrl && (expect.length > 0 || timezone === 'auto')) throw new Error('设了期望地区或时区跟随出口，需要填写出口检查地址');
  if (v.checkUrl && !/^https?:\/\//i.test(v.checkUrl)) throw new Error(`出口检查地址应以 http:// 或 https:// 开头：${v.checkUrl}`);

  return { proxy, checkUrl: needCheck && v.checkUrl ? v.checkUrl : null, expect, timezone, language: v.language };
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
  if (!json || typeof json !== 'object' || Array.isArray(json)) throw new Error('出口检查地址返回的不是 JSON 对象');
  const o = json as Record<string, unknown>;
  const ip = pick(o, ['ip', 'query', 'ip_address', 'origin']);
  if (!ip) throw new Error('出口检查地址返回的 JSON 里没有 IP');
  const country = [pick(o, ['country_code', 'countryCode']), pick(o, ['country'])].find((c) => /^[A-Za-z]{2}$/.test(c)) ?? '';
  const timezone = pick(o, ['timezone', 'time_zone']);
  return { ip, country: country.toUpperCase(), timezone: isValidTimezone(timezone) ? timezone : '' };
}

/** 出口不符合期望时返回说明，符合返回空串 */
export function exitProblem(plan: NetworkPlan, exit: ExitInfo): string {
  if (plan.expect.length && !plan.expect.includes(exit.country)) return `出口 IP ${exit.ip} 在 ${exit.country || '未知地区'}，不是期望的 ${plan.expect.join(' / ')}`;
  if (plan.timezone === 'auto' && !exit.timezone) return `出口检查没有返回时区，无法让时区跟随出口`;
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
