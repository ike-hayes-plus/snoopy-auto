import { describe, expect, it } from 'vitest';
import { accountLabel, adoptLogins, loginProblem, toPerAccount, toShared, withNewAccount } from './accounts';
import { composeConfig } from './packs';
import { AppConfigSchema, PackSchema, type AppConfig } from './types';
import { resolveAccount, variablesFor } from './variables';

const cfg = (input: unknown): AppConfig => AppConfigSchema.parse(input);
const vars = [
  { id: 'u', name: '账号', value: 'user1' },
  { id: 'p', name: '密码', value: 'pw1', kind: 'secret' },
  { id: 's', name: '策略', value: '甲' },
];
const valueOf = (c: AppConfig, accountId: string, id: string) => variablesFor(c.variables, resolveAccount(c.accounts, accountId)).find((v) => v.id === id)!.value;

describe('旧方案读入', () => {
  it('没有账号：账号、密码转成第一个账号，沿用原来的登录状态；其他变量不动；再转一次不变', () => {
    const c = adoptLogins(cfg({ variables: vars }));
    expect(c.accounts).toEqual([{ id: 'main', name: '', enabled: true, values: { u: 'user1', p: 'pw1' }, schemeLogin: true }]);
    expect(c.variables.map((v) => [v.name, v.value, v.perAccount])).toEqual([['账号', '', true], ['密码', '', true], ['策略', '甲', undefined]]);
    expect(accountLabel(c.accounts[0], c.variables)).toBe('user1');
    expect(adoptLogins(c)).toBe(c);
  });

  it('已有账号：留空的补上原来的默认值，取值都不变；登录状态仍是各自的', () => {
    const old = cfg({ variables: vars, accounts: [{ id: 'a', name: '甲', values: { u: 'ua' } }, { id: 'b', values: { u: 'ub', p: 'pb', s: '乙' } }] });
    const c = adoptLogins(old);
    for (const a of ['a', 'b']) for (const v of ['u', 'p', 's']) expect(valueOf(c, a, v)).toBe(valueOf(old, a, v));
    // 变量里填的那个号不在已有账号里：留成最后一个账号，不丢；当前用的账号不变
    expect(c.accounts.slice(2)).toEqual([{ id: 'main', name: '', enabled: false, values: { u: 'user1', p: 'pw1' }, schemeLogin: true }]);
    expect(resolveAccount(c.accounts, c.activeAccountId)?.id).toBe('a');
    expect(adoptLogins(c)).toBe(c);
  });

  it('已有账号里就有变量里填的那个号：不重复加', () => {
    const c = adoptLogins(cfg({ variables: vars, accounts: [{ id: 'a', values: { u: 'user1' } }] }));
    expect(c.accounts).toHaveLength(1);
  });

  it('选中的账号以前停用了：换成当时实际在用的', () => {
    const c = adoptLogins(cfg({ variables: vars, accounts: [{ id: 'a', enabled: false }, { id: 'b' }], activeAccountId: 'a' }));
    expect(c.activeAccountId).toBe('b');
  });

  it('没填过值：不凭空建账号；改回共用的不再转', () => {
    expect(adoptLogins(cfg({ variables: [{ id: 'u', name: '账号' }] })).accounts).toEqual([]);
    const shared = cfg({ variables: [{ id: 'u', name: '账号', value: 'x', perAccount: false }] });
    expect(adoptLogins(shared)).toBe(shared);
    expect(adoptLogins(cfg({ variables: [{ id: 'x', name: '代理密码', value: 'x', kind: 'secret' }] })).accounts).toEqual([]);
  });
});

it('加账号：空方案备好账号、密码；已填在变量里的先转成第一个账号', () => {
  let n = 0;
  const id = () => `n${++n}`;
  const a = withNewAccount(cfg({}), id).config;
  expect(a.variables.map((v) => [v.name, v.kind, v.perAccount])).toEqual([['账号', 'text', true], ['密码', 'secret', true]]);
  expect(a.accounts).toHaveLength(1);
  expect(a.accounts[0]!.schemeLogin).toBeUndefined();
  const b = withNewAccount(cfg({ variables: vars.map((v) => ({ ...v, perAccount: false })) }), id);
  expect(b.config.accounts.map((x) => x.values)).toEqual([{ u: 'user1', p: 'pw1' }, {}]);
  expect(b.config.accounts[1]!.id).toBe(b.id);
  expect(withNewAccount(b.config, id).config.variables).toEqual(b.config.variables);
});

it('各账号各填 / 所有账号共用 互相改', () => {
  const c = toPerAccount(cfg({ variables: vars, accounts: [{ id: 'a' }, { id: 'b', values: { s: '乙' } }] }), ['s']);
  expect(c.accounts.map((a) => a.values.s)).toEqual(['甲', '乙']);
  const back = toShared(c, 's', c.accounts[1]!);
  expect(back.variables[2]).toMatchObject({ value: '乙', perAccount: false });
  expect(back.accounts.map((a) => a.values)).toEqual([{}, {}]);
});

it('运行前检查：只看这次会用到的变量，说清是哪个账号没填什么', () => {
  const c = adoptLogins(cfg({
    variables: vars,
    accounts: [{ id: 'a', name: '甲' }],
    flows: [
      { id: 'login', steps: [{ id: '1', type: 'navigate', url: 'https://x/{{ 账号 }}/{{密码}}' }] },
      { id: 'off', steps: [{ id: '2', type: 'navigate', url: '{{密码}}', enabled: false }] },
    ],
  }));
  const blank = { ...c, accounts: [{ ...c.accounts[0]!, values: { u: 'x' } }] };
  const eff = { ...blank, variables: variablesFor(blank.variables, blank.accounts[0]) };
  expect(loginProblem(eff, blank.accounts[0]!, ['login'])).toMatch(/账号「甲」还没有填密码/);
  expect(loginProblem(eff, blank.accounts[0]!, ['off'])).toBeUndefined();
  expect(loginProblem({ ...c, accounts: [] }, null, ['login'])).toMatch(/还没有账号/);
  expect(loginProblem(c, null, ['login'])).toMatch(/没有正在用的账号/);
});

it('包声明了同名变量：账号里填的值也给包', () => {
  const pack = PackSchema.parse({ id: 'pk', variables: [{ id: 'v', name: '账号' }] });
  const c = composeConfig(adoptLogins(cfg({ variables: vars, packs: [{ id: 'pk' }] })), [{ pack, revision: 1 }]).config;
  expect(variablesFor(c.variables, c.accounts[0]).find((v) => v.name === '账号')).toMatchObject({ id: 'pk:v', value: 'user1' });
});
