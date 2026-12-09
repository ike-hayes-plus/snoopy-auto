import { describe, expect, it } from 'vitest';
import { interpolate } from './variables';
import type { Variable } from './types';

const vars: Variable[] = [
  { id: '1', name: '测试账号', value: 'test_user_01', kind: 'text' },
  { id: '2', name: 'host', value: 'https://a.com', kind: 'url' },
  { id: '3', name: 'host', value: 'https://dup.com', kind: 'url' },
];

describe('interpolate', () => {
  it('替换变量，允许空格，同名取第一个', () => {
    expect(interpolate('{{ host }}/login?u={{测试账号}}', vars)).toEqual({
      text: 'https://a.com/login?u=test_user_01',
      missing: [],
    });
  });

  it('未定义变量原样保留并报告', () => {
    expect(interpolate('{{密码}}-{{密码}}', vars)).toEqual({ text: '{{密码}}-{{密码}}', missing: ['密码'] });
  });
});
