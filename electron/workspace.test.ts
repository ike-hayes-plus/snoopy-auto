import { mkdtemp, readdir, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { AppConfigSchema } from '../shared/types';
import { Workspace } from './workspace';

const tempDir = () => mkdtemp(join(tmpdir(), 'snoopy-ws-'));

describe('多方案存储', () => {
  it('首次启动：旧 config.json 迁移为默认方案，原文件保留', async () => {
    const dir = await tempDir();
    await writeFile(join(dir, 'config.json'), JSON.stringify({ variables: [{ id: 'v', name: 'host', value: 'http://a' }] }));
    const { workspace: ws, issue } = await Workspace.open(dir);
    expect(issue).toBeUndefined();
    expect(ws.state().schemes).toEqual([{ id: ws.activeId, name: '默认方案' }]);
    expect((await ws.load(ws.activeId)).config.variables[0]?.value).toBe('http://a');
    expect((await readdir(dir)).sort()).toEqual(['app.json', 'config.migrated.json', 'schemes']);
    // 再次打开直接读索引
    const again = await Workspace.open(dir);
    expect(again.workspace.state()).toEqual(ws.state());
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
    const out = join(dir, '导出.snoopy.json');
    await ws.exportTo(ws.activeId, out, false);
    const text = await readFile(out, 'utf8');
    expect(text).not.toContain('"value": "secret"');
    expect(text).not.toContain('pass_a'); // 账号里的密码类变量值同样清空
    expect(text).toContain('user_a');
    const imported = await ws.importFrom(out);
    expect(imported.name).toBe('默认方案 (2)');
    const cfg = (await ws.load(imported.id)).config;
    expect(cfg.variables.map((v) => v.value)).toEqual(['user', '']);

    const raw = join(dir, '裸配置.json');
    await writeFile(raw, JSON.stringify(AppConfigSchema.parse({})));
    expect((await ws.importFrom(raw)).name).toBe('裸配置');
    await writeFile(raw, '{"browser":{"viewport":{"width":-1}}}');
    await expect(ws.importFrom(raw)).rejects.toThrow(/格式不符/);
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
