import { describe, expect, it } from 'vitest';
import { interpolate, variableNameIssue } from './variables';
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

describe('变量名检查', () => {
  it('空、含花括号、重名给出提示，正常名称无提示', () => {
    const list: Variable[] = [...vars, { id: '4', name: '  ', value: '', kind: 'text' }, { id: '5', name: 'a}b', value: '', kind: 'text' }];
    expect(variableNameIssue(list, 0)).toBeUndefined();
    expect(variableNameIssue(list, 1)).toBeUndefined();
    expect(variableNameIssue(list, 2)).toMatch(/重名/);
    expect(variableNameIssue(list, 3)).toMatch(/为空/);
    expect(variableNameIssue(list, 4)).toMatch(/不能包含/);
  });
});
