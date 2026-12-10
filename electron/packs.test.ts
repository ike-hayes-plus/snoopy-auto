import { mkdir, mkdtemp, readdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { loadBuiltins, PackStore } from './packs';

const tempDir = () => mkdtemp(join(tmpdir(), 'snoopy-packs-'));
const builtins = () => loadBuiltins({ 'x/pack.ts': { id: 'bac', name: '百家乐' }, 'y/pack.ts': { id: 'Bad Id' } });

describe('包的存储', () => {
  it('内置包只读；不合法的内置包列为问题', async () => {
    const { store, issues } = await PackStore.open(await tempDir(), undefined, builtins());
    expect(issues).toEqual([expect.stringContaining('内置包 y/pack.ts 格式不符')]);
    expect(store.list()).toEqual([expect.objectContaining({ builtin: true, revision: 0, pack: expect.objectContaining({ id: 'bac' }) })]);
    await expect(store.save({ id: 'bac' })).rejects.toThrow('只读');
    await expect(store.remove('bac')).rejects.toThrow('不能删除');
    await expect(store.create('bac', '同名')).rejects.toThrow('已有');
  });

  it('新建、保存（revision 递增）、复制为本地包、删除（文件改名保留）、重新打开', async () => {
    const dir = await tempDir();
    let changes = 0;
    const { store } = await PackStore.open(dir, () => changes++, builtins());
    await store.create('db', ' DB 多宝 ');
    const saved = await store.save({ id: 'db', name: 'DB 多宝', datasets: ['DB协议'] });
    expect(saved.revision).toBe(2);
    const copy = await store.copy('bac', 'bac-local');
    expect(copy.pack.name).toBe('百家乐（本地）');
    expect(store.list().map((p) => [p.pack.id, p.builtin])).toEqual([
      ['bac', true],
      ['bac-local', false],
      ['db', false],
    ]);
    expect(store.version).toBe(3);
    expect(changes).toBe(3);
    await expect(store.create('Bad', 'x')).rejects.toThrow('只能含小写字母');
    await store.remove('bac-local');
    expect((await readdir(join(dir, 'packs'))).some((f) => f.startsWith('bac-local.deleted-'))).toBe(true);

    const again = await PackStore.open(dir, undefined, builtins());
    expect(again.store.get('db')?.pack).toMatchObject({ name: 'DB 多宝', datasets: ['DB协议'] });
    expect(again.store.get('bac-local')).toBeUndefined();
  });

  it('损坏的本地包备份后提示，不影响其他包', async () => {
    const dir = await tempDir();
    await mkdir(join(dir, 'packs'));
    await writeFile(join(dir, 'packs', 'broken.json'), '{');
    await writeFile(join(dir, 'packs', 'other.json'), JSON.stringify({ id: 'mismatch' }));
    await writeFile(join(dir, 'packs', 'ok.json'), JSON.stringify({ id: 'ok' }));
    const { store, issues } = await PackStore.open(dir, undefined, { packs: [], issues: [] });
    expect(store.list().map((p) => p.pack.id)).toEqual(['ok']);
    expect(issues).toEqual([expect.stringContaining('broken.json 无法读取'), expect.stringContaining('other.json 无法读取（文件名与包 id')]);
    expect((await readdir(join(dir, 'packs'))).filter((f) => f.includes('.invalid-'))).toHaveLength(2);
  });
});
