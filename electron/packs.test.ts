import { mkdir, mkdtemp, readdir, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { PackSchema } from '../shared/types';
import { PackStore } from './packs';

const tempDir = () => mkdtemp(join(tmpdir(), 'snoopy-packs-'));
const stores: PackStore[] = [];
async function open(dir: string, onChange?: () => void, onIssue?: (m: string) => void) {
  const r = await PackStore.open(dir, onChange, onIssue);
  stores.push(r.store);
  return r;
}
afterEach(() => {
  for (const s of stores.splice(0)) s.close();
});

const script = (id: string, name: string, code: string) => ({ id, name, code, timing: 'library' });

describe('包的存储', () => {
  it('新建、保存（revision 递增）、复制、删除（文件夹改名保留）、重新打开', async () => {
    const dir = await tempDir();
    let changes = 0;
    const { store } = await open(dir, () => changes++);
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

    const again = await open(dir);
    expect(again.store.get('db')?.pack).toMatchObject({ name: '示例供应方', datasets: ['协议'] });
    expect(again.store.get('db-copy')).toBeUndefined();
  });

  it('脚本代码存成 scripts/ 下的文件，文件名取脚本名并在改名后沿用；不再引用的文件删掉', async () => {
    const dir = await tempDir();
    const { store } = await open(dir);
    await store.create('tools', '工具');
    await store.save({ id: 'tools', scripts: [script('a', '判定 结果', 'return 1'), script('b', '判定 结果', 'return 2')] });
    const folder = join(dir, 'packs', 'tools');
    expect((await readdir(join(folder, 'scripts'))).sort()).toEqual(['判定-结果-2.js', '判定-结果.js']);
    const onDisk = JSON.parse(await readFile(join(folder, 'pack.json'), 'utf8'));
    expect(onDisk.scripts[0]).toMatchObject({ id: 'a', file: 'scripts/判定-结果.js' });
    expect(onDisk.scripts[0].code).toBeUndefined();

    // 改名后文件名不变（git 里只看到内容改动）；删掉的脚本文件随之删除
    await store.save({ id: 'tools', scripts: [script('a', '新名字', 'return 3')] });
    expect(await readdir(join(folder, 'scripts'))).toEqual(['判定-结果.js']);
    expect(await readFile(join(folder, 'scripts', '判定-结果.js'), 'utf8')).toBe('return 3');

    const again = await open(dir);
    expect(again.store.get('tools')?.pack.scripts).toMatchObject([{ id: 'a', name: '新名字', code: 'return 3' }]);

    // 只差大小写的脚本名不共用文件（macOS / Windows 文件名不分大小写）
    await store.save({ id: 'tools', scripts: [script('a', '新名字', 'return 3'), script('x', 'Foo', 'return "F"'), script('y', 'foo', 'return "f"')] });
    const fresh = await open(dir);
    expect(fresh.store.get('tools')?.pack.scripts.map((s) => s.code)).toEqual(['return 3', 'return "F"', 'return "f"']);
  });

  it('手写的包：pack.json 里直接写 code 也行；脚本文件不能指到包文件夹外面', async () => {
    const dir = await tempDir();
    await mkdir(join(dir, 'packs', 'inline'), { recursive: true });
    await writeFile(join(dir, 'packs', 'inline', 'pack.json'), JSON.stringify({ id: 'inline', scripts: [script('a', 'x', 'return 1')] }));
    await mkdir(join(dir, 'packs', 'evil'), { recursive: true });
    await writeFile(join(dir, 'packs', 'evil', 'pack.json'), JSON.stringify({ id: 'evil', scripts: [{ id: 'a', file: '../../secret.key' }] }));
    const { store, issues } = await open(dir);
    expect(store.get('inline')?.pack.scripts[0]?.code).toBe('return 1');
    expect(store.get('evil')).toBeUndefined();
    expect(issues).toEqual([expect.stringContaining('不在包文件夹里')]);
  });

  it('读不了的包只提示、不改名，不影响其他包', async () => {
    const dir = await tempDir();
    for (const id of ['broken', 'other', 'ok']) await mkdir(join(dir, 'packs', id), { recursive: true });
    await writeFile(join(dir, 'packs', 'broken', 'pack.json'), '{');
    await writeFile(join(dir, 'packs', 'other', 'pack.json'), JSON.stringify({ id: 'mismatch' }));
    await writeFile(join(dir, 'packs', 'ok', 'pack.json'), JSON.stringify({ id: 'ok' }));
    const { store, issues } = await open(dir);
    expect(store.list().map((p) => p.pack.id)).toEqual(['ok']);
    expect(issues).toEqual([expect.stringContaining('「broken」读不了（pack.json 不是合法 JSON'), expect.stringContaining('文件夹名与包 id「mismatch」不一致')]);
    expect((await readdir(join(dir, 'packs'))).sort()).toEqual(['broken', 'ok', 'other']);
  });

  it('文件夹里的文件改了自动重新读入；改坏时继续用上次的版本，改好后恢复', async () => {
    const dir = await tempDir();
    let changes = 0;
    const issues: string[] = [];
    const { store } = await open(dir, () => changes++, (m) => issues.push(m));
    await store.create('tools', '工具');
    await store.save({ id: 'tools', scripts: [script('a', '判定', 'return 1')] });
    const before = changes;
    const folder = join(dir, 'packs', 'tools');

    await writeFile(join(folder, 'scripts', '判定.js'), 'return 42');
    await expect.poll(() => store.get('tools')?.pack.scripts[0]?.code, { timeout: 5000 }).toBe('return 42');
    expect(store.get('tools')?.revision).toBe(3);
    expect(changes).toBe(before + 1);

    const good = await readFile(join(folder, 'pack.json'), 'utf8');
    await writeFile(join(folder, 'pack.json'), '{ 写了一半');
    await expect.poll(() => issues.length, { timeout: 5000 }).toBe(1);
    expect(store.get('tools')?.pack.scripts[0]?.code).toBe('return 42');

    await writeFile(join(folder, 'pack.json'), JSON.stringify({ ...JSON.parse(good), name: '工具2' }));
    await expect.poll(() => store.get('tools')?.pack.name, { timeout: 5000 }).toBe('工具2');

    // 放进来一个新的包文件夹（如 git clone）
    await mkdir(join(dir, 'packs', 'cloned'));
    await writeFile(join(dir, 'packs', 'cloned', 'pack.json'), JSON.stringify({ id: 'cloned', name: '克隆的' }));
    await expect.poll(() => store.get('cloned')?.pack.name, { timeout: 5000 }).toBe('克隆的');
  }, 30_000);

  it('导入方案带来的包：没有就装上，相同不动，不同时按选择覆盖（旧文件夹保留）或保留本机的', async () => {
    const dir = await tempDir();
    const { store } = await open(dir);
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
