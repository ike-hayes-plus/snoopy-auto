/**
 * 页面绑定匹配。
 *
 * - 始终忽略 #hash；ignoreQuery 时同时忽略 ?query。
 * - 路径末尾的 `/` 视为无（根路径除外），域名大小写、默认端口由 URL 标准化处理。
 * - pattern 以 `/` 开头：exact / prefix / wildcard 只与“路径(+query)”比较；
 *   以 `scheme://` 开头：与完整网址比较。contains / regex 始终作用于完整网址。
 * - pattern 为空：不限页面，任何网址都匹配。
 * - pattern 中的 {{变量}} 需由调用方先替换（见 variables.ts）。
 */
import type { UrlBinding } from './types';
import { t } from './i18n';

interface NormalizedUrl {
  /** 完整网址（无 hash） */
  full: string;
  /** 路径 + 可选 query */
  path: string;
}

function trimTrailingSlash(pathname: string): string {
  return pathname.length > 1 ? pathname.replace(/\/+$/, '') || '/' : pathname;
}

function stripHash(s: string): string {
  const i = s.indexOf('#');
  return i === -1 ? s : s.slice(0, i);
}

function stripQuery(s: string): string {
  const i = s.indexOf('?');
  return i === -1 ? s : s.slice(0, i);
}

function normalizeUrl(raw: string, ignoreQuery: boolean): NormalizedUrl | null {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return null;
  }
  const search = ignoreQuery ? '' : u.search;
  if (u.origin === 'null') {
    // about:blank、data: 等非层级网址
    const full = ignoreQuery ? stripQuery(stripHash(u.href)) : stripHash(u.href);
    return { full, path: full };
  }
  const path = trimTrailingSlash(u.pathname) + search;
  return { full: u.origin + path, path };
}

const isAbsolute = (p: string) => /^[a-z][a-z\d+.-]*:/i.test(p);

/** 把 exact / prefix 的 pattern 标准化成与目标网址同一形态 */
function normalizePattern(pattern: string, ignoreQuery: boolean): string | null {
  if (isAbsolute(pattern)) {
    return normalizeUrl(pattern, ignoreQuery)?.full ?? null;
  }
  if (pattern.startsWith('/')) {
    let p = stripHash(pattern);
    if (ignoreQuery) p = stripQuery(p);
    const q = p.indexOf('?');
    return q === -1 ? trimTrailingSlash(p) : trimTrailingSlash(p.slice(0, q)) + p.slice(q);
  }
  return null;
}

function wildcardToRegExp(pattern: string): RegExp {
  const body = pattern
    .split('*')
    .map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
    .join('.*');
  return new RegExp(`^${body}$`);
}

/** 校验绑定规则；返回错误信息，合法时返回 null */
export function validateBinding(binding: UrlBinding): string | null {
  const pattern = binding.pattern.trim();
  if (!pattern) return null;
  switch (binding.matchMode) {
    case 'exact':
    case 'prefix':
      return normalizePattern(pattern, binding.ignoreQuery) === null
        ? t('网址需以 http(s):// 或 / 开头', 'URL must start with http(s):// or /')
        : null;
    case 'wildcard':
      return isAbsolute(pattern) || pattern.startsWith('/') ? null : t('网址需以 http(s):// 或 / 开头', 'URL must start with http(s):// or /');
    case 'regex':
      try {
        new RegExp(pattern);
        return null;
      } catch (e) {
        return t(`正则表达式无效：${(e as Error).message}`, `Invalid regular expression: ${(e as Error).message}`);
      }
    case 'contains':
      return null;
  }
}

/** 判断网址是否命中绑定；规则非法时视为不匹配（UI 用 validateBinding 提示） */
export function matchUrl(url: string, binding: UrlBinding): boolean {
  const pattern = binding.pattern.trim();
  if (!pattern) return true;
  const target = normalizeUrl(url, binding.ignoreQuery);
  if (!target) return false;

  switch (binding.matchMode) {
    case 'exact':
    case 'prefix': {
      const p = normalizePattern(pattern, binding.ignoreQuery);
      if (p === null) return false;
      const subject = isAbsolute(pattern) ? target.full : target.path;
      return binding.matchMode === 'exact' ? subject === p : subject.startsWith(p);
    }
    case 'wildcard': {
      let p = stripHash(pattern);
      if (binding.ignoreQuery) p = stripQuery(p);
      const subject = isAbsolute(pattern) ? target.full : pattern.startsWith('/') ? target.path : null;
      return subject !== null && wildcardToRegExp(p).test(subject);
    }
    case 'contains':
      return target.full.includes(pattern);
    case 'regex':
      try {
        return new RegExp(pattern).test(target.full);
      } catch {
        return false;
      }
  }
}
