import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { NodeComputeHost } from './node-host';
import { AppConfigSchema } from '../../shared/types';
import { DatasetStore } from '../datasets';
import { RuntimeData } from '../runtime-data';
import { readPlan } from '../runner/steps';

const hosts: NodeComputeHost[] = [];
afterAll(() => hosts.forEach((h) => h.dispose()));

async function setup() {
  const data = new RuntimeData();
  const datasets = new DatasetStore(await mkdtemp(join(tmpdir(), 'test-ds-')));
  const logs: string[] = [];
  const host = new NodeComputeHost({ getData: () => data, getDatasets: () => datasets, log: (l, m) => logs.push(`${l} ${m}`) });
  hosts.push(host);
  const job = (code: string, libs: Record<string, string> = {}, extra: Record<string, unknown> = {}, timeoutMs = 0) =>
    host.run({ script: '测试', code, libs, data: { round: { id: 7 } }, vars: { 账号: 'u1' }, account: '甲', observing: false, ...extra }, timeoutMs);
  return { data, datasets, logs, job };
}

describe('计算脚本运行时', () => {
  it('可读 data / vars / account / observing，返回值经 JSON 转换', async () => {
    const { job } = await setup();
    expect(await job('return { id: data.round.id, u: vars.账号, account, observing, f: () => 1, d: new Date(0) };')).toEqual({
      id: 7,
      u: 'u1',
      account: '甲',
      observing: false,
      d: '1970-01-01T00:00:00.000Z',
    });
    expect(await job('const x = 1;')).toBeUndefined();
  });

  it('死循环超时结束线程，之后重建照常运行', async () => {
    const { job } = await setup();
    await expect(job('while (true) {}', {}, {}, 300)).rejects.toThrow(/计算超时（0.3 秒）/);
    expect(await job('return 1 + 1;')).toBe(2);
  });

  it('lib：exports 与 return 两种导出、库之间引用、同一次运行缓存；不存在、循环引用、库出错时说明', async () => {
    const { job } = await setup();
    const libs = {
      数学: 'exports.double = (x) => x * 2; exports.loads = (globalThis.__loads = (globalThis.__loads || 0) + 1);',
      策略: "const { double } = lib('数学'); return { pick: (x) => double(x) + 1 };",
      甲: "lib('乙');",
      乙: "lib('甲');",
      坏: 'throw new Error("boom");',
    };
    expect(await job("return [lib('策略').pick(3), lib('数学').loads === lib('数学').loads];", libs)).toEqual([7, true]);
    await expect(job("lib('无')", libs)).rejects.toThrow(/库「无」不存在/);
    await expect(job("lib('甲')", libs)).rejects.toThrow(/库循环引用：甲 → 乙 → 甲/);
    await expect(job("lib('坏')", libs)).rejects.toThrow(/库「坏」出错：boom/);
  });

  it('decide / skip；脚本出错返回原因', async () => {
    const { job } = await setup();
    expect(await job("return decide({ plan: [{ click: 'a' }], reason: 'r' });")).toEqual({ plan: [{ click: 'a' }], reason: 'r', act: true });
    expect(await job("return skip('无信号');")).toEqual({ act: false, reason: '无信号' });
    await expect(job('null.x')).rejects.toThrow(/计算脚本「测试」出错：.*null/);
  });

  it('observe：交给宿主打开观察模式；宿主不支持时报错', async () => {
    let on = 0;
    const host = new NodeComputeHost({ getData: () => null, getDatasets: () => null, log: () => undefined, observe: () => void on++ });
    hosts.push(host);
    await host.run({ script: '测试', code: 'await observe();', libs: {}, data: {}, vars: {}, account: '', observing: false }, 5000);
    expect(on).toBe(1);
    const { job } = await setup();
    await expect(job('await observe();')).rejects.toThrow('这里不能打开观察模式');
  });

  it('stopFlow：交给宿主停止流程；宿主不支持时报错', async () => {
    let stopped = 0;
    const host = new NodeComputeHost({ getData: () => null, getDatasets: () => null, log: () => undefined, stopFlow: () => void stopped++ });
    hosts.push(host);
    await host.run({ script: '测试', code: 'await stopFlow();', libs: {}, data: {}, vars: {}, account: '', observing: true }, 5000);
    expect(stopped).toBe(1);
    const { job } = await setup();
    await expect(job('await stopFlow();')).rejects.toThrow('这里不能停止流程');
  });

  it('notify：交给宿主发通知；种类不对报错，宿主不支持时不管', async () => {
    const told: unknown[] = [];
    const host = new NodeComputeHost({ getData: () => null, getDatasets: () => null, log: () => undefined, halted: (...e) => void told.push(e) });
    hosts.push(host);
    const run = (code: string) => host.run({ script: '测试', code, libs: {}, data: {}, vars: {}, account: '', observing: false }, 5000);
    await run("await notify('loss', '到了上限');");
    expect(told).toEqual([['loss', '到了上限', undefined]]);
    await expect(run("await notify('别的', 'x');")).rejects.toThrow('参数不正确');
    const { job } = await setup();
    await job("await notify('loss', 'x');");
  });

  it('宿主调用：日志、写运行数据、读写数据集；宿主报错时脚本可捕获到原因', async () => {
    const { job, data, datasets, logs } = await setup();
    const out = await job(`log('开始', { a: 1 });
await set('decision', { act: true }, { ttl: 5000 });
const bets = dataset('bets');
await bets.add({ id: 'r7', side: 'B' });
await bets.update('r7', { result: 'win' });
let err = '';
try { await bets.add({ id: 'r7' }); } catch (e) { err = e.message; }
return { one: await bets.get('r7'), n: (await bets.list({ limit: 10 })).length, err };`);
    expect(out).toEqual({ one: { id: 'r7', side: 'B', result: 'win' }, n: 1, err: expect.stringContaining('已有 id 为「r7」') });
    expect(data.get('decision')?.value).toEqual({ act: true });
    expect(datasets.list()).toMatchObject([{ name: 'bets', rows: 1 }]);
    expect(logs[0]).toBe('info [测试] 开始 {"a":1}');
    expect(logs.some((l) => l.startsWith('warn [测试] 数据集「bets」中已有'))).toBe(true);
  });
});

describe('点击计划校验', () => {
  const config = AppConfigSchema.parse({
    domComponents: [{ id: 'd1', name: '提交按钮', selector: '#bet' }, { id: 'd2', name: '重名', selector: '#a' }],
    canvasRegions: [{ id: 'r1', name: '筹码10', canvasSelector: 'canvas', rect: { x: 0, y: 0, w: 0.1, h: 0.1 } }, { id: 'r2', name: '重名', canvasSelector: 'canvas', rect: { x: 0, y: 0, w: 0.1, h: 0.1 } }],
  });
  const plan = (value: unknown, path = 'plan') => {
    const data = new RuntimeData();
    data.set('decision', value);
    return readPlan({ config, data }, { key: 'decision', path });
  };

  it('解析组件名为 DOM 组件或 Canvas 区域；字符串项等同 { click }', () => {
    expect(plan({ act: true, plan: [{ click: '筹码10', times: 3 }, '提交按钮'] })).toEqual([
      { name: '筹码10', times: 3, delayMs: 0, when: null, unless: null, target: { kind: 'canvas', regionId: 'r1' } },
      { name: '提交按钮', times: 1, delayMs: 0, when: null, unless: null, target: { kind: 'dom', componentId: 'd1' } },
    ]);
    expect(plan([{ click: '提交按钮' }], '')).toHaveLength(1);
  });

  it('已决定不点击、计划为空时不点击', () => {
    expect(plan({ act: false, reason: '无信号' })).toBe('已决定不点击');
    expect(plan({ act: true, plan: [] })).toBe('点击计划为空');
  });

  it('名称找不到或重复、次数不合法、总次数超限、格式不对时报错', () => {
    expect(() => plan({ plan: [{ click: '无' }] })).toThrow(/找不到名为「无」/);
    expect(() => plan({ plan: [{ click: '重名' }] })).toThrow(/有多个组件名为「重名」/);
    expect(() => plan({ plan: [{ click: '筹码10', times: 0 }] })).toThrow(/times 应为 1–50/);
    expect(() => plan({ plan: Array.from({ length: 5 }, () => ({ click: '筹码10', times: 50 })) })).toThrow(/超过上限 200/);
    expect(() => plan({ plan: { click: '筹码10' } })).toThrow(/应为数组/);
    expect(() => readPlan({ config, data: new RuntimeData() }, { key: 'decision', path: 'plan' })).toThrow(/不存在或已失效/);
  });
});
