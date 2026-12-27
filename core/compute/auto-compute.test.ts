import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, it } from 'vitest';
import { AppConfigSchema } from '../../shared/types';
import { DatasetStore } from '../datasets';
import { RuntimeData } from '../runtime-data';
import { AutoCompute } from './auto-compute';
import { NodeComputeHost } from './node-host';

const hosts: NodeComputeHost[] = [];
afterAll(() => hosts.forEach((h) => h.dispose()));

async function setup(scripts: object[]) {
  const data = new RuntimeData();
  const store = new DatasetStore(await mkdtemp(join(tmpdir(), 'auto-')));
  const logs: string[] = [];
  const log = (l: string, m: string) => void logs.push(`${l} ${m}`);
  const host = new NodeComputeHost({ getData: () => data, getDatasets: () => store, log });
  hosts.push(host);
  const config = AppConfigSchema.parse({ scripts: scripts.map((s, i) => ({ id: `s${i}`, name: `脚本${i}`, timing: 'compute', ...s })) });
  const auto = new AutoCompute(data, { getConfig: () => config, run: (job, ms) => host.run({ ...job, account: '甲' }, ms), log });
  return { data, store, logs, auto, rows: () => store.rows('记录').map((r) => r.row) };
}

it('所列路径的值变化才运行；快速连续写入时每次都用当时的快照，一次不漏；恒为观察', async () => {
  const { data, auto, rows } = await setup([{ onData: 'order.id, order.status', code: "await dataset('记录').add({ k: data.order.id + data.order.status, observing });" }]);
  data.set('order', { id: 1, status: 'a', n: 0 });
  data.set('order', { id: 1, status: 'a', n: 1 });
  data.set('other', 1);
  data.set('order', { id: 1, status: 'b' });
  data.set('order', { id: 2, status: 'b' });
  await auto.idle();
  expect(rows().map((r) => [r.k, r.observing])).toEqual([['1a', true], ['1b', true], ['2b', true]]);
});

it('按列表顺序逐个执行；一个出错只记日志；没填路径的、不是计算脚本的不运行', async () => {
  const { data, auto, rows, logs } = await setup([
    { onData: 'x', code: 'throw new Error("boom")' },
    { onData: 'x', code: "await dataset('记录').add({ id: 'a' });" },
    { onData: 'x', code: "await dataset('记录').update('a', { b: 1 });" },
    { code: "await dataset('记录').add({ id: 'c' });" },
    { onData: 'x', timing: 'library', code: 'throw 1' },
  ]);
  data.set('x', 1);
  await auto.idle();
  expect(rows()).toEqual([{ id: 'a', b: 1 }]);
  expect(logs).toEqual([expect.stringContaining('自动运行计算脚本「脚本0」失败')]);
});

it('数据集 list：where 先筛再取最近几条，fields 只取部分字段', async () => {
  const { data, store, auto } = await setup([{ onData: 'x', code: "await set('out', await dataset('d').list({ where: { on: true, who: null }, fields: ['n', 'none'], limit: 2 }));" }]);
  for (let n = 0; n < 8; n++) store.add('d', { n, on: n % 2 === 0, big: 'x' });
  data.set('x', 1);
  await auto.idle();
  expect(data.get('out')?.value).toEqual([{ n: 4 }, { n: 6 }]);
});

it('退出前收尾：已排队的在时限内做完；做不完的放弃、不报错；之后不再接新的', async () => {
  const { data, auto, rows, logs } = await setup([{ onData: 'x', code: "await new Promise((r) => setTimeout(r, data.x)); await dataset('记录').add({ x: data.x });" }]);
  data.set('x', 1);
  data.set('x', 2);
  data.set('x', 1500);
  data.set('x', 3);
  await auto.stop(500);
  expect(rows().map((r) => r.x)).toEqual([1, 2]);
  data.set('x', 4);
  hosts.at(-1)!.dispose(); // 正在做的被强行结束
  await auto.idle();
  expect(rows()).toHaveLength(2);
  expect(logs).toEqual([]);
});
