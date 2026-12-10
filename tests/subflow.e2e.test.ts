/**
 * 调用子流程（本机 Chrome 无头）：子流程的轮次与调用栈、各层失效规则、交给上层、恢复计数清零、配置刷新、停止。
 */
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { LogEntry, RunnerState } from '../shared/ipc';
import { AppConfigSchema, type AppConfig } from '../shared/types';
import { launchChrome, type BrowserSession } from '../electron/browser/sessions';
import { FlowRunner } from '../electron/runner/flow-runner';
import { RuntimeData } from '../electron/runtime-data';
import { startFixtures, type FixtureServers } from './fixtures/server';

let fx: FixtureServers;
let session: BrowserSession;
beforeAll(async () => {
  fx = await startFixtures();
  session = await launchChrome(AppConfigSchema.parse({}).browser, { headless: true });
}, 60_000);
afterAll(async () => {
  await session?.close();
  await fx?.close();
});

const script = (expression: string) => ({ kind: 'script' as const, expression });
/** 每执行一次给 window[name] 加 1 */
const count = (id: string, name: string, extra: Record<string, unknown> = {}) => ({ id, type: 'wait', condition: script(`(window.${name} = (window.${name} || 0) + 1) > 0`), pollIntervalMs: 50, ...extra });
const until = (id: string, expression: string, extra: Record<string, unknown> = {}) => ({ id, type: 'wait', condition: script(expression), pollIntervalMs: 50, ...extra });
const call = (id: string, flowId: string, extra: Record<string, unknown> = {}) => ({ id, type: 'runFlow', flowId, ...extra });

async function harness(input: unknown) {
  let config: AppConfig = AppConfigSchema.parse(input);
  const logs: LogEntry[] = [];
  const states: RunnerState[] = [];
  const notes: string[] = [];
  const runner = new FlowRunner({
    getSession: () => session,
    getConfig: () => config,
    getData: () => new RuntimeData(),
    screenshotDir: await mkdtemp(join(tmpdir(), 'snoopy-shot-')),
    onLog: (e) => logs.push(e),
    onState: (s) => states.push(s),
    notify: (title, body) => notes.push(`${title}｜${body}`),
  });
  await session.page.goto(`${fx.host}/index.html`);
  const text = () => logs.map((l) => `${l.level} ${l.message}`).join('\n');
  const evalPage = <T>(expr: string) => session.page.evaluate(expr) as Promise<T>;
  const waitPage = async (expr: string, ms = 8000) => {
    const end = Date.now() + ms;
    while (!(await evalPage<boolean>(expr))) {
      if (Date.now() > end) throw new Error(`等待超时：${expr}\n${text()}`);
      await new Promise((r) => setTimeout(r, 50));
    }
  };
  return { runner, logs, states, notes, text, evalPage, waitPage, setConfig: (c: AppConfig) => (config = c), get config() { return config; } };
}

describe('调用子流程', () => {
  it('子流程跑完自己的轮次后本步骤完成；运行状态是调用栈，日志带各层轮次', async () => {
    const h = await harness({
      flows: [
        { id: 'main', name: '主流程', steps: [count('m1', 'before'), call('m2', 'sub'), count('m3', 'after')], repeat: { mode: 'times', times: 2 } },
        { id: 'sub', name: '子流程', steps: [count('s1', 'subRuns')], repeat: { mode: 'times', times: 3 } },
      ],
    });
    await h.runner.start('main');
    expect(await h.evalPage('[window.before, window.subRuns, window.after]')).toEqual([2, 6, 2]);
    const deep = h.states.find((s) => s.stack.length === 2)!;
    expect(deep.stack).toEqual([
      { flowId: 'main', iteration: expect.any(Number), totalIterations: 2, currentStepId: 'm2' },
      { flowId: 'sub', iteration: expect.any(Number), totalIterations: 3, currentStepId: 's1' },
    ]);
    expect(h.text()).toMatch(/\[第1轮 › 第3轮\] 步骤 1 · 等待/);
    expect(h.text()).toContain('进入子流程「子流程」');
    expect(h.states.at(-1)).toMatchObject({ status: 'idle', stack: [{ flowId: 'main' }], stepStatuses: { m2: 'done', s1: 'done' } });
  }, 30_000);

  it('外层规则在子流程运行时也检测：中断子流程，由外层从指定步骤重来；子流程每跑完一轮外层计数清零', async () => {
    const h = await harness({
      flows: [
        {
          id: 'main',
          name: '平台',
          steps: [until('login', '(window.logins = (window.logins || 0) + 1, window.expired = false, true)'), until('lobby', '(window.kicked = false, true)'), call('enter', 'sub')],
          repeat: { mode: 'once', fromStepId: 'lobby' },
          unattended: { enabled: true, checkIntervalMs: 200, retryDelayMs: 0, maxAttempts: 1, rules: [{ id: 'r', name: '登录过期', condition: script('window.expired === true'), restartFromStepId: 'login' }] },
        },
        { id: 'sub', name: '进桌观察', steps: [count('watch', 'rounds'), until('wait', 'window.stop === true || window.roundDone === true', { timeoutMs: 0 }), until('clear', '(window.roundDone = false, true)')], repeat: { mode: 'forever' } },
      ],
    });
    const run = h.runner.start('main');
    await h.waitPage('window.rounds === 1');
    await h.evalPage('window.expired = true');
    await h.waitPage('window.logins === 2');
    // 子流程完整跑完一轮：外层计数清零，再失效一次也不会超过上限（maxAttempts = 1）
    await h.waitPage('window.rounds >= 2');
    await h.evalPage('window.roundDone = true');
    await h.waitPage('window.rounds >= 3');
    await h.evalPage('window.expired = true');
    await h.waitPage('window.logins === 3');
    await h.evalPage('window.stop = true');
    await h.runner.stop();
    await run;
    expect(h.text()).toMatch(/步骤 3 · 调用子流程「进桌观察」 已中断：检测到失效「登录过期」/);
    expect(h.text().match(/从步骤 1 重新执行（第 1\/1 次恢复）/g)).toHaveLength(2);
    expect(h.text()).not.toContain('流程中止');
  }, 30_000);

  it('子流程自己的规则在子流程里恢复；交给上层时调用步骤按失败处理（重试即重新进入子流程）', async () => {
    const h = await harness({
      flows: [
        { id: 'main', name: '平台', steps: [call('enter', 'sub', { onFailure: { policy: 'retry', retries: 1, retryIntervalMs: 0 } })], repeat: { mode: 'once' } },
        {
          id: 'sub',
          name: '进桌观察',
          steps: [until('seat', '(window.seats = (window.seats || 0) + 1, window.kicked = window.home = false, true)'), until('watch', '(window.watches = (window.watches || 0) + 1, window.done === true)', { timeoutMs: 0 })],
          repeat: { mode: 'once', fromStepId: 'watch' },
          unattended: {
            enabled: true,
            checkIntervalMs: 200,
            retryDelayMs: 0,
            maxAttempts: 5,
            rules: [
              { id: 'kick', name: '被移出桌台', condition: script('window.kicked === true'), restartFromStepId: 'seat' },
              { id: 'lost', name: '回到首页', condition: script('window.home === true'), action: 'escalate' },
            ],
          },
        },
      ],
    });
    const run = h.runner.start('main');
    const result = run.then(
      () => '',
      (e: Error) => e.message,
    );
    await h.waitPage('window.seats === 1 && window.watches > 0');
    await h.evalPage('window.kicked = true');
    await h.waitPage('window.seats === 2');
    expect(h.text()).toMatch(/检测到失效「被移出桌台」.*从步骤 1 重新执行/);
    // 交给上层：调用步骤失败，按重试再进一次子流程；再交一次则重试用尽，中止
    await h.evalPage('window.home = true');
    await h.waitPage('window.seats === 3');
    await h.evalPage('window.home = true');
    expect(await result).toMatch(/调用子流程「进桌观察」 失败：失效规则「回到首页」要求交给上层处理/);
    expect(h.text()).toMatch(/失败：失效规则「回到首页」要求交给上层处理，0ms 后第 1\/1 次重试/);
    expect(h.notes.at(-1)).toContain('「平台」已中止');
  }, 30_000);

  it('子流程每轮开始时刷新配置，外层流程同步换成最新版本', async () => {
    const base = {
      flows: [
        { id: 'main', name: '平台', steps: [call('enter', 'sub')], repeat: { mode: 'once' } },
        { id: 'sub', name: '观察', steps: [until('s', '(window.seen = (window.seen || []).concat(window.marker || "旧"), true)')], repeat: { mode: 'times', times: 50, intervalMs: 100 } },
      ],
    };
    const h = await harness(base);
    const run = h.runner.start('main');
    await h.waitPage('(window.seen || []).length >= 2');
    const sub = { ...base.flows[1]!, steps: [until('s', '(window.seen = window.seen.concat("新"), true)'), until('t', 'window.stopNow === true', { timeoutMs: 0 })] };
    h.setConfig(AppConfigSchema.parse({ flows: [base.flows[0], sub] }));
    await h.waitPage('window.seen.includes("新")');
    expect(h.text()).toContain('配置已更新，本轮起使用新配置');
    await h.evalPage('window.stopNow = true');
    await h.runner.stop();
    await run;
  }, 30_000);

  it('循环调用：运行中拦下并按失败处理；停止对整个调用链立即生效', async () => {
    const h = await harness({
      flows: [
        { id: 'a', name: 'A', steps: [call('a1', 'b')] },
        { id: 'b', name: 'B', steps: [call('b1', 'a')] },
        { id: 'w', name: '外', steps: [call('w1', 'x')] },
        { id: 'x', name: '内', steps: [until('x1', 'false', { timeoutMs: 0 })] },
      ],
    });
    await expect(h.runner.start('a')).rejects.toThrow(/「A」已在调用链上/);
    const run = h.runner.start('w');
    await new Promise((r) => setTimeout(r, 500));
    expect(h.states.at(-1)?.stack.map((f) => f.flowId)).toEqual(['w', 'x']);
    await h.runner.stop();
    await run;
    expect(h.text().match(/已停止/g)).toHaveLength(1);
    expect(h.states.at(-1)).toMatchObject({ status: 'idle', stack: [{ flowId: 'w' }] });
  }, 30_000);
});
