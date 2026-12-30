/**
 * 无人值守端到端（本机 Chrome 无头）：循环起点、失效检测与恢复、不限时等待、空闲告警、滚动、会话保持。
 */
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { LogEntry, RunnerState } from '../shared/ipc';
import { AppConfigSchema, KEEP_ALIVE_DATA_KEY, type AppConfig } from '../shared/types';
import { launchChrome, type BrowserSession } from '../core/browser/sessions';
import { KeepAliveTimer } from '../core/keep-alive';
import { FlowRunner } from '../core/runner/flow-runner';
import { RuntimeData } from '../core/runtime-data';
import { resolveAccount, variablesFor } from '../shared/variables';
import { startFixtures, type FixtureServers } from './fixtures/server';

let fx: FixtureServers;
beforeAll(async () => {
  fx = await startFixtures();
});
afterAll(() => fx.close());

const script = (expression: string) => ({ kind: 'script' as const, expression });
const until = (expression: string, extra: Record<string, unknown> = {}) => ({ type: 'wait', condition: script(expression), pollIntervalMs: 50, ...extra });

async function harness(input: unknown, compute?: (data: RuntimeData) => void) {
  const config: AppConfig = AppConfigSchema.parse(input);
  const session: BrowserSession = await launchChrome(config.browser, { headless: true });
  const logs: LogEntry[] = [];
  const states: RunnerState[] = [];
  const notes: string[] = [];
  const data = new RuntimeData();
  const runner = new FlowRunner({
    getSession: () => session,
    getConfig: () => config,
    getData: () => data,
    screenshotDir: await mkdtemp(join(tmpdir(), 'test-shot-')),
    onLog: (e) => logs.push(e),
    onState: (s) => states.push(s),
    notify: (title, body) => notes.push(`${title}｜${body}`),
    ...(compute && { compute: async () => compute(data) }),
  });
  return { config, session, runner, logs, states, notes, data, text: () => logs.map((l) => `${l.level} ${l.message}`).join('\n') };
}

const until$ = async (fn: () => Promise<boolean>, ms = 5000) => {
  const end = Date.now() + ms;
  while (!(await fn())) {
    if (Date.now() > end) throw new Error('等待超时');
    await new Promise((r) => setTimeout(r, 50));
  }
};

describe('循环起点', () => {
  it('第一轮执行全部步骤，之后各轮从起点开始', async () => {
    const h = await harness({
      flows: [
        {
          id: 'f',
          steps: [
            { id: 'open', type: 'navigate', url: `${fx.host}/index.html` },
            { id: 'login', ...until('(window.logins = (window.logins || 0) + 1) > 0') },
            { id: 'bet', ...until('(window.bets = (window.bets || 0) + 1) > 0') },
          ],
          repeat: { mode: 'times', times: 3, intervalMs: 0, fromStepId: 'bet' },
        },
      ],
    });
    try {
      await h.runner.start('f');
      expect(await h.session.page.evaluate('[window.logins, window.bets]')).toEqual([1, 3]);
      expect(h.text()).toContain('本轮开始（从步骤 3 起）');
      // 后续轮次中起点之前的步骤显示为已跳过
      expect(h.states.at(-1)?.stepStatuses).toMatchObject({ open: 'skipped', login: 'skipped', bet: 'done' });
    } finally {
      await h.session.close();
    }
  }, 30_000);
});

describe('失效检测与恢复', () => {
  const flow = (unattended: Record<string, unknown>) => ({
    id: 'f',
    name: '值守',
    steps: [
      { id: 'login', ...until('(window.expired = false, window.logins = (window.logins || 0) + 1) > 0') },
      // 不限时等待：失效检测需要能中断它
      { id: 'loop', ...until('window.done === true', { timeoutMs: 0 }) },
    ],
    repeat: { mode: 'once', fromStepId: 'loop' },
    unattended: {
      enabled: true,
      checkIntervalMs: 200,
      retryDelayMs: 0,
      rules: [{ id: 'r', name: '会话过期', condition: script('window.expired === true'), restartFromStepId: 'login' }],
      ...unattended,
    },
  });

  it('不限时等待期间检测到失效 → 中断并从指定步骤恢复；恢复后继续等待', async () => {
    const h = await harness({ flows: [flow({ idleAlertMs: 300, idleAlertDataKey: 'msg' })] });
    try {
      await h.session.page.goto(`${fx.host}/index.html`);
      h.data.set('msg', { phase: 'shuffle' });
      const run = h.runner.start('f');
      await until$(() => h.session.page.evaluate('window.logins === 1'));
      await h.session.page.evaluate('window.expired = true');
      await until$(() => h.session.page.evaluate('window.logins === 2'));
      // 恢复后的检测看到的是恢复后的状态，不会再次触发
      await new Promise((r) => setTimeout(r, 600));
      await h.session.page.evaluate('window.done = true');
      await run;
      expect(await h.session.page.evaluate('window.logins')).toBe(2);
      expect(h.text()).toMatch(/检测到失效「会话过期」.*从步骤 1 重新执行（第 1\/3 次恢复）/);
      expect(h.text()).toMatch(/本轮已持续 .* 仍未结束.*msg：\{"phase":"shuffle"\}/);
      expect(h.notes.some((n) => n.includes('检测到失效'))).toBe(true);
      expect(h.notes.some((n) => n.includes('长时间未完成'))).toBe(true);
      expect(h.states.at(-1)).toMatchObject({ status: 'idle', error: undefined, stepStatuses: { login: 'done', loop: 'done' } });
    } finally {
      await h.session.close();
    }
  }, 30_000);

  it('持续失效时连续恢复超过上限则中止并通知', async () => {
    const h = await harness({ flows: [flow({ maxAttempts: 2, rules: [{ id: 'r', name: '一直失效', condition: script('true'), restartFromStepId: 'login' }] })] });
    try {
      await h.session.page.goto(`${fx.host}/index.html`);
      await expect(h.runner.start('f')).rejects.toThrow(/已连续恢复 2 次仍未恢复正常/);
      expect(await h.session.page.evaluate('window.logins')).toBe(3);
      expect(h.notes.at(-1)).toMatch(/已中止/);
    } finally {
      await h.session.close();
    }
  }, 30_000);

  it('循环起点之前的步骤不检测（登录前本就是“未登录”）', async () => {
    const h = await harness({
      flows: [
        {
          ...flow({ rules: [{ id: 'r', name: '未登录', condition: script('!window.loggedIn'), restartFromStepId: '' }] }),
          steps: [
            { id: 'pre', ...until('(window.pre = (window.pre || 0) + 1) > 0') },
            { id: 'login', ...until('(window.loggedIn = true)') },
            { id: 'loop', ...until('true') },
          ],
        },
      ],
    });
    try {
      await h.session.page.goto(`${fx.host}/index.html`);
      await h.runner.start('f');
      expect(await h.session.page.evaluate('window.pre')).toBe(1);
      expect(h.text()).not.toContain('检测到失效');
    } finally {
      await h.session.close();
    }
  }, 30_000);
});

describe('等人工处理', () => {
  // 登录（循环起点之前）期间弹出验证码；规则条件为验证码在页面上
  const flow = (rule: Record<string, unknown> = {}) => ({
    id: 'f',
    name: '值守',
    steps: [
      { id: 'login', ...until('(window.logins = (window.logins || 0) + 1, window.loggedIn === true)', { timeoutMs: 0 }) },
      { id: 'loop', ...until('(window.loops = (window.loops || 0) + 1) > 0') },
    ],
    repeat: { mode: 'once', fromStepId: 'loop' },
    unattended: {
      enabled: true,
      checkIntervalMs: 200,
      retryDelayMs: 0,
      rules: [{ id: 'r', name: '滑块验证', condition: script('window.captcha === true'), action: 'human', ...rule }],
    },
  });
  const paused = (h: Awaited<ReturnType<typeof harness>>) => until$(async () => h.states.at(-1)?.status === 'paused');

  it('循环起点之前也检测：暂停并通知，处理完（条件不再成立）后从被中断的步骤自动继续', async () => {
    const h = await harness({ flows: [flow()] });
    try {
      await h.session.page.goto(`${fx.host}/index.html`);
      const run = h.runner.start('f');
      await until$(() => h.session.page.evaluate('window.logins > 0'));
      await h.session.page.evaluate('window.captcha = true');
      await paused(h);
      expect(h.states.at(-1)?.error).toMatch(/滑块验证.*等待人工处理/);
      expect(h.notes.some((n) => n.includes('等待人工处理'))).toBe(true);
      // 人还在处理：即使登录条件已满足也不往下走
      await h.session.page.evaluate('window.loggedIn = true');
      await new Promise((r) => setTimeout(r, 600));
      expect(h.states.at(-1)?.status).toBe('paused');
      expect(await h.session.page.evaluate('window.loops')).toBeUndefined();
      await h.session.page.evaluate('window.captcha = false');
      await run;
      expect(await h.session.page.evaluate('window.loops')).toBe(1);
      expect(h.text()).toContain('「滑块验证」已解除，继续执行');
      expect(h.text()).not.toContain('次恢复');
      expect(h.states.at(-1)).toMatchObject({ status: 'idle', error: undefined, stepStatuses: { login: 'done', loop: 'done' } });
    } finally {
      await h.session.close();
    }
  }, 30_000);

  it('点「继续」立即继续；条件仍成立会再次暂停；超时按设置中止', async () => {
    const h = await harness({ flows: [flow({ humanWaitMs: 1000, onHumanTimeout: 'abort' })] });
    try {
      await h.session.page.goto(`${fx.host}/index.html`);
      await h.session.page.evaluate('window.captcha = true');
      const run = h.runner.start('f');
      const done = run.then(
        () => '',
        (e: Error) => e.message,
      );
      await paused(h);
      h.runner.resume();
      await until$(async () => h.text().includes('人工处理后继续执行'));
      expect(await done).toMatch(/「滑块验证」等待人工处理超时/);
      expect(h.text()).toMatch(/等待人工处理已超过 1 秒/);
      expect(h.text().match(/已暂停等待人工处理/g)?.length).toBe(2);
    } finally {
      await h.session.close();
    }
  }, 30_000);

  it('点「继续」时先运行指定的脚本清掉状态，不会马上又暂停；暂停时写明原因', async () => {
    const script = { id: 'clear', name: '清掉', timing: 'compute', code: 'return 1' };
    const h = await harness({ scripts: [script], flows: [flow({ condition: { kind: 'data', key: '检查', path: '停', op: 'equals', value: 'true' }, reasonData: '检查.原因', resumeScriptId: 'clear' })] }, (data) => data.set('检查', { 停: false }));
    try {
      await h.session.page.goto(`${fx.host}/index.html`);
      h.data.set('检查', { 停: true, 原因: '库存不够' });
      const run = h.runner.start('f');
      await paused(h);
      expect(h.states.at(-1)?.error).toContain('「滑块验证」：库存不够');
      await h.session.page.evaluate('window.loggedIn = true');
      h.runner.resume();
      await run;
      expect(h.text().match(/已暂停等待人工处理/g)?.length).toBe(1);
    } finally {
      await h.session.close();
    }
  }, 30_000);

  it('超时后按“重新执行”从指定步骤恢复；等待中可停止', async () => {
    const h = await harness({ flows: [flow({ humanWaitMs: 300, onHumanTimeout: 'restart', restartFromStepId: 'login' })] });
    try {
      await h.session.page.goto(`${fx.host}/index.html`);
      await h.session.page.evaluate('window.captcha = true');
      const run = h.runner.start('f');
      await until$(async () => /从步骤 1 重新执行（第 1\/3 次恢复）/.test(h.text()));
      await paused(h);
      await h.runner.stop();
      await run;
      expect(h.text()).toContain('已停止');
      expect(h.states.at(-1)?.status).toBe('idle');
    } finally {
      await h.session.close();
    }
  }, 30_000);
});

describe('滚动', () => {
  // 拟人滚动（反检测）要先把滚到屏幕外的容器滚进来，页面位置会变；手势的距离有误差，机器慢时有十来像素
  it.each<[boolean, [number, number]]>([
    [false, [1600, 120]],
    [true, [0, 120]],
  ])('滚动页面直到条件成立；滚动指定容器（反检测 %s）', async (antiDetect, position) => {
    const h = await harness({
      browser: { antiDetect },
      domComponents: [{ id: 'box', name: '列表', selector: '#box' }],
      flows: [
        {
          id: 'f',
          steps: [
            { id: 'page', type: 'scroll', distance: 400, intervalMs: 50, until: script('window.scrollY >= 1500'), maxTimes: 10 },
            { id: 'box', type: 'scroll', containerId: 'box', distance: 120 },
          ],
        },
        { id: 'never', steps: [{ id: 'x', type: 'scroll', distance: 10, intervalMs: 0, until: script('false'), maxTimes: 2 }] },
      ],
    });
    try {
      await h.session.page.setContent('<div id="box" style="height:100px;overflow:auto"><div style="height:1000px"></div></div><div style="height:5000px"></div>');
      await h.runner.start('f');
      const [y, top] = (await h.session.page.evaluate('[window.scrollY, document.getElementById("box").scrollTop]')) as [number, number];
      expect(y).toBe(position[0]);
      expect(Math.abs(top - position[1])).toBeLessThanOrEqual(antiDetect ? 15 : 0);
      expect(h.text()).toMatch(antiDetect ? /滚动了 [45] 次/ : /滚动了 4 次/); // 拟人滚动有动画，机器慢时检查得早，会多滚一次
      await expect(h.runner.start('never')).rejects.toThrow(/滚动 2 次后条件仍未满足/);
    } finally {
      await h.session.close();
    }
  }, 30_000);
});

describe('会话保持', () => {
  it('请求成功 / 失败写入运行数据，失败记警告，恢复后提示', async () => {
    let url = `${fx.host}/index.html`;
    const config = () => AppConfigSchema.parse({ keepAlive: { enabled: true, action: 'request', url } });
    const session = await launchChrome(config().browser, { headless: true });
    const data = new RuntimeData();
    const logs: string[] = [];
    const timer = new KeepAliveTimer({
      getConfig: config,
      getPage: () => session.page,
      getScripts: () => null,
      getData: () => data,
      log: (level, message) => logs.push(`${level} ${message}`),
    });
    try {
      await session.page.goto(`${fx.host}/index.html`);
      expect(await timer.tick()).toMatchObject({ ok: true, status: 200 });
      url = '/missing';
      expect(await timer.tick()).toMatchObject({ ok: false, status: 404, error: 'HTTP 404' });
      expect(data.get(KEEP_ALIVE_DATA_KEY)?.value).toMatchObject({ ok: false, status: 404 });
      url = '/index.html';
      await timer.tick();
      expect(logs).toEqual(['warn 会话保持失败：HTTP 404', 'info 会话保持已恢复正常']);
    } finally {
      timer.stop();
      await session.close();
    }
  }, 30_000);
});

describe('自动换号', () => {
  /** 模拟控制器：当前账号与按账号覆盖变量后的配置 */
  async function accountHarness(autoSwitchAccount: boolean) {
    const base = AppConfigSchema.parse({
      variables: [{ id: 'u', name: '账号', value: 'default' }],
      accounts: [
        { id: 'a', name: '甲', values: { u: 'ua' } },
        { id: 'x', name: '停用', enabled: false, values: { u: 'ux' } },
        { id: 'b', name: '乙', values: { u: 'ub' } },
      ],
      flows: [
        {
          id: 'f',
          steps: [
            { id: 'login', type: 'navigate', url: `${fx.host}/index.html#{{账号}}` },
            { id: 'seen', ...until('(window.broke = false, window.seen = (window.seen || []).concat(location.hash.slice(1)), true)') },
            { id: 'loop', ...until('window.done === true', { timeoutMs: 0 }) },
          ],
          repeat: { mode: 'once', fromStepId: 'loop' },
          unattended: {
            enabled: true,
            autoSwitchAccount,
            checkIntervalMs: 200,
            retryDelayMs: 0,
            rules: [{ id: 'r', name: '余额不足', condition: script('window.broke === true'), action: 'nextAccount' }],
          },
        },
      ],
    });
    let current = 'a';
    let cached: { id: string; cfg: AppConfig } | null = null;
    const switched: string[] = [];
    const session = await launchChrome(base.browser, { headless: true });
    const logs: LogEntry[] = [];
    const notes: string[] = [];
    const runner = new FlowRunner({
      getSession: () => session,
      getConfig: () => {
        if (cached?.id !== current) cached = { id: current, cfg: { ...base, variables: variablesFor(base.variables, resolveAccount(base.accounts, current)) } };
        return cached.cfg;
      },
      getAccountId: () => current,
      switchAccount: async (id) => {
        switched.push(id);
        current = id;
      },
      screenshotDir: await mkdtemp(join(tmpdir(), 'test-shot-')),
      onLog: (e) => logs.push(e),
      onState: () => undefined,
      notify: (title, body) => notes.push(`${title}｜${body}`),
    });
    // 跳转期间执行上下文会被销毁，轮询时视为还没有记录
    const seen = () => (session.page.evaluate('window.seen ?? []') as Promise<string[]>).catch(() => [] as string[]);
    return { session, runner, switched, notes, seen, text: () => logs.map((l) => `${l.level} ${l.message}`).join('\n') };
  }

  it('命中换号规则：当前账号标记用尽，跳过停用账号换下一个，按新账号的变量重新登录；全部用尽则中止', async () => {
    const h = await accountHarness(true);
    try {
      const run = h.runner.start('f');
      await until$(async () => (await h.seen()).length === 1);
      await h.session.page.evaluate('window.broke = true');
      await until$(async () => (await h.seen()).length === 2);
      expect(await h.seen()).toEqual(['ua', 'ub']);
      expect(h.switched).toEqual(['b']);
      expect(h.text()).toContain('账号「甲」已用尽，换到账号「乙」，从步骤 1 重新执行');
      await h.session.page.evaluate('window.broke = true');
      await expect(run).rejects.toThrow(/2 个账号均已用尽/);
      expect(h.notes.some((n) => n.includes('自动换号'))).toBe(true);
    } finally {
      await h.session.close();
    }
  }, 30_000);

  it('未开启“允许自动换号”（默认）时按重新执行处理并提示', async () => {
    const h = await accountHarness(false);
    try {
      const run = h.runner.start('f');
      await until$(async () => (await h.seen()).length === 1);
      await h.session.page.evaluate('window.broke = true');
      await until$(async () => (await h.seen()).length === 2);
      await h.session.page.evaluate('window.done = true');
      await run;
      expect(await h.seen()).toEqual(['ua', 'ua']);
      expect(h.switched).toEqual([]);
      expect(h.text()).toContain('未开启“允许自动换号”，按重新执行处理');
    } finally {
      await h.session.close();
    }
  }, 30_000);
});
