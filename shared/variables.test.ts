import { describe, expect, it } from 'vitest';
import { interpolate, resolveAccount, variableNameIssue, variablesFor } from './variables';
import { AccountSchema, type Variable } from './types';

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

describe('账号', () => {
  const a = AccountSchema.parse({ id: 'a', name: '甲', values: { '1': 'user_a', '2': '' } });
  const b = AccountSchema.parse({ id: 'b', name: '乙', enabled: false });
  const c = AccountSchema.parse({ id: 'c', name: '丙' });

  it('按变量 id 覆盖，空值沿用默认；无账号时原样', () => {
    expect(interpolate('{{测试账号}}@{{host}}', variablesFor(vars, a)).text).toBe('user_a@https://a.com');
    expect(variablesFor(vars, null)).toEqual(vars);
  });

  it('解析当前账号：指定的，否则第一个参与自动换号的，再否则第一个', () => {
    expect(resolveAccount([a, b, c], 'c')?.id).toBe('c');
    expect(resolveAccount([a, b, c], 'b')?.id).toBe('b');
    expect(resolveAccount([b], undefined)?.id).toBe('b');
    expect(resolveAccount([b, c], undefined)?.id).toBe('c');
    expect(resolveAccount([], 'a')).toBeNull();
  });
});
