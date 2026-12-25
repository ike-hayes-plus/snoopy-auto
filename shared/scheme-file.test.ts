import { describe, expect, it } from 'vitest';
import { codeInScheme, describeChanges, keepPackSecrets, mergeOverLocal, parseSchemeFile } from './scheme-file';
import { AppConfigSchema, PackSchema } from './types';

describe('codeInScheme', () => {
  it('列出有代码的脚本（含包里的）、条件里的页面表达式、要上传的本机文件', () => {
    const config = AppConfigSchema.parse({
      variables: [{ id: 'v', name: '目录', value: '/home/me' }],
      scripts: [
        { id: 'a', name: '记录', code: 'auto.log(1)' },
        { id: 'b', name: '空的', code: '  ' },
      ],
      flows: [
        {
          id: 'f',
          steps: [
            { id: 's1', type: 'wait', condition: { kind: 'script', expression: 'window.ready' } },
            { id: 's3', type: 'upload', files: '{{目录}}/a.png\n{{目录}}/b.png' },
            { id: 's2', type: 'assert', condition: { kind: 'script', expression: '' } },
          ],
        },
      ],
    });
    const pack = PackSchema.parse({ id: 'tools', name: '工具包', scripts: [{ id: 'c', name: '判定', code: 'return 1', timing: 'library' }] });
    expect(codeInScheme(config, [pack])).toEqual({ scripts: ['记录', '工具包 · 判定'], expressions: 1, uploads: ['/home/me/a.png', '/home/me/b.png'] });
  });

  it('没有代码时为空', () => {
    expect(codeInScheme(AppConfigSchema.parse({}), [])).toEqual({ scripts: [], expressions: 0, uploads: [] });
  });
});

describe('parseSchemeFile', () => {
  it('格式不符时逐项说明', () => {
    expect(() => parseSchemeFile({ format: 'scheme', version: 1 })).toThrow(/方案文件格式不符[\s\S]*name/);
  });
});

describe('覆盖本机方案', () => {
  const local = AppConfigSchema.parse({
    observeMode: true,
    variables: [
      { id: 'n', name: '数量', value: '50' },
      { id: 'p', name: '密码', value: 'pw-local', kind: 'secret' },
      { id: 'old', name: '旧的', value: '1' },
    ],
    accounts: [{ id: 'a', name: '甲', values: { p: 'pw-a' } }],
    browser: { network: { proxies: [{ id: 'x', name: '代理甲', proxy: 'http://h:1', username: 'u', password: 'pw-x' }, { id: 'y', name: '代理乙', proxy: 'http://h:2', username: 'u', password: 'pw-y' }] } },
  });
  const file = AppConfigSchema.parse({
    observeMode: false,
    variables: [
      { id: 'n', name: '数量', value: '10' },
      { id: 'p2', name: '密码', value: '', kind: 'secret' },
    ],
    accounts: [{ id: 'a', name: '甲', values: { p2: '' } }],
    browser: { network: { proxies: [{ id: 'x', name: '代理甲', proxy: 'http://h:1', username: 'u' }, { id: 'y', name: '代理乙', proxy: 'http://other:2', username: 'u' }] } },
  });

  it('观察模式保留本机的；空着的密码沿用本机的，代理换了地址的不沿用；其余以文件为准', () => {
    const r = mergeOverLocal(local, file);
    expect(r.observeMode).toBe(true);
    expect(r.variables.map((v) => [v.name, v.value])).toEqual([['数量', '10'], ['密码', 'pw-local']]);
    expect(r.accounts[0]!.values).toEqual({ p2: 'pw-a' });
    expect(r.browser.network.proxies.map((p) => p.password)).toEqual(['pw-x', '']);
    // 文件里有密码时用文件的
    expect(mergeOverLocal(local, { ...file, variables: [{ ...file.variables[1]!, value: 'pw-file' }] }).variables[0]!.value).toBe('pw-file');
  });

  it('列出会改掉的内容，不显示密码；没有变化为空', () => {
    expect(describeChanges(local, mergeOverLocal(local, local))).toEqual([]);
    const lines = describeChanges(local, mergeOverLocal(local, { ...file, variables: [file.variables[0]!, { ...file.variables[1]!, value: 'pw-file' }] }));
    expect(lines).toEqual(expect.arrayContaining(['变量「数量」：50 → 10', '变量「密码」换成文件里的密码', '去掉变量：旧的']));
    expect(lines.join()).not.toMatch(/pw-/);
  });

  it('包里空着的密码沿用本机的', () => {
    const pack = (value: string) => PackSchema.parse({ id: 'k', name: 'k', variables: [{ id: 's', name: '密钥', kind: 'secret', value }] });
    expect(keepPackSecrets(pack('mine'), pack('')).variables[0]!.value).toBe('mine');
    expect(keepPackSecrets(pack('mine'), pack('new')).variables[0]!.value).toBe('new');
  });
});
