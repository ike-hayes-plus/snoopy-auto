/**
 * 共享包端到端（本机 Chrome 无头）：两个“平台”方案引用同一个厂商包——一个直接打开台桌页（入口框架为空），
 * 一个登录后在跨站 iframe 里打开（入口框架为 #vendor-frame）。验证：
 * - 包里的组件定位与绑定、页面脚本注入、网址与脚本条件都按入口框架；
 * - 开奖写入包的数据集，两个方案共用，同一局只留一条；牌靴统计（看完的靴、漏局只记为未知牌）；
 * - 子流程里的弹窗关闭、被移出桌台后重新进桌、数据停滞时交还平台从首页重来、外层的登录过期重新登录。
 */
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { ScriptHost } from '../electron/browser/scripts';
import { launchChrome, type BrowserSession } from '../electron/browser/sessions';
import { DatasetRouter } from '../electron/datasets';
import { loadBuiltins } from '../electron/packs';
import { FlowRunner } from '../electron/runner/flow-runner';
import { RuntimeData } from '../electron/runtime-data';
import type { LogEntry } from '../shared/ipc';
import { composeConfig, datasetOwners } from '../shared/packs';
import { AppConfigSchema, PackSchema, type PackInfo } from '../shared/types';
import { startFixtures, type FixtureServers } from './fixtures/server';
import { vmCompute } from './helpers/compute-vm';

/** 厂商包的页面脚本：把台桌页的推送按约定写入运行数据 table。入口框架不为空时会注入所有框架，所以自己按网址判断 */
const VENDOR_SCRIPT = `
if (!location.pathname.endsWith('/vendor.html')) return;
const table = { history: [], cards: [] };
const newShoe = (shoe) => { if (table.shoe !== shoe) Object.assign(table, { shoe, cards: [], history: [], verified: true }); };
window.onTable = (msg) => {
  if (msg.type === 'tableInfo') {
    newShoe(msg.shoe);
    Object.assign(table, { tableId: msg.tableId, tableName: msg.tableName, seat: msg.seat, roundId: msg.roundId, index: msg.index, partial: msg.partial, status: msg.partial ? 'dealing' : 'betting', result: null, roundCards: [], balance: msg.balance, myBets: null, myNet: null });
  } else if (msg.type === 'newRound') {
    newShoe(msg.shoe);
    Object.assign(table, { roundId: msg.roundId, index: msg.index, status: 'betting', result: null, roundCards: [], partial: false, myBets: null, myNet: null });
  } else if (msg.type === 'betOk') {
    if (msg.roundId !== table.roundId) return;
    Object.assign(table, { myBets: msg.bets, balance: msg.balance });
  } else if (msg.type === 'settle') {
    if (msg.roundId !== table.roundId || table.partial) return;
    Object.assign(table, { status: 'result', result: msg.result, bankerPoint: msg.bankerPoint, playerPair: msg.playerPair, bankerPair: msg.bankerPair, roundCards: msg.cards, myNet: table.myBets ? msg.myNet : null, balance: msg.balance });
    table.cards = [...table.cards, ...msg.cards];
    table.history = [...table.history, msg.result];
  } else return;
  snoopy.set('table', { ...table });
};`;

const data = (path: string, value: string, negate = false) => ({ kind: 'data', key: 'table', path, op: 'equals', value, negate });

const VENDOR = PackSchema.parse({
  id: 'db',
  name: 'DB 多宝',
  requires: ['baccarat'],
  scripts: [{ id: 'ws', name: 'DB 台桌数据', timing: 'beforeLoad', autoInject: true, code: VENDOR_SCRIPT }],
  domComponents: [
    { id: 'enter', name: '进桌', selector: '#enter', binding: { pattern: '/vendor.html' } },
    { id: 'lobby', name: '大厅', selector: '#lobby' },
    { id: 'reminder', name: '提醒', selector: '#reminder' },
    { id: 'close', name: '提醒关闭', selector: '#reminder .close' },
  ],
  popupRules: [{ id: 'remind', name: '不下注提醒', detect: { kind: 'domVisible', componentId: 'reminder' }, close: { kind: 'click', target: { kind: 'dom', componentId: 'close' } } }],
  flows: [
    {
      id: 'watch',
      name: '进桌观察',
      repeat: { mode: 'forever', fromStepId: 'wait-result' },
      steps: [
        { id: 'enter', type: 'click', target: { kind: 'dom', componentId: 'enter' } },
        { id: 'wait-result', type: 'wait', condition: data('status', 'result'), timeoutMs: 0, pollIntervalMs: 50 },
        { id: 'record', type: 'compute', scriptId: 'baccarat:record' },
        { id: 'wait-next', type: 'wait', condition: data('status', 'result', true), timeoutMs: 0, pollIntervalMs: 50 },
      ],
      unattended: {
        enabled: true,
        checkIntervalMs: 200,
        retryDelayMs: 0,
        maxAttempts: 3,
        rules: [
          { id: 'kicked', name: '被移出桌台', condition: { kind: 'domVisible', componentId: 'lobby' }, restartFromStepId: 'enter' },
          { id: 'stalled', name: '数据停滞', condition: { kind: 'script', expression: 'Date.now() - (window.lastMsg || Date.now()) > 1500' }, action: 'escalate' },
        ],
      },
    },
  ],
});

/** 厂商的下注包：投注区与筹码组件（按「百家乐 · 下注」的命名约定），子流程「进桌下注」 */
const VENDOR_BET = PackSchema.parse({
  id: 'db-bet',
  name: 'DB 多宝 · 下注',
  requires: ['db', 'baccarat-bet'],
  domComponents: [
    ...['B', 'P', 'T', 'BP', 'PP'].map((a, i) => ({ id: `area-${a}`, name: ['庄', '闲', '和', '庄对', '闲对'][i], selector: `#areas button[data-a="${a}"]` })),
    ...[10, 100].map((v) => ({ id: `chip-${v}`, name: `筹码${v}`, selector: `#chips button[data-v="${v}"]` })),
  ],
  flows: [
    {
      id: 'bet',
      name: '进桌下注',
      repeat: { mode: 'forever', fromStepId: 'rounds' },
      steps: [
        { id: 'enter', type: 'click', target: { kind: 'dom', componentId: 'db:enter' } },
        { id: 'rounds', type: 'runFlow', flowId: 'baccarat-bet:round' },
      ],
    },
  ],
});

let fx: FixtureServers;
let packs: PackInfo[];
let router: DatasetRouter;
const sessions: BrowserSession[] = [];

beforeAll(async () => {
  fx = await startFixtures();
  const builtin = loadBuiltins().packs.find((p) => p.id === 'baccarat')!;
  packs = [
    { pack: builtin, builtin: true, revision: 0 },
    { pack: VENDOR, builtin: false, revision: 1 },
    { pack: VENDOR_BET, builtin: false, revision: 1 },
    ...loadBuiltins()
      .packs.filter((p) => p.id === 'baccarat-bet')
      .map((pack) => ({ pack, builtin: true, revision: 0 })),
  ];
  router = new DatasetRouter(await mkdtemp(join(tmpdir(), 'snoopy-packs-')));
  // 第 1 靴只有 4 局，看完后接着看到第 2 靴的第 1 局
  const deal = vmCompute({ getData: () => new RuntimeData(), getDatasets: () => null, log: () => undefined });
  const libs = Object.fromEntries(builtin.scripts.filter((s) => s.timing === 'library').map((s) => [s.name, s.code]));
  const shoe = (seed: number) => deal({ script: '发牌', code: `return lib('胜率').dealShoe(8, ${seed});`, libs, data: {}, vars: {}, observing: false }) as Promise<unknown[]>;
  fx.setVendorShoes([
    { shoe: 's1', rounds: (await shoe(3)).slice(0, 4) },
    { shoe: 's2', rounds: await shoe(4) },
  ]);
}, 60_000);

afterEach(async () => {
  await Promise.all(sessions.splice(0).map((s) => s.close()));
});

afterAll(() => fx?.close());

async function platform(schemeId: string, input: unknown) {
  const comp = composeConfig(AppConfigSchema.parse(input), packs);
  expect(comp.issues).toEqual([]);
  router.setRouting({ schemeId, owners: datasetOwners(comp.packs), packNames: new Map(comp.packs.map((u) => [u.pack.id, u.pack.name])) });
  const session = await launchChrome(comp.config.browser, { headless: true });
  sessions.push(session);
  const logs: LogEntry[] = [];
  const push = (level: LogEntry['level'], message: string) => logs.push({ time: Date.now(), level, message });
  const runtime = new RuntimeData();
  const host = await ScriptHost.attach(session.page, push, runtime, () => router);
  await host.syncAuto(comp.config.scripts);
  const compute = vmCompute({ getData: () => runtime, getDatasets: () => router, log: push }, '甲');
  const runner = new FlowRunner({
    getSession: () => session,
    getScriptHost: () => host,
    getConfig: () => comp.config,
    getData: () => runtime,
    compute: (job) => compute(job),
    screenshotDir: await mkdtemp(join(tmpdir(), 'snoopy-shot-')),
    onLog: (e) => logs.push(e),
    onState: () => undefined,
  });
  const text = () => logs.map((l) => `${l.level} ${l.message}`).join('\n');
  const until = async (what: string, ok: () => boolean | Promise<boolean>, ms = 15_000) => {
    const end = Date.now() + ms;
    while (!(await ok())) {
      if (Date.now() > end) throw new Error(`等待超时：${what}\n${text()}`);
      await new Promise((r) => setTimeout(r, 100));
    }
  };
  const frame = () => session.page.frames().find((f) => new URL(f.url()).pathname === '/vendor.html')!;
  return { runner, session, text, until, frame, runtime };
}

const draws = () => router.rows('开奖', 1000);
const BASE = { browser: { pageMode: 'web' }, popup: { autoClose: true }, variables: [{ id: 'h', name: 'host', value: '' }] };

describe('两个平台引用同一个厂商包', () => {
  it('顶层平台：记录开奖与牌靴统计，弹窗关闭、被移出后重新进桌、数据停滞时交还平台从首页重来', async () => {
    const p = await platform('a', {
      ...BASE,
      variables: [{ id: 'h', name: 'host', value: fx.host }],
      packs: [{ id: 'baccarat' }, { id: 'db', framePath: [] }],
      flows: [
        {
          id: 'main',
          name: '平台 A',
          repeat: { mode: 'forever' },
          steps: [
            { id: 'open', type: 'navigate', url: '{{host}}/vendor.html' },
            { id: 'watch', type: 'runFlow', flowId: 'db:watch', onFailure: { policy: 'skip' } },
          ],
        },
      ],
    });
    const run = p.runner.start('main');

    // 看完第 1 靴（从第 1 局起每局都看到），接着看到第 2 靴第 1 局：第 1 靴可用于切牌深度
    await p.until('第 2 靴第 1 局', () => draws().some((r) => r.id === 'T1:s2-1'));
    expect(draws().slice(0, 5).map((r) => [r.id, r.src])).toEqual(['T1:s1-1', 'T1:s1-2', 'T1:s1-3', 'T1:s1-4', 'T1:s2-1'].map((id) => [id, 'a']));
    expect(router.get('牌靴', 'T1:s1')?.row).toMatchObject({ rounds: 4, missed: 0, complete: true, ended: true, usable: true, bad: 0 });
    expect(p.runtime.get('百家乐')?.value).toMatchObject({ 桌: '1 号桌', 靴: 's2', 局: 1, 校验: true, 期望: { 庄对: expect.any(Number) } });

    // 不下注提醒：按包里的弹窗规则关闭
    await p.frame().evaluate('window.remind()');
    await p.until('关闭提醒', () => p.text().includes('已关闭弹窗「不下注提醒」'));

    // 被移出桌台：子流程从“进桌”重来；漏掉的局只记为跳过，牌面校验照样通过
    const before = draws().length;
    await p.frame().evaluate('window.kick()');
    await p.until('重新进桌', () => /检测到失效「被移出桌台」.*从步骤 1 重新执行/.test(p.text()));
    await new Promise((r) => setTimeout(r, 1500));
    await p.until('进桌后继续记录', () => draws().length > before + 1);
    const s2 = router.get('牌靴', 'T1:s2')!.row;
    expect(s2.bad).toBe(0);
    expect(s2.complete).toBe(false);
    expect((s2.missed as number) + (s2.partial as number)).toBeGreaterThan(0);

    // 数据停滞：子流程交还平台，调用步骤按失败处理（跳过），外层下一轮从打开首页重来；重开页面后同一靴的局不重复记录
    await p.frame().evaluate('window.stall(true)');
    await p.until('交还平台', () => p.text().includes('失效规则「数据停滞」要求交给上层处理'));
    await p.until('从首页重来、再次进入子流程', () => (p.text().match(/进入子流程「进桌观察」/g) ?? []).length >= 2);
    const runs = () => (p.text().match(/计算脚本「开奖记录」/g) ?? []).length;
    const n = runs();
    await p.until('重开后继续记录', () => runs() > n);
    const ids = draws().map((r) => r.id);
    expect(new Set(ids).size).toBe(ids.length);

    await p.runner.stop();
    await run;
  }, 90_000);

  it('iframe 里的平台：包里的组件、绑定、脚本、条件都在入口框架里；与顶层平台共用开奖数据；登录过期时外层重新登录', async () => {
    const seenByA = new Set(draws().map((r) => r.id));
    const p = await platform('b', {
      ...BASE,
      variables: [{ id: 'h', name: 'host', value: fx.host }],
      packs: [{ id: 'baccarat' }, { id: 'db', framePath: ['#vendor-frame'] }],
      domComponents: [
        { id: 'login', name: '登录表单', selector: '#login' },
        { id: 'user', name: '用户名', selector: '#user' },
        { id: 'go', name: '登录', selector: '#go' },
      ],
      flows: [
        {
          id: 'main',
          name: '平台 B',
          repeat: { mode: 'once', fromStepId: 'watch' },
          steps: [
            { id: 'open', type: 'navigate', url: '{{host}}/platform.html' },
            { id: 'user', type: 'input', componentId: 'user', value: 'u1' },
            { id: 'go', type: 'click', target: { kind: 'dom', componentId: 'go' } },
            { id: 'watch', type: 'runFlow', flowId: 'db:watch' },
          ],
          unattended: {
            enabled: true,
            checkIntervalMs: 200,
            retryDelayMs: 0,
            maxAttempts: 2,
            rules: [{ id: 'expired', name: '登录过期', condition: { kind: 'domVisible', componentId: 'login' }, restartFromStepId: 'user' }],
          },
        },
      ],
    });
    const run = p.runner.start('main');
    await p.until('B 记录了新的局', () => draws().some((r) => r.src === 'b'));
    // 包的页面脚本只在 iframe 里生效；顶层平台页没有
    expect(await p.session.page.evaluate('typeof window.onTable')).toBe('undefined');
    expect(await p.frame().evaluate('typeof window.onTable')).toBe('function');
    // 同一局只留一条：A 记过的局 B 不再写
    const rows = draws();
    expect(new Set(rows.map((r) => r.id)).size).toBe(rows.length);
    expect(rows.filter((r) => r.src === 'b').every((r) => !seenByA.has(r.id))).toBe(true);
    expect(p.text()).not.toMatch(/不在绑定页|未就绪/);

    // 登录过期：外层规则在子流程运行时检测到，从输入用户名重来，重新进桌后继续记录
    await p.session.page.evaluate('window.expire()');
    await p.until('重新登录', () => /检测到失效「登录过期」.*从步骤 2 重新执行/.test(p.text()));
    const count = draws().filter((r) => r.src === 'b').length;
    await p.until('重新登录后继续记录', () => draws().filter((r) => r.src === 'b').length > count);
    expect(p.text()).not.toContain('流程中止');

    await p.runner.stop();
    await run;
  }, 90_000);
});

describe('下注', () => {
  const scheme = (observeMode: boolean) => ({
    ...BASE,
    observeMode,
    variables: [
      { id: 'h', name: 'host', value: fx.host },
      // 返水 2%：庄的期望总是为正，每局都有价值注（凯利、半凯利、专用本金 10000 → 约 43，按筹码往下取为 40）
      { id: 'r', name: '返水', value: '2' },
      { id: 'a', name: '按期望·投注区', value: '庄' },
      { id: 'c', name: '筹码面额', value: '10,100' },
      { id: 't', name: '最短倒计时', value: '0' },
    ],
    packs: [{ id: 'baccarat' }, { id: 'baccarat-bet' }, { id: 'db', framePath: [] }, { id: 'db-bet', framePath: [] }],
    flows: [
      {
        id: 'main',
        name: '平台',
        repeat: { mode: 'once', fromStepId: 'bet' },
        steps: [
          { id: 'open', type: 'navigate', url: '{{host}}/vendor.html?half=2500' },
          { id: 'bet', type: 'runFlow', flowId: 'db-bet:bet' },
        ],
      },
    ],
  });
  const rows = (mode: string) => router.rows('投注', 1000).map((r) => r.row as Record<string, unknown>).filter((r) => r.mode === mode);

  it('实盘：点筹码和投注区下注，平台确认并结算，平台盈亏与计算盈亏一致；没有确认时风控暂停，解除后接着下', async () => {
    const p = await platform('c', scheme(false));
    const run = p.runner.start('main');
    await p.until('结算两局', () => rows('实盘').filter((r) => r.result).length >= 2, 30_000);
    for (const r of rows('实盘').filter((r) => r.result)) {
      expect(r).toMatchObject({ confirmed: true, amount: 40, bets: [{ area: 'B', amount: 40 }], platformBets: { B: 40 } });
      expect(r.platformNet).toBe(r.net);
    }
    const placed = (await p.frame().evaluate('window.placed')) as { area: string; chip: number; betting: boolean }[];
    expect(placed.every((x) => x.area === 'B' && x.chip === 10 && x.betting)).toBe(true);
    expect(p.runtime.get('下注成绩')?.value).toMatchObject({ 实盘: { 未确认: 0 } });

    // 平台不确认：风控暂停（等人工处理），面板上解除后接着下
    await p.frame().evaluate('window.rejectBets = true');
    await p.until('风控暂停', () => p.runner.getState().status === 'paused', 30_000);
    expect(p.runtime.get('风控')?.value).toMatchObject({ 暂停: true, 原因: expect.stringMatching(/没有得到平台确认/) });
    expect(p.text()).toMatch(/风控暂停（查清原因后在面板上解除）/);
    await p.frame().evaluate('window.rejectBets = false');
    const before = new Set(rows('实盘').map((r) => r.round));
    p.runtime.set('风控', { 暂停: false });
    await p.until('解除后接着下', () => rows('实盘').some((r) => !before.has(r.round) && r.confirmed === true), 30_000);
    expect(p.runner.getState().status).toBe('running');

    await p.runner.stop();
    await run;
  }, 120_000);

  it('纸面（观察模式）：照常决策、记录、结算，但不点击', async () => {
    const p = await platform('d', scheme(true));
    const run = p.runner.start('main');
    await p.until('纸面结算一局', () => rows('纸面').some((r) => r.result), 30_000);
    expect(await p.frame().evaluate('window.placed.length')).toBe(0);
    expect(rows('纸面').find((r) => r.result)).toMatchObject({ amount: 40, net: expect.any(Number) });
    expect(rows('纸面').find((r) => r.result)?.confirmed).toBeUndefined();
    expect(p.text()).toMatch(/满足执行要求但未执行/);
    await p.runner.stop();
    await run;
  }, 60_000);
});
