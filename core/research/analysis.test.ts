import { EventEmitter } from 'node:events';
import { afterEach, expect, it, vi } from 'vitest';
import type { RunStatus } from '../../shared/ipc';
import { ResearchSchema, type ResearchState } from '../../shared/research';
import type { DomComponent, UserScript } from '../../shared/types';
import { Analysis, type ResearchPlan } from './analysis';
import { ResearchStore } from './store';

const script = (name: string) => ({ name }) as UserScript;
const cleanups: (() => Promise<unknown>)[] = [];
afterEach(async () => {
  for (const f of cleanups.splice(0)) await f();
});

/** 假的主页面、隐藏页面与流程：运行流程 arriveMs 后主页面进去；kicks 为真时隐藏页面一打开主页面就失效 */
function setup(opts: { silentMs?: number; arriveMs?: number; intervalMs?: number; kicks?: boolean; details?: boolean; renewMs?: number } = {}) {
  const w = { in: false, dead: false, sideOk: true, status: 'idle' as RunStatus, starts: 0, stops: 0, sweeps: 0, opened: [] as string[], closed: 0, forced: [] as boolean[], logs: [] as string[], states: [] as ResearchState[], version: '1', panel: '' as '' | 'main' | 'side', clicks: 0, hidden: 0, wanted: true, seen: [] as unknown[], problem: '', table: false };
  const store = new ResearchStore(':memory:', ['r', 'cards']);
  const spec = ResearchSchema.parse({ store: 'x', vendor: 'V', messages: '"hall', feed: '走势', fields: ['r', 'cards'], renewMs: opts.renewMs, intervalMs: opts.intervalMs ?? 1000, silentMs: opts.silentMs ?? 60_000 });
  const plan = (): ResearchPlan => ({ spec, parse: script('parse'), link: script('link'), ready: script('ready'), sweep: script('sweep'), details: opts.details && w.wanted ? { read: script('read'), readSide: script('read'), open: { name: 'open' } as DomComponent } : null, score: script('score'), vars: { 规则: 'a' }, version: w.version });
  /** 细节面板只能开一份：看到的条目各给一次 */
  const panel = async (at: 'main' | 'side') => ({ on: w.panel === at, problem: w.panel === at ? w.problem : '', list: w.panel === at ? w.seen.splice(0) : [] });
  let endFlow = () => undefined as void;
  let ws = new EventEmitter();
  const analysis: Analysis = new Analysis(
    {
      plan,
      store: () => store,
      main: () => ({ run: async (s) => (s.name === 'read' ? panel('main') : w.dead ? { url: '', dead: true, reason: '已在别处打开' } : { url: w.in ? 'http://x.test/hall' : '', busy: w.table }), leave: async () => void (w.in = w.dead = false) }),
      openBrowser: async () => undefined,
      openSide: async () => {
        let closed = false;
        const listen = (page: EventEmitter) => {
          const next = new EventEmitter();
          if (page.emit('websocket', next)) ws = next; // 只有收集用的页面有人听
        };
        const page = Object.assign(new EventEmitter(), { isClosed: () => closed, evaluate: async () => void w.hidden++, goto: async (url: string) => (w.opened.push(url), listen(page), void (opts.kicks && (w.dead = true))) });
        return { page: page as never, click: async () => void (w.clicks++, (w.panel = 'side')), run: async (s) => (s.name === 'read' ? panel('side') : s.name === 'ready' ? { ok: w.sideOk, reason: '会话已过期' } : (w.sweeps++, { names: { a: '甲' } })), close: async () => void (closed ||= !!++w.closed) };
      },
      compute: async (s, data: any) =>
        s.name === 'parse'
          ? { list: data.messages.map((m: any) => ({ code: 'a', seq: [...JSON.parse(m.text).hall].map((c) => [c]), live: true })) }
          : data.series.map((x: any) => ({ id: x.id, scores: [['跟', x.items.length, 1, 0, 50, 5, -1]] })),
      runner: {
        status: () => w.status,
        start: () => {
          w.starts++;
          w.status = 'running';
          w.forced.push(analysis.forceObserve);
          const timer = setTimeout(() => void (w.in = w.sideOk = true), opts.arriveMs ?? 300);
          return new Promise<void>((resolve) => {
            endFlow = () => (clearTimeout(timer), (w.status = 'idle'), resolve());
          });
        },
        stop: async () => (w.stops++, endFlow()),
      },
      log: (_l, m) => void w.logs.push(m),
      onState: (s) => void w.states.push(s),
    },
    500,
    500,
    300,
    50,
  );
  cleanups.push(() => analysis.stop());
  return { w, store, analysis, say: (hall: string) => ws.emit('framereceived', { payload: JSON.stringify({ hall }) }), endFlow: () => endFlow() };
}
const until = (f: () => unknown) => vi.waitFor(() => expect(f()).toBeTruthy(), { timeout: 8000, interval: 20 });
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

it('用流程进去，一进去就停；隐藏页面收消息、走页面、评分；关掉后页面也关', async () => {
  const { w, store, analysis, say } = setup();
  analysis.start();
  await until(() => w.sweeps);
  expect(w).toMatchObject({ starts: 1, stops: 1, status: 'idle', forced: [true], opened: ['http://x.test/hall'] });
  expect(analysis.forceObserve).toBe(false);
  say('BP');
  say('BPT');
  await until(() => store.totals('V').items === 3);
  await until(() => store.report({ since: null, vendor: '', source: '', kind: '', part: 'all' }).rows[0]?.acted === 3);
  expect(analysis.view()).toMatchObject({ on: true, phase: 'collecting', vendor: 'V', sources: 1, series: 1, items: 3 });
  await analysis.stop();
  expect(w.closed).toBe(1);
  expect(w.states.at(-1)).toMatchObject({ on: false, phase: 'off' });
  say('BPTT');
  await pause(700);
  expect(store.totals('V').items).toBe(3);
});

it('主页面已经进去、流程在跑：直接打开隐藏页面，不另起流程；用户运行流程时接着收', async () => {
  const { w, store, analysis, say } = setup();
  Object.assign(w, { in: true, status: 'running' });
  analysis.start();
  await until(() => w.sweeps);
  expect(w).toMatchObject({ starts: 0, stops: 0, opened: ['http://x.test/hall'] });
  expect(analysis.forceObserve).toBe(false);
  w.status = 'idle';
  await analysis.yieldToUser();
  w.status = 'running';
  w.in = false; // 流程离开了页面，隐藏页面还在
  say('BP');
  await until(() => store.totals('V').items === 2);
  await until(() => w.sweeps >= 3);
  expect(w).toMatchObject({ starts: 0, stops: 0, closed: 0 });
});

it('流程在跑但还没进去：等它进去', async () => {
  const { w, analysis } = setup();
  w.status = 'paused';
  analysis.start();
  await until(() => analysis.view().phase === 'waiting');
  expect(w).toMatchObject({ starts: 0, opened: [] });
  w.in = true;
  await until(() => w.sweeps);
  expect(w.starts).toBe(0);
});

it('收集页面一打开，流程的页面就被顶掉：关掉收集页面，流程结束前不再试', async () => {
  const { w, analysis } = setup({ kicks: true });
  Object.assign(w, { in: true, status: 'running' });
  analysis.start();
  await until(() => w.closed === 1);
  expect(w.logs.join()).toContain('流程的页面失效了（已在别处打开）');
  w.dead = false; // 流程自己重新进去了
  await pause(1200);
  expect(w.opened).toHaveLength(1);
  expect(analysis.view().message).toContain('不让同时开两个页面');
  w.status = 'idle';
  await until(() => w.sweeps);
});

it('会话过期、长时间没有消息：重新打开；主页面的地址也打不开时用流程重新进', async () => {
  const { w, analysis, say } = setup({ silentMs: 5000 });
  analysis.start();
  await until(() => w.sweeps);
  say('B');
  await until(() => w.opened.length === 2);
  expect(w.logs.join()).toMatch(/\d 秒没有新消息/);
  expect(w.starts).toBe(1);
  await analysis.closePage(); // 主页面换会话时由外面关掉：自己重新打开
  await until(() => w.opened.length === 3);
}, 15_000);

it('进不去：说明原因，等一会儿再试', async () => {
  const { w, analysis, endFlow } = setup({ arriveMs: 60_000 });
  analysis.start();
  await until(() => w.starts === 1);
  endFlow();
  await until(() => analysis.view().phase === 'waiting');
  expect(analysis.view().message).toContain('流程已结束，没有进到能收集的页面');
  await until(() => w.starts === 2);
});

it('用户要运行流程：自己启动的流程先停掉，用户的流程不强制观察；结束并空闲一会儿后才再进', async () => {
  const { w, analysis, endFlow } = setup({ arriveMs: 60_000 });
  analysis.start();
  await until(() => w.starts === 1);
  expect(analysis.forceObserve).toBe(true);
  await analysis.yieldToUser();
  expect(w).toMatchObject({ status: 'idle', stops: 1 });
  expect(analysis.forceObserve).toBe(false);
  w.status = 'running'; // 用户的流程
  await pause(1200);
  expect(w.starts).toBe(1);
  w.status = 'idle';
  await until(() => w.starts === 2);
  endFlow();
});

it('被挤下线（hold）：流程停了也不自己去进；用户再运行流程后照常', async () => {
  const { w, analysis } = setup();
  w.status = 'running';
  analysis.start();
  await until(() => analysis.view().phase === 'waiting');
  analysis.hold();
  w.status = 'idle';
  await pause(1500);
  expect(w).toMatchObject({ starts: 0, opened: [] });
  await analysis.yieldToUser();
  await until(() => w.starts);
  await analysis.stop();
});

it('主页面自己送来数据：不开隐藏页面、不另起流程，照样入库评分；别的数据、关掉以后的不收', async () => {
  const { w, store, analysis } = setup();
  w.status = 'running';
  const send = (seq: string, key = '走势') => analysis.feed(key, { vendor: 'W', names: { 7: '七' }, list: [{ code: '7', seq: [...seq].map((c) => [c]), live: true }] });
  send('B');
  expect(store.totals('W').items).toBe(0);
  analysis.start();
  send('BPB', '别的');
  send('BP');
  send('BPT');
  expect(store.totals('W')).toEqual({ sources: 1, series: 1, items: 3 });
  await until(() => analysis.view().phase === 'collecting');
  expect(analysis.view()).toMatchObject({ vendor: 'W', items: 3 }); // 数的是送来数据的那个厂商
  await until(() => store.report({ since: null, vendor: 'W', source: '七', kind: '', part: 'all' }).rows[0]?.acted === 3);
  w.status = 'idle'; // 流程停了，页面还在大厅：接着收，不重新进
  await pause(1200);
  expect(w).toMatchObject({ starts: 0, opened: [] });
  analysis.feed('走势', { list: '坏的' });
  expect(w.logs.join()).toContain('没能入库');
});

it('没有流程在跑：用流程进去，主页面一送来数据就停住流程', async () => {
  const { w, analysis } = setup({ arriveMs: 60_000 });
  analysis.start();
  await until(() => w.starts === 1);
  analysis.feed('走势', { vendor: 'W', list: [{ code: '7', seq: [['B']], live: false }] });
  await until(() => w.stops === 1);
  await until(() => analysis.view().phase === 'collecting');
  expect(w).toMatchObject({ starts: 1, opened: [] });
});

it('开、关都立刻生效并各写一条日志；还在收尾时又打开，收完接着收集', async () => {
  const { w, analysis } = setup();
  w.in = true;
  analysis.start();
  await until(() => w.sweeps);
  const stopped = analysis.stop();
  expect(analysis.view()).toMatchObject({ on: false, phase: 'off' });
  expect(w.states.at(-1)).toMatchObject({ on: false });
  analysis.start();
  await stopped;
  const before = w.sweeps;
  await until(() => w.sweeps > before);
  expect(analysis.view()).toMatchObject({ on: true, phase: 'collecting' });
  expect(w.closed).toBe(1);
  await analysis.stop();
  expect(w.logs.map((l) => l.slice(0, 7))).toEqual(['分析模式已开启', '分析模式已关闭', '分析模式已开启', '分析模式已关闭']);
});

it('细节：另开一个隐藏页面点开面板来读，收集的页面照常；条目还没收集到的先留着，到了再补；读不出来写一条日志', async () => {
  const { w, store, analysis, say } = setup({ details: true });
  w.in = true;
  analysis.start();
  const cards = () => [...store.lines()].slice(1).map((r) => r[7]);
  w.seen.push({ code: 'a', road: ['B', 'P'], index: 2, values: ['P', '9♥'] });
  await until(() => w.panel === 'side' && !w.seen.length);
  await pause(200);
  expect(store.totals('V').items).toBe(0);
  say('BP');
  await until(() => cards()[1] === '9♥');
  expect(cards()).toEqual([null, '9♥']);
  w.problem = '改版了';
  await until(() => w.logs.join().includes('改版了'));
  await pause(300);
  expect(w.logs.filter((l) => l.includes('改版了'))).toHaveLength(1);
  expect(w).toMatchObject({ clicks: 1, closed: 0, hidden: 1 });
  expect(w.opened).toHaveLength(2);
});

it('主页面开着面板就读主页面的，不去抢，自己开着的也关掉；主页面关了再自己开', async () => {
  const { w, analysis } = setup({ details: true });
  Object.assign(w, { in: true, panel: 'main' });
  analysis.start();
  await until(() => w.sweeps);
  w.seen.push({ code: 'a', road: ['B'], index: 1, values: ['B', 'x'] });
  await until(() => !w.seen.length);
  expect(w).toMatchObject({ clicks: 0, closed: 0 });
  w.panel = '';
  await until(() => w.panel === 'side');
  w.panel = 'main'; // 用户又打开了：自己开的被顶掉
  await until(() => w.closed === 1);
  await pause(1200);
  expect(w).toMatchObject({ clicks: 1, closed: 1 });
  w.panel = '';
  await until(() => w.clicks === 2);
  expect(w.closed).toBe(1);
});

it('细节的开关：关掉就关面板、不再读，收集照常；再打开又开', async () => {
  const { w, analysis } = setup({ details: true });
  w.in = true;
  analysis.start();
  await until(() => w.panel === 'side');
  w.wanted = false;
  await until(() => w.closed === 1);
  w.panel = 'main';
  w.seen.push({ code: 'a', road: ['B'], index: 1, values: ['B', 'x'] });
  const { sweeps } = w;
  await until(() => w.sweeps > sweeps + 1);
  expect(w.seen).toHaveLength(1);
  expect(w).toMatchObject({ clicks: 1, closed: 1 });
  w.panel = '';
  w.wanted = true;
  await until(() => w.clicks === 2);
});

it('开面板会让流程的页面失效：关掉面板，流程结束前不再开；收集不受影响', async () => {
  const { w, analysis } = setup({ details: true });
  Object.assign(w, { in: true, status: 'running' });
  analysis.start();
  await until(() => w.clicks === 1);
  w.dead = true;
  await until(() => w.closed === 1);
  Object.assign(w, { dead: false, panel: '' });
  const { sweeps } = w;
  await until(() => w.sweeps > sweeps);
  await pause(1200);
  expect(w).toMatchObject({ clicks: 1, closed: 1 });
  expect(w.logs.join()).toContain('打开细节面板后，流程的页面失效了');
  w.status = 'idle';
  await until(() => w.clicks === 2);
});

it('会话快过期：没人用时提前重新进；用户正在里面操作就不进', async () => {
  const { w, analysis } = setup({ renewMs: 1500 });
  analysis.start();
  await until(() => w.starts === 1 && w.sweeps);
  w.table = true;
  await pause(2500);
  expect(w).toMatchObject({ starts: 1, closed: 0 });
  w.table = false;
  await until(() => w.starts === 2);
  expect(w.closed).toBe(1);
  await until(() => w.opened.length === 2);
});
