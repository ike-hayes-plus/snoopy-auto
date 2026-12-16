import { mkdtemp, readFile, appendFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { readdirSync } from 'node:fs';
import { DatasetRouter, DatasetStore, toCsv } from './datasets';

const store = async (onChange?: (name: string) => void) => {
  let t = 1_000;
  return new DatasetStore(await mkdtemp(join(tmpdir(), 'test-ds-')), onChange, () => (t += 1000));
};

describe('DatasetStore', () => {
  it('新增、修改、读取，重新打开后仍在（同一 id 以最后一次为准，保持首次顺序）', async () => {
    const changed: string[] = [];
    const s = await store((n) => changed.push(n));
    s.add('bets', { id: 'r1', side: 'B', amount: 10 });
    s.add('bets', { id: 2, side: 'P' });
    const auto = s.add('bets', { side: 'T' });
    expect(auto.id).toMatch(/.+-0$/);
    s.update('bets', 'r1', { result: 'win', profit: 9.5 });
    expect(s.get('bets', 'r1')?.row).toEqual({ id: 'r1', side: 'B', amount: 10, result: 'win', profit: 9.5 });
    expect(changed).toEqual(['bets', 'bets', 'bets', 'bets']);

    const again = new DatasetStore(s.dir);
    expect(again.rows('bets').map((r) => r.row.id)).toEqual(['r1', '2', auto.id]); // id 统一存为字符串
    expect(again.get('bets', 'r1')?.row.profit).toBe(9.5);
    expect(again.get('bets', 2)?.row.side).toBe('P');
    expect(again.rows('bets', 2).map((r) => r.id)).toEqual(['2', auto.id]);
    expect(again.list()).toMatchObject([{ name: 'bets', rows: 3 }]);
  });

  it('拒绝不合法的名称、重复 id、不存在的记录、非对象与过大的记录', async () => {
    const s = await store();
    expect(() => s.add('../x', { a: 1 })).toThrow(/不合法/);
    expect(() => s.add('a.b', { a: 1 })).toThrow(/不合法/);
    s.add('d', { id: 'x' });
    expect(() => s.add('d', { id: 'x' })).toThrow(/已有 id/);
    expect(() => s.update('d', 'nope', {})).toThrow(/没有 id/);
    expect(() => s.add('d', [1, 2])).toThrow(/应为对象/);
    expect(() => s.add('d', { id: '' })).toThrow(/id 应为/);
    expect(() => s.add('d', { big: 'x'.repeat(20_000) })).toThrow(/过大/);
  });

  it('忽略断电留下的半行；冗余行过多时重写文件', async () => {
    const s = await store();
    s.add('d', { id: 'a', n: 0 });
    for (let i = 1; i <= 150; i++) s.update('d', 'a', { n: i });
    const lines = (await readFile(join(s.dir, 'd.jsonl'), 'utf8')).trim().split('\n');
    expect(lines.length).toBeLessThan(110);
    await appendFile(join(s.dir, 'd.jsonl'), '{"id":"b","at":1,');
    const again = new DatasetStore(s.dir);
    expect(again.rows('d').map((r) => r.row)).toEqual([{ id: 'a', n: 150 }]);
  });

  it('超过条数上限时最早的一成移到归档，一条不丢；清空时归档一并删除', async () => {
    const s = new DatasetStore((await store()).dir, undefined, undefined, 100);
    for (let i = 0; i < 125; i++) s.add('d', { id: i });
    const rows = new DatasetStore(s.dir).rows('d', 1000).map((r) => r.id);
    const archive = join(s.dir, 'archive', 'd.jsonl');
    const old = (await readFile(archive, 'utf8')).trim().split('\n').map((l) => JSON.parse(l).id);
    expect(rows.length).toBeLessThanOrEqual(100);
    expect([...old, ...rows]).toEqual(Array.from({ length: 125 }, (_, i) => String(i)));
    expect(s.list().map((d) => d.name)).toEqual(['d']);
    s.clear('d');
    await expect(readFile(archive)).rejects.toThrow();
  });

  it('清空删除文件', async () => {
    const s = await store();
    s.add('d', { id: 1 });
    s.clear('d');
    expect(s.list()).toEqual([]);
    expect(s.rows('d')).toEqual([]);
  });
});

describe('toCsv', () => {
  it('列为字段并集，转义引号逗号换行，对象写 JSON，带 BOM', () => {
    const csv = toCsv([
      { id: '1', at: 0, up: 0, row: { id: '1', side: 'B', note: 'a,"b"' } },
      { id: '2', at: 0, up: 0, row: { id: '2', cards: [1, 2], note: 'x\ny' } },
    ]);
    expect(csv.startsWith('﻿')).toBe(true);
    const lines = csv.slice(1).split('\r\n');
    expect(lines[0]).toBe('id,创建时间,更新时间,side,note,cards');
    expect(lines[1]).toMatch(/^1,[^,]+,[^,]+,B,"a,""b""",$/);
    expect(lines[2]).toMatch(/^2,[^,]+,[^,]+,,"x\ny","\[1,2\]"$/);
  });
});

describe('DatasetRouter', () => {
  const routing = (schemeId: string, owners: [string, string][] = []) => ({ schemeId, owners: new Map(owners), packNames: new Map([['bac', '示例游戏']]) });

  it('包声明的数据集写进包的目录，两个方案共用并记下首次写入的方案；其他照旧按方案', async () => {
    const root = await mkdtemp(join(tmpdir(), 'test-router-'));
    let changes = 0;
    const router = new DatasetRouter(root, () => changes++);
    router.setRouting(routing('k8', [['回合', 'bac']]));
    router.add('回合', { id: '3:100', winner: '庄' });
    router.add('操作', { id: 'a:100' });
    expect(router.owner('回合')).toBe('bac');
    expect(readdirSync(join(root, 'pack-bac'))).toEqual(['回合.jsonl']);
    expect(readdirSync(join(root, 'k8'))).toEqual(['操作.jsonl']);

    // 另一个平台方案：同一局只留一条（先查再写），操作按方案分开
    router.setRouting(routing('other', [['回合', 'bac']]));
    expect(router.get('回合', '3:100')).toMatchObject({ src: 'k8', row: { winner: '庄' } });
    expect(() => router.add('回合', { id: '3:100' })).toThrow('已有 id');
    router.add('回合', { id: '3:101' });
    expect(router.rows('操作')).toEqual([]);
    expect(router.rows('回合').map((r) => [r.id, r.src])).toEqual([
      ['3:100', 'k8'],
      ['3:101', 'other'],
    ]);
    expect(changes).toBeGreaterThan(0);
  });

  it('方案目录里的同名数据集由包接管；列表带归属', async () => {
    const root = await mkdtemp(join(tmpdir(), 'test-router-'));
    const router = new DatasetRouter(root);
    router.setRouting(routing('k8'));
    router.add('回合', { id: 'old' });
    router.setRouting(routing('k8', [['回合', 'bac']]));
    router.add('回合', { id: 'new' });
    expect(router.rows('回合').map((r) => r.id)).toEqual(['new']);
    const list = router.list();
    expect(list.find((d) => d.pack)).toMatchObject({ name: '回合', rows: 1, pack: { id: 'bac', name: '示例游戏' } });
    expect(list.find((d) => !d.pack)).toMatchObject({ name: '回合', rows: 1, shadowedBy: '示例游戏' });
    router.clear('回合');
    expect(router.list().map((d) => d.shadowedBy ?? 'pack')).toEqual(['示例游戏']);
  });
});
