import { describe, expect, it } from 'vitest';
import { DATA_KEY_PATTERN, getPath, matchValue, preview } from './data-match';

describe('运行数据比较', () => {
  const round = { id: 1024, status: 'open', players: [{ name: '甲' }], endsAt: 1700000000000 };

  it('按路径取值', () => {
    expect(getPath(round, '')).toBe(round);
    expect(getPath(round, 'status')).toBe('open');
    expect(getPath(round, 'players.0.name')).toBe('甲');
    expect(getPath(round, 'players.5.name')).toBeUndefined();
    expect(getPath('text', 'a')).toBeUndefined();
  });

  it('存在 / 等于 / 包含 / 正则', () => {
    expect(matchValue(round.status, 'exists', '')).toBe(true);
    expect(matchValue(null, 'exists', '')).toBe(false);
    expect(matchValue(undefined, 'equals', '')).toBe(false);
    expect(matchValue(1024, 'equals', '1024')).toBe(true);
    expect(matchValue(true, 'equals', 'true')).toBe(true);
    expect(matchValue({ a: 1 }, 'equals', '{"a":1}')).toBe(true);
    expect(matchValue('round open', 'contains', 'open')).toBe(true);
    expect(matchValue('R-1024', 'regex', '^R-\\d+$')).toBe(true);
    expect(() => matchValue('x', 'regex', '(')).toThrow(/正则无效/);
  });

  it('数值比较：非数字一律不成立', () => {
    expect(matchValue(5, 'gt', '3')).toBe(true);
    expect(matchValue('5', 'gte', '5')).toBe(true);
    expect(matchValue(2, 'lt', '3')).toBe(true);
    expect(matchValue(3, 'lte', '2')).toBe(false);
    expect(matchValue('abc', 'gt', '1')).toBe(false);
    expect(matchValue(5, 'gt', '')).toBe(false);
  });

  it('数据名规则与预览', () => {
    expect(DATA_KEY_PATTERN.test('round')).toBe(true);
    expect(DATA_KEY_PATTERN.test('新开局')).toBe(true);
    expect(DATA_KEY_PATTERN.test('a.b')).toBe(false);
    expect(DATA_KEY_PATTERN.test('a b')).toBe(false);
    expect(preview('x'.repeat(200), 10)).toBe(`${'x'.repeat(10)}…`);
  });
});
