import { describe, expect, it } from 'vitest';
import { matchUrl, validateBinding } from './url-matcher';
import type { UrlBinding } from './types';

const b = (pattern: string, matchMode: UrlBinding['matchMode'], ignoreQuery = true): UrlBinding => ({
  pattern,
  matchMode,
  ignoreQuery,
  framePath: [],
});

const URL1 = 'https://M.Game-Promo.h5:443/activity/claim/?user_id=8921#top';

describe('matchUrl', () => {
  it('空规则不限页面', () => {
    expect(matchUrl('about:blank', b('', 'exact'))).toBe(true);
  });

  it('exact：路径规则，忽略 hash、query、末尾斜杠', () => {
    expect(matchUrl(URL1, b('/activity/claim', 'exact'))).toBe(true);
    expect(matchUrl(URL1, b('/activity', 'exact'))).toBe(false);
    expect(matchUrl(URL1, b('/activity/claim?user_id=8921', 'exact', false))).toBe(true);
    expect(matchUrl(URL1, b('/activity/claim?user_id=1', 'exact', false))).toBe(false);
  });

  it('exact：完整网址，域名大小写与默认端口标准化', () => {
    expect(matchUrl(URL1, b('https://m.game-promo.h5/activity/claim', 'exact'))).toBe(true);
    expect(matchUrl(URL1, b('http://m.game-promo.h5/activity/claim', 'exact'))).toBe(false);
  });

  it('prefix', () => {
    expect(matchUrl(URL1, b('/activity', 'prefix'))).toBe(true);
    expect(matchUrl(URL1, b('https://m.game-promo.h5/act', 'prefix'))).toBe(true);
    expect(matchUrl(URL1, b('/login', 'prefix'))).toBe(false);
  });

  it('contains / regex 作用于完整网址', () => {
    expect(matchUrl(URL1, b('game-promo', 'contains'))).toBe(true);
    expect(matchUrl(URL1, b('user_id', 'contains'))).toBe(false);
    expect(matchUrl(URL1, b('user_id', 'contains', false))).toBe(true);
    expect(matchUrl(URL1, b('^https://[^/]+/activity/\\w+$', 'regex'))).toBe(true);
    expect(matchUrl(URL1, b('(', 'regex'))).toBe(false);
  });

  it('wildcard', () => {
    expect(matchUrl(URL1, b('/activity/*', 'wildcard'))).toBe(true);
    expect(matchUrl(URL1, b('https://*.game-promo.h5/*', 'wildcard'))).toBe(true);
    expect(matchUrl(URL1, b('/login/*', 'wildcard'))).toBe(false);
    expect(matchUrl('https://a.com/x.y', b('/x.y', 'wildcard'))).toBe(true);
    expect(matchUrl('https://a.com/xzy', b('/x.y', 'wildcard'))).toBe(false);
  });

  it('非法目标网址不匹配', () => {
    expect(matchUrl('not a url', b('/x', 'exact'))).toBe(false);
  });
});

describe('validateBinding', () => {
  it('提示非法规则', () => {
    expect(validateBinding(b('login', 'exact'))).toMatch('开头');
    expect(validateBinding(b('(', 'regex'))).toMatch('正则');
    expect(validateBinding(b('/login', 'exact'))).toBeNull();
    expect(validateBinding(b('login', 'contains'))).toBeNull();
  });
});
