/**
 * 执行控制端到端（本机 Chrome 无头）：执行条件、观察模式、每个键只执行一次、页面脚本读写持久数据集。
 */
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, expect, it } from 'vitest';
import type { LogEntry } from '../shared/ipc';
import { AppConfigSchema, type AppConfig } from '../shared/types';
import { ScriptHost } from '../electron/browser/scripts';
import { launchChrome } from '../electron/browser/sessions';
import { DatasetStore } from '../electron/datasets';
import { FlowRunner } from '../electron/runner/flow-runner';
import { RuntimeData } from '../electron/runtime-data';
import { startFixtures, type FixtureServers } from './fixtures/server';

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
  const datasets = new DatasetStore(await mkdtemp(join(tmpdir(), 'snoopy-ds-')));
  const host = await ScriptHost.attach(session.page, (level, message) => logs.push({ time: Date.now(), level, message }), data, () => datasets);
  const runner = new FlowRunner({
    getSession: () => session,
    getScriptHost: () => host,
    getData: () => data,
    getConfig: () => config,
    screenshotDir: await mkdtemp(join(tmpdir(), 'snoopy-shot-')),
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
      data.dispose();
      await session.close();
    },
  };
}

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
    expect(h.text()).toMatch(/步骤 1 .* 跳过：执行条件不成立/);
    expect(h.text()).toContain('步骤 3「下单」 跳过：观察模式，满足执行要求但未执行');
    expect(h.text()).toMatch(/步骤 4「无信号下单」 跳过：执行条件不成立/);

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
    expect(h.text()).toContain('步骤 2「下单」 跳过：已对「1」执行过');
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
        code: `const bets = snoopy.dataset('bets');
await bets.add({ id: 'r7', side: 'B', amount: 20 });
await bets.update('r7', { result: 'win', profit: 19 });
const auto = await bets.add({ side: 'P' });
let err = '';
try { await bets.add({ id: 'r7' }); } catch (e) { err = String(e.message || e); }
return { one: await bets.get('r7'), list: (await bets.list({ limit: 1 })).map((r) => r.side), autoId: typeof auto.id, err };`,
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
