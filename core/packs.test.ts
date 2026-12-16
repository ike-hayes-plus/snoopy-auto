import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { strToU8, unzipSync, zipSync } from 'fflate';
import { afterEach, describe, expect, it } from 'vitest';
import { PackSchema } from '../shared/types';
import { parseGitSpec, PackStore } from './packs';

const tempDir = () => mkdtemp(join(tmpdir(), 'test-packs-'));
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

describe('从 git 安装包', () => {
  const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd, stdio: 'pipe' }).toString();
  /** 本地的包仓库：pack.json + 脚本文件 */
  async function repo(version: string, code = 'return 1;') {
    const dir = await tempDir();
    git(dir, 'init', '-q', '-b', 'main');
    await publish(dir, version, code);
    return dir;
  }
  async function publish(dir: string, version: string, code: string) {
    await mkdir(join(dir, 'scripts'), { recursive: true });
    await writeFile(join(dir, 'scripts', 'k.js'), code);
    await writeFile(join(dir, 'pack.json'), JSON.stringify({ id: 'shop', name: '商城', version, scripts: [{ id: 'k', name: 'k', timing: 'library', file: 'scripts/k.js' }] }));
    git(dir, 'add', '-A');
    git(dir, 'commit', '-q', '-m', version);
  }

  it('确认后装上（文件夹是 git 仓库，显示来源）；取消不留痕迹；已有同 id 报错', async () => {
    const src = await repo('1.0.0');
    const dir = await tempDir();
    const { store } = await open(dir);
    const asked: string[] = [];

    expect(await store.installFromGit(src, async ([p]) => (asked.push(p!.id), false))).toBeNull();
    expect(store.list()).toEqual([]);
    expect(await readdir(join(dir, 'packs'))).toEqual([]);

    const [info] = (await store.installFromGit(src, async ([p]) => (asked.push(p!.id), true)))!;
    expect(asked).toEqual(['shop', 'shop']);
    expect(info).toMatchObject({ pack: { id: 'shop', version: '1.0.0', scripts: [{ code: 'return 1;' }] } });
    // git 记下的地址写法随平台不同（Windows 上斜杠方向、短路径名），按仓库文件夹名比
    expect(basename(info!.source!)).toBe(basename(src));
    expect(await readdir(join(dir, 'packs'))).toEqual(['shop']);
    await expect(store.installFromGit(src, async () => true)).rejects.toThrow('本机已有包「shop」，要换新版本请点“更新”');

    // 重新打开仍知道来源
    store.close();
    expect(basename((await open(dir)).store.get('shop')!.source!)).toBe(basename(src));
  });

  it('更新：拉取新提交后重新读入；固定在标签上的不能更新', async () => {
    const src = await repo('1.0.0');
    git(src, 'tag', 'v1.0.0');
    const dir = await tempDir();
    const { store } = await open(dir);
    await store.installFromGit(src, async () => true);
    await publish(src, '1.1.0', 'return 2;');
    expect(await store.updateFromGit('shop')).toMatchObject({ commits: ['1.1.0'], info: { revision: 2, pack: { version: '1.1.0', scripts: [{ code: 'return 2;' }] } } });
    expect(await store.updateFromGit('shop')).toMatchObject({ info: { revision: 2 }, commits: [] });

    const pinned = await tempDir();
    const other = (await open(pinned)).store;
    expect((await other.installFromGit(`${src}#v1.0.0`, async () => true))?.[0]?.pack.version).toBe('1.0.0');
    await expect(other.updateFromGit('shop')).rejects.toThrow('固定的标签或提交');
  });

  it('检查更新：列出仓库里的新提交，不动本机的包；更新后标记去掉；固定在标签上的不查，连不上的报原因', async () => {
    const src = await repo('1.0.0');
    git(src, 'tag', 'v1.0.0');
    const { store } = await open(await tempDir());
    await store.installFromGit(src, async () => true);
    expect(await store.checkUpdates()).toEqual({ found: [], errors: [] });
    expect(store.get('shop')).not.toHaveProperty('updates');

    // 版本号没变也算有更新
    await publish(src, '1.0.0', 'return 2;');
    git(src, 'commit', '-q', '--allow-empty', '-m', '第二项');
    expect(await store.checkUpdates()).toEqual({ found: [{ ids: ['shop'], commits: ['第二项', '1.0.0'], fresh: true }], errors: [] });
    expect((await store.checkUpdates()).found[0]!.fresh).toBe(false);
    expect(store.get('shop')).toMatchObject({ updates: ['第二项', '1.0.0'], pack: { scripts: [{ code: 'return 1;' }] } });

    expect((await store.updateFromGit('shop')).commits).toEqual(['第二项', '1.0.0']);
    expect(store.get('shop')).not.toHaveProperty('updates');
    expect(store.get('shop')!.pack.scripts[0]!.code).toBe('return 2;');

    const other = (await open(await tempDir())).store;
    await other.installFromGit(`${src}#v1.0.0`, async () => true);
    expect(await other.checkUpdates()).toEqual({ found: [], errors: [] });

    await rm(src, { recursive: true, force: true });
    const r = await store.checkUpdates();
    expect(r.found).toEqual([]);
    expect(r.errors[0]).toMatch(/^shop：git fetch 失败/);
  });

  it('一个仓库多个包：一级子文件夹里的包一起装在 packs/<仓库名>/ 下，一起更新；删除、保存在集合里进行', async () => {
    const src = join(await tempDir(), 'my-packs');
    await mkdir(src);
    git(src, 'init', '-q', '-b', 'main');
    const put = async (id: string, version: string, requires = {}) => {
      await mkdir(join(src, id), { recursive: true });
      await writeFile(join(src, id, 'pack.json'), JSON.stringify({ id, name: id.toUpperCase(), version, requires, scripts: [{ id: 'k', name: 'k', timing: 'library', code: `return '${id}';` }] }));
    };
    await put('base', '1.0.0');
    await put('game', '1.0.0', { base: '^1.0.0' });
    await mkdir(join(src, 'archive'));
    await writeFile(join(src, 'archive', 'notes.md'), '旧材料');
    git(src, 'add', '-A');
    git(src, 'commit', '-q', '-m', '1');

    const dir = await tempDir();
    const { store } = await open(dir);
    const asked: string[][] = [];
    const list = await store.installFromGit(src, async (packs) => (asked.push(packs.map((p) => p.id)), true));
    expect(asked).toEqual([['base', 'game']]);
    expect(list?.map((i) => [i.pack.id, basename(i.source!)])).toEqual([['base', 'my-packs'], ['game', 'my-packs']]);
    expect(await readdir(join(dir, 'packs'))).toEqual(['my-packs']);
    expect(store.folder('game')).toBe(join(dir, 'packs', 'my-packs', 'game'));
    await expect(store.installFromGit(src, async () => true)).rejects.toThrow('本机已有包「base」');

    // 更新：整个仓库拉取，两个包都换成新版本
    await put('base', '1.1.0');
    await put('game', '2.0.0', { base: '^1.1.0' });
    git(src, 'add', '-A');
    git(src, 'commit', '-q', '-m', '2');
    await store.updateFromGit('game');
    expect([store.get('base')?.pack.version, store.get('game')?.pack.version]).toEqual(['1.1.0', '2.0.0']);

    // 保存写回集合里的文件夹；删除在集合里改名保留
    await store.save({ ...store.get('base')!.pack, name: '改过' });
    expect(JSON.parse(await readFile(join(dir, 'packs', 'my-packs', 'base', 'pack.json'), 'utf8')).name).toBe('改过');
    await store.remove('game');
    expect((await readdir(join(dir, 'packs', 'my-packs'))).filter((f) => f.startsWith('game.deleted-'))).toHaveLength(1);

    // 重新打开仍认得集合；另放一个同 id 的包时提示重复
    store.close();
    await mkdir(join(dir, 'packs', 'base'));
    await writeFile(join(dir, 'packs', 'base', 'pack.json'), JSON.stringify({ id: 'base' }));
    const again = await open(dir);
    expect(again.store.get('base')).toBeUndefined();
    expect(again.issues.join('\n')).toContain('包 id 重复');
  });

  it('仓库里没有包、地址写法不对时报错，不留临时文件夹', async () => {
    const empty = await tempDir();
    git(empty, 'init', '-q');
    git(empty, 'commit', '-q', '--allow-empty', '-m', 'x');
    const dir = await tempDir();
    const { store } = await open(dir);
    await expect(store.installFromGit(empty, async () => true)).rejects.toThrow('仓库里的包读不了（没有 pack.json）');
    await expect(store.installFromGit(join(dir, 'nope'), async () => true)).rejects.toThrow('git clone 失败');
    expect(await readdir(join(dir, 'packs'))).toEqual([]);
    expect(() => parseGitSpec('--upload-pack=x')).toThrow('仓库地址写法不对');
    expect(() => parseGitSpec('https://h/p.git#-x')).toThrow('仓库地址写法不对');
    expect(parseGitSpec(' https://h/p.git#v2 ')).toEqual({ url: 'https://h/p.git', ref: 'v2' });
  });
});

describe('zip 导入导出', () => {
  const zipFile = async (tree: Record<string, string>) => {
    const file = join(await tempDir(), 'packs.zip');
    await writeFile(file, zipSync(Object.fromEntries(Object.entries(tree).map(([k, v]) => [k, strToU8(v)]))));
    return file;
  };
  const packJson = (id: string, extra: object = {}) => JSON.stringify({ id, name: id.toUpperCase(), ...extra });

  it('导出带上 requires 的包（脚本是文件）；导入另一台的数据目录后内容一致', async () => {
    const { store } = await open(await tempDir());
    await store.create('base', '基础');
    await store.save({ id: 'base', name: '基础', version: '1.2.0', scripts: [script('s1', '公用', 'return 1;')] });
    await store.create('game', '游戏');
    await store.save({ id: 'game', name: '游戏', version: '0.3.0', requires: { base: '^1.0.0' }, scripts: [script('s2', '判定', 'return 2;')] });
    const { zip, ids } = store.exportZip('game');
    expect(ids).toEqual(['game', 'base']);
    const names = Object.keys(unzipSync(zip)).sort();
    expect(names).toEqual(['base/pack.json', 'base/scripts/公用.js', 'game/pack.json', 'game/scripts/判定.js']);

    const file = join(await tempDir(), 'game.zip');
    await writeFile(file, zip);
    const other = (await open(await tempDir())).store;
    const packs = await other.readZip(file);
    expect(packs.map((p) => p.id).sort()).toEqual(['base', 'game']);
    for (const p of packs) {
      expect(p).toEqual(store.get(p.id)!.pack);
      await other.install(p, true);
    }
    expect(other.get('game')?.pack.scripts[0]?.code).toBe('return 2;');
    expect(other.get('game')?.source).toBeUndefined();
    expect(() => store.exportZip('nope')).toThrow('不存在');
  });

  it('GitHub 的 Download ZIP：外面多一层文件夹、带 README 和 macOS 附带文件也能读出集合', async () => {
    const file = await zipFile({
      'my-packs-main/README.md': '说明',
      'my-packs-main/a/pack.json': packJson('a'),
      'my-packs-main/b/pack.json': packJson('b', { scripts: [{ id: 'k', name: 'k', timing: 'library', file: 'scripts/k.js' }] }),
      'my-packs-main/b/scripts/k.js': 'return "b";',
      '__MACOSX/my-packs-main/._a': 'x',
      'my-packs-main/.DS_Store': 'x',
    });
    const dir = await tempDir();
    const { store } = await open(dir);
    const packs = await store.readZip(file);
    expect(packs.map((p) => [p.id, p.scripts.map((s) => s.code)])).toEqual([['a', []], ['b', ['return "b";']]]);
    // 单个包放在根上也行
    expect((await store.readZip(await zipFile({ 'pack.json': packJson('solo') }))).map((p) => p.id)).toEqual(['solo']);
    expect((await readdir(join(dir, 'packs'))).filter((f) => f.startsWith('.zip-import'))).toEqual([]);
  });

  it('没有包、路径跳出、重复 id、不是 zip 时报错，不留临时文件夹', async () => {
    const dir = await tempDir();
    const { store } = await open(dir);
    await expect(store.readZip(await zipFile({ 'notes/readme.md': 'x' }))).rejects.toThrow('压缩包里没有包');
    await expect(store.readZip(await zipFile({ '../evil.js': 'x', 'pack.json': packJson('a') }))).rejects.toThrow('路径不安全');
    await expect(store.readZip(await zipFile({ 'x/pack.json': packJson('a'), 'y/pack.json': packJson('a') }))).rejects.toThrow('两个 id 都是「a」');
    await expect(store.readZip(await zipFile({ 'a/pack.json': '{坏' }))).rejects.toThrow('读不了');
    const bad = join(await tempDir(), 'bad.zip');
    await writeFile(bad, 'not a zip');
    await expect(store.readZip(bad)).rejects.toThrow('不是有效的 zip 文件');
    expect((await readdir(join(dir, 'packs'))).filter((f) => f.startsWith('.zip-import'))).toEqual([]);
  });
});
