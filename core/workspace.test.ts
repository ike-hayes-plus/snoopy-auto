import { mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { AppConfigSchema, PackSchema } from '../shared/types';
import { readSchemeFile, Workspace } from './workspace';

const tempDir = () => mkdtemp(join(tmpdir(), 'test-ws-'));

describe('多方案存储', () => {
  it('首次启动：建一个空白的默认方案', async () => {
    const dir = await tempDir();
    const { workspace: ws, issue } = await Workspace.open(dir);
    expect(issue).toBeUndefined();
    expect(ws.state().schemes).toEqual([{ id: ws.activeId, name: '默认方案' }]);
    expect((await ws.load(ws.activeId)).config.variables).toEqual([]);
    expect((await readdir(dir)).sort()).toEqual(['app.json', 'schemes', 'secret.key']);
    // 再次打开直接读索引
    const again = await Workspace.open(dir);
    expect(again.workspace.state()).toEqual(ws.state());
  });

  it('手机通知的设置：没存过是默认值；token 加密写盘，重开读得出', async () => {
    const dir = await tempDir();
    const { workspace: ws } = await Workspace.open(dir);
    expect(ws.notify).toMatchObject({ on: true, token: '', everyMinutes: 60 });
    await Promise.all([ws.setNotify({ ...ws.notify, token: '1:old' }), ws.setNotify({ ...ws.notify, on: false, token: '1:abc' })]);
    expect(await readFile(join(dir, 'app.json'), 'utf8')).not.toContain('1:abc');
    expect((await Workspace.open(dir)).workspace.notify).toMatchObject({ on: false, token: '1:abc' });
  });

  it('新建、重名自动编号、重命名、切换、删除（文件保留）', async () => {
    const dir = await tempDir();
    const { workspace: ws } = await Workspace.open(dir);
    const first = ws.activeId;
    const a = await ws.create('项目 A');
    const a2 = await ws.create('项目 A');
    expect(a2.name).toBe('项目 A (2)');
    await ws.rename(a2.id, '  项目 B  ');
    expect(ws.meta(a2.id).name).toBe('项目 B');
    await ws.setActive(a.id);
    await expect(ws.remove(a.id)).rejects.toThrow(/不能删除当前方案/);
    await ws.remove(first);
    expect(ws.state().schemes.map((s) => s.name)).toEqual(['项目 A', '项目 B']);
    expect((await readdir(join(dir, 'schemes'))).some((f) => f.startsWith(`${first}.deleted-`))).toBe(true);
    const reopened = await Workspace.open(dir);
    expect(reopened.workspace.activeId).toBe(a.id);
  });

  it('拒绝不合法或不存在的方案 id（防路径穿越）', async () => {
    const { workspace: ws } = await Workspace.open(await tempDir());
    expect(() => ws.file('../etc')).toThrow();
    await expect(ws.load('abcdef123456')).rejects.toThrow(/方案不存在/);
    await expect(ws.save('../x', {})).rejects.toThrow();
    await expect(ws.create('   ')).rejects.toThrow(/不能为空/);
  });

  it('导出可清空密码，导入为新方案', async () => {
    const dir = await tempDir();
    const { workspace: ws } = await Workspace.open(dir);
    await ws.save(ws.activeId, {
      variables: [
        { id: 'u', name: '账号', value: 'user' },
        { id: 'p', name: '密码', value: 'secret', kind: 'secret' },
      ],
      accounts: [{ id: 'a1', name: '甲', values: { u: 'user_a', p: 'pass_a' } }],
    });
    const out = join(dir, '导出.scheme.json');
    const pack = PackSchema.parse({ id: 'mine', name: '我的包', variables: [{ id: 'k', name: '密钥', kind: 'secret', value: 'pack-secret' }] });
    await ws.exportTo(ws.activeId, out, false, [pack]);
    const text = await readFile(out, 'utf8');
    expect(text).not.toContain('pack-secret'); // 包里的密码类变量默认值同样清空
    expect(text).not.toContain('"value": "secret"');
    expect(text).not.toContain('pass_a'); // 账号里的密码类变量值同样清空
    expect(text).toContain('user_a');
    const file = await readSchemeFile(out);
    expect(file.packs.map((p) => [p.id, p.name, p.variables[0]!.value])).toEqual([['mine', '我的包', '']]);
    const imported = await ws.importFrom(file);
    expect(imported.name).toBe('默认方案 (2)');
    const cfg = (await ws.load(imported.id)).config;
    // 账号、密码只在账号里
    expect(cfg.variables.map((v) => v.value)).toEqual(['', '']);
    expect(cfg.accounts.map((a) => a.values.u)).toEqual(['user_a', 'user']);

    // 覆盖：id 不变，原文件另存一份；没有名称的文件按文件名
    expect(ws.findByName('默认方案')?.id).toBe(ws.activeId);
    await ws.overwrite(ws.activeId, file.config);
    expect(ws.state().schemes).toHaveLength(2);
    expect((await ws.load(ws.activeId)).config.accounts.map((a) => a.values.u)).toEqual(['user_a', 'user']);
    expect((await readdir(join(dir, 'schemes'))).filter((f) => f.startsWith(`${ws.activeId}.replaced-`))).toHaveLength(1);
    const unnamed = join(dir, '无名.scheme.json');
    await writeFile(unnamed, JSON.stringify({ ...JSON.parse(text), name: '' }));
    expect((await readSchemeFile(unnamed)).name).toBe('无名');

    // 只接受导出的方案文件
    const raw = join(dir, '裸配置.json');
    await writeFile(raw, JSON.stringify(AppConfigSchema.parse({})));
    await expect(readSchemeFile(raw)).rejects.toThrow(/格式不符/);
  });

  it('密码加密存盘：文件里没有明文，读出、导出（带密码）是明文；换了密钥读不出', async () => {
    const dir = await tempDir();
    const { workspace: ws } = await Workspace.open(dir);
    const saved = await ws.save(ws.activeId, {
      variables: [
        { id: 'u', name: '账号', value: 'user' },
        { id: 'p', name: '密码', value: 'pw-var', kind: 'secret' },
      ],
      accounts: [{ id: 'a1', name: '甲', values: { u: 'user_a', p: 'pw-account' } }],
      browser: { network: { proxies: [{ id: 'x1', name: '代理', proxy: 'http://127.0.0.1:1', username: 'proxy-user', password: 'pw-proxy' }] } },
    });
    expect(saved.variables[1]!.value).toBe('pw-var');
    const file = await readFile(ws.file(ws.activeId), 'utf8');
    for (const pw of ['pw-var', 'pw-account', 'pw-proxy']) expect(file).not.toContain(pw);
    expect(file).toContain('user_a');
    expect(file).toContain('proxy-user');
    // Windows 没有 Unix 权限位（stat 报 0o666），只在其他系统检查
    if (process.platform !== 'win32') expect((await stat(join(dir, 'secret.key'))).mode & 0o077).toBe(0);

    const reopened = (await Workspace.open(dir)).workspace;
    const cfg = (await reopened.load(ws.activeId)).config;
    expect(cfg.accounts[0]!.values.p).toBe('pw-account');
    expect(cfg.browser.network.proxies[0]!.password).toBe('pw-proxy');

    const out = join(dir, '带密码.scheme.json');
    await reopened.exportTo(ws.activeId, out, true);
    const text = await readFile(out, 'utf8');
    for (const pw of ['pw-account', 'pw-proxy']) expect(text).toContain(pw);

    await rm(join(dir, 'secret.key'));
    const rekeyed = (await Workspace.open(dir)).workspace;
    await expect(rekeyed.load(ws.activeId)).rejects.toThrow(/无法解密/);
  });

  it('方案列表文件损坏：备份后按目录重建', async () => {
    const dir = await tempDir();
    const { workspace: ws } = await Workspace.open(dir);
    await ws.create('项目 A');
    await writeFile(join(dir, 'app.json'), '{ broken');
    const r = await Workspace.open(dir);
    expect(r.issue).toMatch(/已按 schemes 目录重建/);
    expect(r.workspace.state().schemes).toHaveLength(2);
  });
});
