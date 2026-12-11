import { mkdir, mkdtemp, readdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { PackSchema } from '../shared/types';
import { PackStore } from './packs';

const tempDir = () => mkdtemp(join(tmpdir(), 'snoopy-packs-'));

describe('包的存储', () => {
  it('新建、保存（revision 递增）、复制、删除（文件改名保留）、重新打开', async () => {
    const dir = await tempDir();
    let changes = 0;
    const { store } = await PackStore.open(dir, () => changes++);
    await store.create('db', ' 示例供应方 ');
    const saved = await store.save({ id: 'db', name: '示例供应方', datasets: ['协议'] });
    expect(saved.revision).toBe(2);
    await expect(store.save({ id: 'nope' })).rejects.toThrow('不存在');
    const copy = await store.copy('db', 'db-copy');
    expect(copy.pack.name).toBe('示例供应方（副本）');
    expect(store.list().map((p) => [p.pack.id, p.revision])).toEqual([
      ['db', 2],
      ['db-copy', 1],
    ]);
    expect(store.version).toBe(3);
    expect(changes).toBe(3);
    await expect(store.create('Bad', 'x')).rejects.toThrow('只能含小写字母');
    await expect(store.create('db', 'x')).rejects.toThrow('已有');
    await store.remove('db-copy');
    expect((await readdir(join(dir, 'packs'))).some((f) => f.startsWith('db-copy.deleted-'))).toBe(true);

    const again = await PackStore.open(dir);
    expect(again.store.get('db')?.pack).toMatchObject({ name: '示例供应方', datasets: ['协议'] });
    expect(again.store.get('db-copy')).toBeUndefined();
  });

  it('损坏的本地包备份后提示，不影响其他包', async () => {
    const dir = await tempDir();
    await mkdir(join(dir, 'packs'));
    await writeFile(join(dir, 'packs', 'broken.json'), '{');
    await writeFile(join(dir, 'packs', 'other.json'), JSON.stringify({ id: 'mismatch' }));
    await writeFile(join(dir, 'packs', 'ok.json'), JSON.stringify({ id: 'ok' }));
    const { store, issues } = await PackStore.open(dir);
    expect(store.list().map((p) => p.pack.id)).toEqual(['ok']);
    expect(issues).toEqual([expect.stringContaining('broken.json 无法读取'), expect.stringContaining('other.json 无法读取（文件名与包 id')]);
    expect((await readdir(join(dir, 'packs'))).filter((f) => f.includes('.invalid-'))).toHaveLength(2);
  });

  it('导入方案带来的包：没有就装上，相同不动，不同时按选择覆盖（旧文件保留）或保留本机的', async () => {
    const dir = await tempDir();
    const { store } = await PackStore.open(dir);
    await store.create('mine', '本机');
    const incoming = [PackSchema.parse({ id: 'mine', name: '导入的' }), PackSchema.parse({ id: 'fresh', name: '新包' })];
    expect(store.conflicts(incoming).map((p) => p.pack.id)).toEqual(['mine']);

    for (const p of incoming) await store.install(p, false);
    expect(store.get('fresh')?.pack.name).toBe('新包');
    expect(store.get('mine')?.pack.name).toBe('本机');
    expect(store.conflicts([incoming[1]!])).toEqual([]);

    for (const p of incoming) await store.install(p, true);
    expect(store.get('mine')).toMatchObject({ revision: 2, pack: { name: '导入的' } });
    expect((await readdir(join(dir, 'packs'))).filter((f) => f.startsWith('mine.replaced-'))).toHaveLength(1);
  });
});
