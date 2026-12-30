/**
 * 执行控制端到端（本机 Chrome 无头）：执行条件、观察模式、每个键只执行一次、页面脚本读写持久数据集。
 */
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, expect, it } from 'vitest';
import type { LogEntry } from '../shared/ipc';
import { AppConfigSchema, type AppConfig } from '../shared/types';
import { ScriptHost } from '../core/browser/scripts';
import { PageBridge } from '../core/browser/page-bridge';
import { launchChrome } from '../core/browser/sessions';
import { DatasetStore } from '../core/datasets';
import { FlowRunner } from '../core/runner/flow-runner';
import { RuntimeData } from '../core/runtime-data';
import { startFixtures, type FixtureServers } from './fixtures/server';
import { NodeComputeHost } from '../core/compute/node-host';

let fx: FixtureServers;
beforeAll(async () => {
  fx = await startFixtures();
});
afterAll(() => fx.close());

const script = (expression: string) => ({ kind: 'script' as const, expression });
/** 每执行一次给 window[name] 加 1 的步骤 */
const count = (id: string, name: string, extra: Record<string, unknown> = {}) => ({ id, type: 'wait', condition: script(`(window.${name} = (window.${name} || 0) + 1) > 0`), ...extra });

async function harness(input: unknown) {
  let config: AppConfig = AppConfigSchema.parse(input);
  const session = await launchChrome(config.browser, { headless: true });
  const logs: LogEntry[] = [];
  const data = new RuntimeData();
  const datasets = new DatasetStore(await mkdtemp(join(tmpdir(), 'test-ds-')));
  const host = await ScriptHost.attach(session.page, await PageBridge.attach(session.page), (level, message) => logs.push({ time: Date.now(), level, message }), data, () => datasets);
  const compute = new NodeComputeHost({ getData: () => data, getDatasets: () => datasets, log: (level, message) => logs.push({ time: Date.now(), level, message }) });
  const runner = new FlowRunner({
    getSession: () => session,
    getScriptHost: () => host,
    compute: (job, timeoutMs, signal) => compute.run({ ...job, account: '甲' }, timeoutMs, signal),
    getData: () => data,
    getConfig: () => config,
    screenshotDir: await mkdtemp(join(tmpdir(), 'test-shot-')),
    onLog: (e) => logs.push(e),
    onState: () => undefined,
  });
  await session.page.goto(`${fx.host}/index.html`);
  return {
    session,
    runner,
    data,
    datasets,
    setConfig: (mut: (c: AppConfig) => void) => {
      config = structuredClone(config);
      mut(config);
    },
    count: (name: string) => session.page.evaluate(`window.${name}`),
    text: () => logs.map((l) => `${l.level} ${l.message}`).join('\n'),
    close: async () => {
      compute.dispose();
      data.dispose();
      await session.close();
    },
  };
}

it('循环的每一轮都立即完成：不空转卡死，照常收到数据、满足停止条件后结束', async () => {
  const h = await harness({
    flows: [
      {
        id: 'f',
        steps: [{ id: 's', type: 'sleep', durationMs: 1000, runIf: { kind: 'data', key: 'x', path: '', op: 'exists', value: '' } }],
        repeat: { mode: 'forever', stopWhen: { kind: 'data', key: 'done', path: '', op: 'exists', value: '' } },
      },
    ],
  });
  try {
    setTimeout(() => h.data.set('done', true), 1000);
    await h.runner.start('f');
    const rounds = h.text().match(/本轮开始/g)!.length;
    expect(rounds).toBeGreaterThan(3);
    expect(rounds).toBeLessThan(13);
  } finally {
    await h.close();
  }
});

it('执行条件不成立时跳过；观察模式下受控步骤只记日志（与真实运行同样检查前置条件）', async () => {
  const h = await harness({
    observeMode: true,
    flows: [
      {
        id: 'f',
        steps: [
          count('cond-no', 'a', { runIf: { kind: 'data', key: 'signal', path: 'bet', op: 'equals', value: 'true' } }),
          count('cond-yes', 'b', { runIf: script('true') }),
          count('bet', 'bets', { name: '下单', observed: true }),
          count('bet-no', 'c', { name: '无信号下单', observed: true, runIf: script('false') }),
          count('normal', 'd'),
        ],
      },
    ],
  });
  try {
    h.data.set('signal', { bet: false });
    await h.runner.start('f');
    expect(await h.session.page.evaluate('[window.a, window.b, window.bets, window.c, window.d]')).toEqual([undefined, 1, undefined, undefined, 1]);
    expect(h.text()).toMatch(/步骤 1「.*」：条件不满足：/);
    expect(h.text()).toContain('步骤 3「下单」：观察模式不执行');
    expect(h.text()).toMatch(/步骤 4「无信号下单」：条件不满足：/);

    // 关闭观察模式后真实执行
    h.setConfig((c) => void (c.observeMode = false));
    h.data.set('signal', { bet: true });
    await h.runner.start('f');
    expect(await h.session.page.evaluate('[window.a, window.bets]')).toEqual([1, 1]);
  } finally {
    await h.close();
  }
}, 30_000);

it('每个键只执行一次：同一局重跑不重复，新一局照常；观察模式同样计入；键无法解析按失败策略处理', async () => {
  const h = await harness({
    scripts: [{ id: 'round', name: '局号', timing: 'now', code: 'window.i = (window.i || 0) + 1; return Math.ceil(window.i / 2);' }],
    flows: [
      {
        id: 'f',
        steps: [
          { id: 'r', type: 'injectScript', scriptId: 'round', saveAs: 'round' },
          count('bet', 'bets', { name: '下单', onceKey: '{{data.round}}' }),
        ],
        repeat: { mode: 'times', times: 5, intervalMs: 0 },
      },
      { id: 'bad', steps: [count('x', 'x', { onceKey: '{{data.missing}}', onFailure: { policy: 'skip' } })] },
    ],
  });
  try {
    await h.runner.start('f');
    // 局号 1,1,2,2,3 → 下单 3 次
    expect(await h.count('bets')).toBe(3);
    expect(h.text()).toContain('步骤 2「下单」：已对「1」执行过');
    await h.runner.start('bad');
    expect(h.text()).toMatch(/键无法解析：运行数据不存在或已失效：data\.missing/);
    expect(await h.count('x')).toBeUndefined();
  } finally {
    await h.close();
  }
}, 30_000);

it('页面脚本读写持久数据集；出错时 Promise 失败并在日志中提示', async () => {
  const h = await harness({
    scripts: [
      {
        id: 's',
        name: '记录',
        timing: 'now',
        code: `const bets = auto.dataset('bets');
await bets.add({ id: 'r7', side: 'B', amount: 20 });
await bets.update('r7', { result: 'win', profit: 19 });
const generated = await bets.add({ side: 'P' });
let err = '';
try { await bets.add({ id: 'r7' }); } catch (e) { err = String(e.message || e); }
return { one: await bets.get('r7'), list: (await bets.list({ limit: 1 })).map((r) => r.side), autoId: typeof generated.id, err };`,
      },
    ],
    flows: [{ id: 'f', steps: [{ id: 'run', type: 'injectScript', scriptId: 's', saveAs: 'out' }] }],
  });
  try {
    await h.runner.start('f');
    expect(h.data.get('out')?.value).toMatchObject({
      one: { id: 'r7', side: 'B', amount: 20, result: 'win', profit: 19 },
      list: ['P'],
      autoId: 'string',
      err: expect.stringContaining('已有 id 为「r7」'),
    });
    expect(h.datasets.list()).toMatchObject([{ name: 'bets', rows: 2 }]);
    expect(h.text()).toContain('[脚本「记录」] 数据集「bets」中已有 id 为「r7」的记录');
  } finally {
    await h.close();
  }
}, 30_000);

it('计算脚本（引用库、写数据集）返回点击计划，点击计划按组件名点击；观察模式只说明本应点击什么；skip 时不点击', async () => {
  const h = await harness({
    domComponents: [{ id: 'box', name: '账号框', selector: '#user' }],
    scripts: [
      { id: 'lib', name: '工具', timing: 'library', code: 'exports.times = (n) => Math.min(3, n);' },
      {
        id: 'calc',
        name: '决策',
        timing: 'compute',
        code: `if (!data.round) return skip('没有开局');
await dataset('记录').add({ round: data.round.id, account, observing });
return decide({ plan: [{ click: '账号框', times: lib('工具').times(data.round.n) }], reason: '第 ' + data.round.id + ' 局' });`,
      },
    ],
    flows: [
      {
        id: 'f',
        steps: [
          { id: 'c', type: 'compute', scriptId: 'calc', saveAs: 'decision' },
          { id: 'p', type: 'clickPlan', name: '下单', observed: true, intervalMs: 50 },
        ],
      },
    ],
  });
  try {
    const clicks = () => h.session.page.evaluate("window.events.filter((e) => e.startsWith('click@')).length");
    h.data.set('round', { id: 9, n: 5 });
    await h.runner.start('f');
    expect(await clicks()).toBe(3);
    expect(h.text()).toMatch(/步骤 1「.*」：第 9 局/);
    expect(h.text()).toMatch(/步骤 2「下单」：已点击 账号框 ×3/);
    expect(h.text()).toMatch(/每次点击用时（秒）：[\d.]+(（.+?）)?、[\d.]+(（.+?）)?、[\d.]+/);

    h.setConfig((c) => void (c.observeMode = true));
    await h.runner.start('f');
    expect(await clicks()).toBe(3);
    expect(h.text()).toContain('步骤 2「下单」：观察模式不点击：账号框 ×3');
    expect(h.datasets.rows('记录').map((r) => r.row.observing)).toEqual([false, true]);

    h.setConfig((c) => void (c.observeMode = false));
    h.data.delete('round');
    await h.runner.start('f');
    expect(await clicks()).toBe(3);
    expect(h.text()).toContain('步骤 2「下单」：已决定不点击');

    // 引用计算脚本以外的脚本、计划里的组件名写错：步骤失败
    h.setConfig((c) => void (c.flows[0]!.steps[0] = { ...c.flows[0]!.steps[0]!, scriptId: 'lib' } as never));
    await expect(h.runner.start('f')).rejects.toThrow(/不是计算脚本/);
  } finally {
    await h.close();
  }
}, 30_000);

it('点击计划的 when / unless：前提组件可见才点，等不到就失败，后面的也不点；已经可见就跳过；名称写错时整份不点', async () => {
  const h = await harness({
    browser: { humanize: false },
    domComponents: [{ id: 'user', name: '账号框', selector: '#user' }, { id: 'ready', name: '已选好', selector: '#ready' }],
    flows: [{ id: 'f', steps: [{ id: 'p', type: 'clickPlan', key: 'plan', path: '', intervalMs: 0, timeoutMs: 1000 }] }],
  });
  const clicks = () => h.session.page.evaluate("window.events.filter((e) => e.startsWith('click@')).length") as Promise<number>;
  try {
    h.data.set('plan', [{ click: '账号框', when: '已选好' }, { click: '账号框' }]);
    await expect(h.runner.start('f')).rejects.toThrow(/「已选好」没有出现/);
    expect(await clicks()).toBe(0);
    const run = h.runner.start('f');
    await new Promise((r) => setTimeout(r, 300));
    await h.session.page.evaluate("document.body.insertAdjacentHTML('beforeend', '<i id=\"ready\">1</i>')");
    await run;
    expect(await clicks()).toBe(2);
    h.data.set('plan', [{ click: '账号框', unless: '已选好' }]); // 已经可见：跳过
    await h.runner.start('f');
    expect(await clicks()).toBe(2);
    h.data.set('plan', [{ click: '账号框' }, { click: '账号框', when: '没有' }]);
    await expect(h.runner.start('f')).rejects.toThrow(/when 应为一个不重名的 DOM 组件/);
    expect(await clicks()).toBe(2);
  } finally {
    await h.close();
  }
}, 30_000);

it('连着点同一个元素：中途被挡住、前提不见了就不点，等恢复再点；元素挪了位置照样点中；等得久的写明原因', async () => {
  const h = await harness({
    browser: { humanize: false },
    domComponents: [{ id: 'user', name: '账号框', selector: '#user' }, { id: 'ready', name: '已选好', selector: '#ready' }],
    flows: [{ id: 'f', steps: [{ id: 'p', type: 'clickPlan', key: 'plan', path: '', intervalMs: 50, timeoutMs: 5000 }] }],
  });
  try {
    // 点第 1 下后盖住 1.5 秒；点第 2 下后前提消失 0.5 秒；点第 3 下后挪位置
    await h.session.page.evaluate(`(() => {
      const user = document.querySelector('#user');
      document.body.insertAdjacentHTML('beforeend', '<i id="ready">1</i>');
      const ready = document.querySelector('#ready');
      window.bad = 0; window.hit = 0;
      user.addEventListener('click', () => {
        if (!ready.isConnected) window.bad++;
        window.hit++;
        if (window.hit === 1) { const cover = Object.assign(document.createElement('div'), { id: 'cover' }); cover.style.cssText = 'position:fixed;inset:0;z-index:99999'; cover.onclick = () => window.bad++; document.body.append(cover); setTimeout(() => cover.remove(), 1500); }
        if (window.hit === 2) { ready.remove(); setTimeout(() => document.body.append(ready), 500); }
        if (window.hit === 3) user.style.cssText = 'position:fixed;left:200px;top:300px';
      });
    })()`);
    h.data.set('plan', [{ click: '账号框', times: 4, when: '已选好' }]);
    await h.runner.start('f');
    expect(await h.session.page.evaluate('[window.hit, window.bad]')).toEqual([4, 0]);
    expect(h.text()).toMatch(/每次点击用时（秒）：.*被遮挡：.* 秒；页面最慢 [\d.]+ 秒应答/);
  } finally {
    await h.close();
  }
}, 30_000);

it('运行中切换观察模式：观察时做的决策不会被点击；点到一半开启，剩下的不再点；决策按当时的开关算', async () => {
  const h = await harness({
    observeMode: true,
    browser: { humanize: false },
    domComponents: [{ id: 'user', name: '账号框', selector: '#user' }],
    scripts: [{ id: 'calc', name: '决策', timing: 'compute', code: "return decide({ plan: [{ click: '账号框', times: 5 }] });" }],
    flows: [
      {
        id: 'f',
        steps: [
          { id: 'w1', type: 'wait', timeoutMs: 0, pollIntervalMs: 50, condition: { kind: 'data', key: 'a', path: '', op: 'equals', value: '1' } },
          { id: 'c', type: 'compute', scriptId: 'calc', saveAs: 'decision' },
          { id: 'w2', type: 'wait', timeoutMs: 0, pollIntervalMs: 50, condition: { kind: 'data', key: 'b', path: '', op: 'equals', value: '1' } },
          { id: 'p', type: 'clickPlan', name: '下单', observed: true, intervalMs: 400 },
        ],
      },
    ],
  });
  const clicks = () => h.session.page.evaluate("window.events.filter((e) => e.startsWith('click@')).length") as Promise<number>;
  const observe = (on: boolean) => h.setConfig((c) => void (c.observeMode = on));
  const decided = () => (h.data.get('decision')?.value as { observing?: boolean } | undefined)?.observing;
  try {
    // 观察时决策，点击之前关掉观察模式
    h.data.set('a', 1);
    let run = h.runner.start('f');
    await expect.poll(decided).toBe(true);
    observe(false);
    h.data.set('b', 1);
    await run;
    expect(await clicks()).toBe(0);
    expect(h.text()).toContain('不点击，这个决策是在观察模式下做的');

    // 点到一半开启
    run = h.runner.start('f');
    await expect.poll(clicks).toBeGreaterThan(0);
    observe(true);
    await run;
    const done = await clicks();
    expect(done).toBeLessThan(5);
    expect(h.text()).toContain(`已开启观察模式，不再点击（共 5 次，已点 ${done} 次）`);

    // 本轮开始后、决策之前开启：决策就按观察模式算
    observe(false);
    h.data.delete('a');
    h.data.delete('decision');
    run = h.runner.start('f');
    await new Promise((r) => setTimeout(r, 200));
    observe(true);
    h.data.set('a', 1);
    await run;
    expect(decided()).toBe(true);
    expect(await clicks()).toBe(done);
  } finally {
    await h.close();
  }
}, 30_000);
