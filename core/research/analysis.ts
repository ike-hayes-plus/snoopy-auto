/**
 * 分析模式：在单独的隐藏页面上收集数据，和流程同时进行、互不影响。
 * 只读旁听隐藏页面的 WebSocket（Playwright 的事件，不包页面的 WebSocket、不发消息）→ 解析脚本 → 研究库；每隔一段时间把页面走一遍，
 * 让它自己订阅各个来源。地址从主页面取：主页面已经登录进去，隐藏页面用同一个会话直接打开，不重新登录（重新登录会把主页面顶掉）。
 * 主页面还没进去时：流程在跑就等它进去；没有流程在跑就运行方案当前的流程，一进去立刻停住，这一段一律按观察模式执行。
 * 有的网站主页面自己就收得到全部来源（包的 feed）：直接入库，不用开隐藏页面，也不用走页面。
 * 网站不让同一个会话开两个页面时（隐藏页面一打开，主页面就失效），以主页面为准：这次流程结束前不再收集。
 */
import type { Page } from 'playwright-core';
import { z } from 'zod';
import type { LogLevel, RunStatus } from '../../shared/ipc';
import { t } from '../../shared/i18n';
import { RESEARCH_OFF, type Research, type ResearchState } from '../../shared/research';
import type { DomComponent, UserScript } from '../../shared/types';
import { KEEP_MS, SLOT_MS, type Detail, type ResearchStore } from './store';

/** 包声明的分析，以及它用到的脚本 */
export interface ResearchPlan {
  spec: Research;
  parse: UserScript;
  link: UserScript;
  ready: UserScript;
  sweep: UserScript;
  /** 补细节：在主页面、隐藏页面里各怎么读，在隐藏页面里点什么打开 */
  details: { read: UserScript; readSide: UserScript; open: DomComponent } | null;
  score: UserScript;
  /** 评分脚本能用的变量 */
  vars: Record<string, string>;
  /** 评分用到的代码和变量的指纹 */
  version: string;
}

/** 收集用的隐藏页面 */
export interface CollectPage {
  page: Page;
  run(script: UserScript, timeoutMs: number): Promise<unknown>;
  click(target: DomComponent): Promise<void>;
  close(): Promise<void>;
}

export interface AnalysisDeps {
  plan(): ResearchPlan;
  store(): ResearchStore;
  /** 跑流程的主页面；浏览器没打开、正在换页时为空 */
  main(): { run(script: UserScript, timeoutMs: number): Promise<unknown>; leave(): Promise<void> } | null;
  openBrowser(): Promise<void>;
  openSide(): Promise<CollectPage>;
  compute(script: UserScript, data: Record<string, unknown>, vars: Record<string, string>): Promise<unknown>;
  runner: { status(): RunStatus; start(): Promise<void>; stop(): Promise<void> };
  /** brief 见 LogEntry */
  log(level: LogLevel, message: string, brief?: string | null): void;
  onState(s: ResearchState): void;
}

const Link = z.object({ url: z.union([z.literal(''), z.url({ protocol: /^https?$/ })]), dead: z.boolean().default(false), reason: z.string().default(''), busy: z.boolean().default(false) });
const Ready = z.object({ ok: z.boolean(), reason: z.string().default('') });
const Sweep = z.object({ names: z.record(z.string(), z.string()).default({}) });
const Cell = z.union([z.string(), z.number(), z.null()]);
const Snapshots = z.array(z.object({ code: z.string().min(1), seq: z.array(z.array(Cell)), live: z.boolean() }));
const Parsed = z.object({ list: Snapshots, state: z.unknown().optional() });
const Details = z.object({ on: z.boolean(), problem: z.string().default(''), list: z.array(z.object({ code: z.string().min(1), road: z.array(Cell).min(1), index: z.number().int().min(1), values: z.array(Cell) })).default([]) });
const Fed = z.object({ vendor: z.string().min(1), names: z.record(z.string(), z.string()).default({}), list: Snapshots });
const n = z.number();
const Scored = z.array(z.object({ id: z.number().int(), scores: z.array(z.tuple([z.string().min(1), n, n, n, n, n, n])), slots: z.array(z.tuple([n, z.string().min(1), n, n, n, n, n, n])).default([]) }));

const BATCH_MS = 500;
const POLL_MS = 250;
const SCORE_BATCH = 40;
const ENTER_MS = 180_000;
/** 隐藏页面打开后多久内要能收集 */
const OPEN_MS = 60_000;
const MAX_WAIT_MS = 10 * 60_000;
/** 细节先到、条目还没收集到的，留这么久 */
const DETAIL_KEEP_MS = 10 * 60_000;

export class Analysis {
  private state: ResearchState = RESEARCH_OFF;
  private abort: AbortController | null = null;
  private loop: Promise<void> = Promise.resolve();
  private queue: { at: number; text: string }[] = [];
  private flushTimer: ReturnType<typeof setTimeout> | null = null;
  /** 解析脚本留给下一批用的 */
  private parseState: unknown;
  private writing: Promise<void> = Promise.resolve();
  private scoring: Promise<void> | null = null;
  private heard = 0;
  /** 最近在收哪个厂商的：主页面送来的可能是别的包的 */
  private vendor = '';
  private fedVendor = '';
  /** 主页面最近一次送来数据的时间 */
  private fedAt = 0;
  /** 正在用流程进页面（这个流程是分析模式自己启动的） */
  private entering = false;
  /** 用户要运行流程时中止自己启动的流程 */
  private enterAbort: AbortController | null = null;
  private enterDone: Promise<unknown> | null = null;
  private side: CollectPage | null = null;
  private sideUrl = '';
  /** 开着细节面板的隐藏页面；没显示出来之前 shown 为 false */
  private panel: { page: CollectPage; at: number; shown: boolean } | null = null;
  /** 隐藏页面一个一个开 */
  private opening: Promise<unknown> = Promise.resolve();
  /** 用户的流程最近一次在跑的时间 */
  private busyAt = 0;
  /** 网站不让同时开两个页面：等这次流程结束 */
  private conflict = false;
  /** 细节先到、条目还没收集到的 */
  private early: Detail[] = [];
  /** 主页面最近一次开着细节面板的时间 */
  private mainDetailAt = 0;
  /** 开细节面板会让主页面失效：等这次流程结束 */
  private detailConflict = false;
  /** 这个会话是什么时候进的；不是自己进的不知道，为 0 */
  private enteredAt = 0;

  /**
   * retryMs：第一次进不去后等多久再试，之后逐次加长；idleMs：用户的流程结束后空闲多久才能自己用主页面进去；
   * watchMs：有流程在跑时，隐藏页面打开后盯多久，看主页面有没有被顶掉；detailMs：每次补细节之间隔多久
   */
  constructor(
    private readonly deps: AnalysisDeps,
    private readonly retryMs = 60_000,
    private readonly idleMs = 60_000,
    private readonly watchMs = 15_000,
    private readonly detailMs = 1000,
  ) {}

  /** 可以自己运行流程进页面 */
  private mayEnter = true;

  get on(): boolean {
    return !!this.abort;
  }

  /** 正在跑的流程是分析模式自己启动的：一律按观察模式执行 */
  get forceObserve(): boolean {
    return this.entering;
  }

  /** 用户要运行流程：自己启动的进页面流程先停掉再返回。收集不受影响 */
  async yieldToUser(): Promise<void> {
    this.mayEnter = true;
    this.busyAt = Date.now();
    this.enterAbort?.abort();
    await this.enterDone;
  }

  /** 用户再次运行流程之前，不自己启动流程；正在自己启动的也停掉 */
  hold(): void {
    this.mayEnter = false;
    this.enterAbort?.abort();
  }

  view(): ResearchState {
    return this.state;
  }

  /** 旁听隐藏页面的 WebSocket；连接建立时就要在听，所以在打开网址之前挂上 */
  private listen(side: CollectPage, messages: string): void {
    side.page.on('websocket', (ws) =>
      ws.on('framereceived', ({ payload }) => {
        if (this.side !== side || typeof payload !== 'string' || !payload.includes(messages)) return;
        this.heard = Date.now();
        this.queue.push({ at: this.heard, text: payload });
        this.flushTimer ??= setTimeout(() => void this.flush(), BATCH_MS);
      }),
    );
    side.page.on('crash', () => void (this.side === side && this.closePage()));
  }

  /** resumed：不是用户刚打开的，是照上次的选择恢复的。这时不替用户运行流程，等用户自己运行过才算 */
  start(resumed = false): void {
    if (this.abort) return;
    this.deps.plan(); // 声明有问题时在这里报错
    this.mayEnter = !resumed;
    const abort = (this.abort = new AbortController());
    this.deps.log('info', t('分析模式已开启：在后台收集数据，可以同时运行流程', 'Analysis mode is on: collecting in the background; you can run flows at the same time'));
    this.set('entering', t('正在准备…', 'Preparing…'));
    // 上一次刚关、还在收尾时，等它收完再开始
    this.loop = this.loop
      .then(async () => void (await Promise.all([this.run(abort.signal), this.watchDetails(abort.signal)])))
      .catch((e: Error) => {
        this.deps.log('error', t(`分析模式出错，已关闭：${e.message}`, `Analysis mode failed and was turned off: ${e.message}`));
        abort.abort();
      })
      .finally(async () => {
        await this.closePage();
        if (this.abort === abort) this.turnedOff(); // 出错停下的
      });
  }

  private turnedOff(): void {
    this.abort = null;
    this.state = RESEARCH_OFF;
    this.deps.onState(this.state);
  }

  /** 开关和日志立刻变；返回时页面已经关掉、收到的数据已入库 */
  async stop(): Promise<void> {
    if (this.abort) {
      this.abort.abort();
      this.turnedOff();
      this.deps.log('info', t('分析模式已关闭', 'Analysis mode is off'));
    }
    await this.loop;
    await this.flush();
  }

  /** 主页面的脚本写了运行数据：是包声明的 feed 就入库 */
  feed(key: string, value: unknown): void {
    if (!this.on) return;
    try {
      if (key !== this.deps.plan().spec.feed) return;
      const { vendor, names, list } = Fed.parse(value);
      const store = this.deps.store();
      if (list.length) store.take(vendor, list, Date.now());
      store.setNames(vendor, names);
      this.fedAt = Date.now();
      this.fedVendor = vendor;
    } catch (e) {
      this.deps.log('warn', t(`分析模式：主页面送来的数据没能入库：${(e as Error).message}`, `Analysis mode: data from the main page could not be stored: ${(e as Error).message}`));
    }
  }

  private get feeding(): boolean {
    return Date.now() - this.fedAt < this.deps.plan().spec.silentMs;
  }

  private set(phase: ResearchState['phase'], message: string): void {
    if (!this.on) return; // 已经关了，还在收尾
    const vendor = this.vendor || this.deps.plan().spec.vendor;
    this.state = { on: true, phase, message, vendor, ...this.deps.store().totals(vendor) };
    this.deps.onState(this.state);
  }

  /** 关掉隐藏页面（主页面的会话要关、要换时也由外面调用）；开关还开着的话之后会重新打开 */
  async closePage(): Promise<void> {
    const side = this.side;
    this.side = null;
    this.heard = 0;
    await Promise.all([side?.close(), this.closePanel()]);
  }

  private async run(signal: AbortSignal): Promise<void> {
    let fails = 0;
    /** 主页面给的地址打不开：那个会话多半已经失效，要重新进一次 */
    let stale = false;
    while (!signal.aborted) {
      const { spec, sweep } = this.deps.plan();
      const busy = this.deps.runner.status() !== 'idle';
      if (busy) {
        this.busyAt = Date.now();
        this.enteredAt = 0; // 流程可能重新进过
      } else this.conflict = this.detailConflict = false;
      const renew = !busy && (await this.expiring());
      const problem = renew ? t('会话快过期了，提前重新进', 'the session is about to expire') : await this.problem();
      if (signal.aborted) return;
      const side = this.side;
      if (!problem && side) {
        fails = 0;
        stale = false;
        try {
          const { names } = Sweep.parse(await unlessAborted(side.run(sweep, 120_000), signal));
          await this.flush();
          this.deps.store().setNames(spec.vendor, names);
        } catch (e) {
          if (signal.aborted) return;
          if (this.side !== side) continue; // 走到一半页面被关掉
          this.deps.log('warn', t(`分析模式：走一遍页面时出错：${(e as Error).message}`, `Analysis mode: sweeping the page failed: ${(e as Error).message}`));
          await sleep(Math.min(5000, spec.intervalMs), signal);
          continue;
        }
        await this.collected(spec.vendor, signal);
        // 页面中途被关掉（换账号、恢复页面）就不等满
        for (const end = Date.now() + spec.intervalMs; Date.now() < end && this.side === side && !signal.aborted; ) await sleep(Math.min(POLL_MS, spec.intervalMs), signal);
        continue;
      }
      if (side) {
        this.deps.log('info', t(`分析模式：${problem}，重新打开收集页面`, `Analysis mode: ${problem}; reopening the collection page`), null);
        await this.closePage();
      }
      if (this.conflict) {
        this.wait(t('网站不让同时开两个页面，等流程结束再收集', 'The site does not allow two pages at once; collecting after the flow ends'));
        await sleep(POLL_MS, signal);
        continue;
      }
      const link = await this.link();
      if (signal.aborted) return;
      let why = '';
      if (link.url && !renew && !(stale && !busy)) {
        why = await this.open(link.url, signal);
        stale = !!why;
      } else if (this.feeding) {
        fails = 0;
        await this.collected(this.fedVendor, signal);
        await sleep(Math.min(5000, spec.intervalMs), signal);
        continue;
      } else if (!busy && !this.mayEnter) {
        this.wait(t('运行流程后开始收集', 'Collecting starts once you run a flow'));
        await sleep(POLL_MS, signal);
        continue;
      } else if (busy || Date.now() - this.busyAt < this.idleMs) {
        this.wait(t('等流程进到能收集的页面', 'Waiting for the flow to reach a page to collect from'));
        await sleep(POLL_MS * 4, signal);
        continue;
      } else {
        this.set('entering', t('正在进入…', 'Entering…'));
        why = await this.enter(signal);
        this.enteredAt = why || signal.aborted ? 0 : Date.now();
        stale = false;
      }
      if (signal.aborted) return;
      if (!why || this.conflict) continue;
      const wait = Math.min(this.retryMs * ++fails, MAX_WAIT_MS);
      const text = t(`没能进入：${why}。${Math.round(wait / 1000)} 秒后再试`, `Couldn't enter: ${why}. Retrying in ${Math.round(wait / 1000)} s`);
      this.deps.log('warn', t(`分析模式：${text}`, `Analysis mode: ${text}`));
      this.set('waiting', text);
      await sleep(wait, signal);
    }
  }

  /** 自己进的会话快到期了，要提前重新进：用户正用着主页面时不进，等它自己过期 */
  private async expiring(): Promise<boolean> {
    const { renewMs } = this.deps.plan().spec;
    if (!renewMs || !this.enteredAt || Date.now() - this.enteredAt < renewMs || this.feeding || !this.mayEnter || Date.now() - this.busyAt < this.idleMs || Date.now() - this.mainDetailAt < this.idleMs) return false;
    return !(await this.link()).busy;
  }

  private openPage(): Promise<CollectPage> {
    const page = this.opening.then(() => this.deps.openSide());
    this.opening = page.catch(() => undefined);
    return page;
  }

  /**
   * 一直补细节。网站往往只让开一份面板：主页面开着就读主页面的，不去抢；没开才自己开。
   * 面板开着时它所在的页面可能就不再推送消息，所以另用一个隐藏页面，不和收集的共用
   */
  private async watchDetails(signal: AbortSignal): Promise<void> {
    let openedAt = 0;
    let told = '';
    const tell = (why: string) => {
      if (why && why !== told) this.deps.log('warn', t(`分析模式：${why}`, `Analysis mode: ${why}`));
      told = why;
    };
    const read = async (from: () => Promise<unknown> | undefined): Promise<boolean> => {
      let got: z.infer<typeof Details>;
      try {
        got = Details.parse(await unlessAborted(Promise.resolve(from()), signal));
      } catch {
        return false; // 没打开、正在跳转
      }
      if (got.on) tell(got.problem);
      this.addDetails(got.list);
      return got.on;
    };
    for (; !signal.aborted; await sleep(this.detailMs, signal)) {
      const { details } = this.deps.plan();
      if (details && (await read(() => this.deps.main()?.run(details.read, 30_000)))) {
        this.mainDetailAt = Date.now();
        await this.closePanel();
        continue;
      }
      if (!details || this.detailConflict) {
        await this.closePanel();
        continue;
      }
      const { panel } = this;
      if (panel) {
        if (await read(() => panel.page.run(details.readSide, 30_000))) {
          // 没人看这个页面，数据在内存里照样更新：不画出来，省下三四成 CPU
          if (!panel.shown) await panel.page.page.evaluate(() => void (document.documentElement.style.visibility = 'hidden')).catch(() => undefined);
          panel.shown = true;
        } else if (panel.shown) await this.closePanel(); // 在别处又开了一份，或页面断了
        else if (Date.now() - panel.at > this.retryMs) {
          tell(t('点了细节面板的按钮，但没有打开', 'the details panel did not open after clicking its button'));
          await this.closePanel();
        }
        continue;
      }
      if (signal.aborted || !this.side || this.state.phase !== 'collecting' || Date.now() - openedAt < this.retryMs) continue;
      openedAt = Date.now();
      const why = await this.openPanel(details.open, signal);
      if (why) tell(t(`细节面板没能打开：${why}`, `couldn't open the details panel: ${why}`));
    }
  }

  /** 另开一个隐藏页面，点开细节面板；返回没成功的原因 */
  private async openPanel(target: DomComponent, signal: AbortSignal): Promise<string> {
    const { side } = this;
    const gone = () => signal.aborted || this.side !== side;
    let page: CollectPage | null = null;
    try {
      page = await this.openPage();
      if (gone()) return await page.close(), '';
      const panel = (this.panel = { page, at: Date.now(), shown: false });
      await page.page.goto(this.sideUrl, { waitUntil: 'domcontentloaded', timeout: OPEN_MS });
      for (let why = await this.where(page); why; why = await this.where(page)) {
        if (this.panel !== panel || signal.aborted) return '';
        if (Date.now() - panel.at > OPEN_MS) throw new Error(why);
        await sleep(POLL_MS, signal);
      }
      await page.click(target);
      panel.at = Date.now();
    } catch (e) {
      const lost = gone() || (page && this.panel?.page !== page); // 等的时候被关掉的不算出错
      await this.closePanel();
      return lost ? '' : (e as Error).message.split('\n')[0]!;
    }
    await this.checkMain(signal);
    return '';
  }

  /** 有流程在跑时，打开面板后盯一会儿：主页面失效了就关掉，这次流程结束前不再开 */
  private async checkMain(signal: AbortSignal): Promise<void> {
    for (const end = Date.now() + this.watchMs; this.deps.runner.status() !== 'idle' && Date.now() < end && !signal.aborted; await sleep(POLL_MS, signal)) {
      const { dead, reason } = await this.link();
      if (!dead) continue;
      this.detailConflict = true;
      this.deps.log('warn', t(`分析模式：打开细节面板后，流程的页面失效了（${reason}），这次流程结束前不再打开`, `Analysis mode: opening the details panel ended the flow's page (${reason}); not opening it again until this flow ends`));
      return this.closePanel();
    }
  }

  private async closePanel(): Promise<void> {
    const { panel } = this;
    this.panel = null;
    await panel?.page.close();
  }

  /** 补进已有的条目；条目还没收集到的先留着 */
  private addDetails(list: z.infer<typeof Details>['list']): void {
    const at = Date.now();
    const early = this.early.filter((x) => at - x.at < DETAIL_KEEP_MS);
    const key = (x: { code: string; road: unknown[] }) => `${x.code}\n${x.road.join()}`;
    const known = new Set(early.map(key));
    const all = [...early, ...list.filter((x) => !known.has(key(x))).map((x) => ({ ...x, at }))];
    if (!all.length) return;
    try {
      this.early = this.deps.store().detail(this.deps.plan().spec.vendor, all);
    } catch (e) {
      this.deps.log('warn', t(`分析模式：细节没能入库：${(e as Error).message}`, `Analysis mode: details could not be stored: ${(e as Error).message}`));
    }
  }

  private async collected(vendor: string, signal: AbortSignal): Promise<void> {
    this.vendor = vendor;
    this.set('collecting', t('正在收集', 'Collecting'));
    await this.score(signal).catch((e: Error) => this.deps.log('warn', t(`分析模式：评分出错：${e.message}`, `Analysis mode: scoring failed: ${e.message}`)));
  }

  private wait(message: string): void {
    if (this.state.phase !== 'waiting' || this.state.message !== message) this.set('waiting', message);
  }

  /** 隐藏页面现在不能收集的原因；可以时为空 */
  private async problem(): Promise<string> {
    const { side } = this;
    if (!side || side.page.isClosed()) return t('收集页面没有打开', 'the collection page is not open');
    const why = await this.where(side);
    if (why) return why;
    const silent = Date.now() - this.heard;
    return silent > this.deps.plan().spec.silentMs ? t(`${Math.round(silent / 1000)} 秒没有新消息`, `no new messages for ${Math.round(silent / 1000)} s`) : '';
  }

  /** 隐藏页面不是能收集的页面时说明原因 */
  private async where(side: CollectPage): Promise<string> {
    try {
      const r = Ready.parse(await side.run(this.deps.plan().ready, 10_000));
      return r.ok ? '' : r.reason || t('不在收集的页面', 'not on the collection page');
    } catch {
      return t('不在收集的页面', 'not on the collection page'); // 正在跳转
    }
  }

  /** 主页面有没有进去、收集页面的地址 */
  private async link(): Promise<z.infer<typeof Link>> {
    try {
      return Link.parse(await this.deps.main()!.run(this.deps.plan().link, 10_000));
    } catch {
      return { url: '', dead: false, reason: '', busy: false }; // 浏览器没打开、框架还没出现、正在跳转
    }
  }

  /** 用主页面的会话打开隐藏页面，等到能收集；返回没成功的原因 */
  private async open(url: string, signal: AbortSignal): Promise<string> {
    this.set('entering', t('正在打开收集页面…', 'Opening the collection page…'));
    let side: CollectPage | null = null;
    let why = '';
    try {
      side = await this.openPage();
      if (signal.aborted) return await side.close(), '';
      this.side = side;
      this.sideUrl = url;
      this.heard = Date.now();
      this.listen(side, this.deps.plan().spec.messages);
      await side.page.goto(url, { waitUntil: 'domcontentloaded', timeout: OPEN_MS });
      const start = Date.now();
      const watch = this.deps.runner.status() === 'idle' ? 0 : this.watchMs;
      for (;;) {
        if (signal.aborted || this.side !== side) return '';
        const passed = Date.now() - start;
        if (passed < watch) {
          const main = await this.link();
          if (main.dead) {
            this.conflict = true;
            why = t(`打开收集页面后，流程的页面失效了（${main.reason}）`, `opening the collection page ended the flow's page (${main.reason})`);
            this.deps.log('warn', t(`分析模式：${why}，这次流程结束前不再收集`, `Analysis mode: ${why}; not collecting until this flow ends`));
            break;
          }
        }
        why = await this.where(side);
        if (!why && passed >= watch) return '';
        if (why && passed > OPEN_MS) break;
        await sleep(POLL_MS, signal);
      }
    } catch (e) {
      why = (e as Error).message;
    }
    if (this.side === side) await this.closePage();
    else await side?.close();
    return why;
  }

  /** 运行方案当前的流程，主页面一进去就停；返回没成功的原因 */
  private async enter(signal: AbortSignal): Promise<string> {
    const abort = (this.enterAbort = new AbortController());
    const end = () => abort.abort();
    signal.addEventListener('abort', end, { once: true });
    const task = this.enterWith(abort.signal);
    this.enterDone = task.catch(() => undefined);
    try {
      return await task;
    } finally {
      signal.removeEventListener('abort', end);
      this.enterAbort = this.enterDone = null;
    }
  }

  private async enterWith(signal: AbortSignal): Promise<string> {
    const { runner } = this.deps;
    const main = this.deps.main();
    if (!main) {
      try {
        await this.deps.openBrowser();
      } catch (e) {
        return (e as Error).message;
      }
    } else await main.leave(); // 先离开旧页面，免得把断了线的旧页面当成已经进去
    if (signal.aborted) return '';
    let ended = '';
    let running = true;
    this.fedAt = 0;
    this.entering = true;
    const done = runner.start().then(
      () => (ended = t('流程已结束，没有进到能收集的页面', 'the flow ended before reaching a page to collect from')),
      (e: Error) => (ended = e.message),
    ).finally(() => (running = this.entering = false));
    try {
      for (let left = ENTER_MS, last = Date.now(); left > 0 && running && !signal.aborted; ) {
        await sleep(POLL_MS, signal);
        const now = Date.now();
        if (runner.status() !== 'paused') left -= now - last; // 等人处理（如验证码）的时间不算
        last = now;
        if (this.fedAt || (await this.link()).url) return '';
      }
      return signal.aborted ? '' : ended || t('等了太久', 'timed out');
    } finally {
      if (running) await runner.stop();
      await done;
    }
  }

  /** 把攒下的消息解析、入库；按顺序一批一批来 */
  private flush(): Promise<void> {
    if (this.flushTimer) clearTimeout(this.flushTimer);
    this.flushTimer = null;
    const messages = this.queue;
    this.queue = [];
    if (!messages.length) return this.writing;
    return (this.writing = this.writing.then(async () => {
      try {
        const { spec, parse } = this.deps.plan();
        const { list, state } = Parsed.parse(await this.deps.compute(parse, { messages, state: this.parseState }, {}));
        this.parseState = state;
        // 一批里同一来源可能有几份：按先后逐份存
        if (list.length) this.deps.store().take(spec.vendor, list, messages.at(-1)!.at);
      } catch (e) {
        this.deps.log('warn', t(`分析模式：这批消息没能入库：${(e as Error).message}`, `Analysis mode: a batch of messages could not be stored: ${(e as Error).message}`));
      }
    }));
  }

  /** 把还没评分的序列算完；正在算时等同一次 */
  score(signal?: AbortSignal): Promise<void> {
    return (this.scoring ??= (async () => {
      const { score, vars, version } = this.deps.plan();
      const store = this.deps.store();
      store.useVersion(version, Object.entries(vars).map(([k, v]) => `${k}=${v}`).join('，'));
      for (let list = store.toScore(SCORE_BATCH); list.length && !signal?.aborted; list = store.toScore(SCORE_BATCH)) {
        const got = new Map(Scored.parse(await this.deps.compute(score, { series: list, slotMs: SLOT_MS, slotsFrom: Date.now() - KEEP_MS }, vars)).map((x) => [x.id, x]));
        store.saveScores(list.map((s) => ({ id: s.id, count: s.items.length, scores: got.get(s.id)?.scores ?? [], slots: got.get(s.id)?.slots ?? [], at: s.at })));
      }
    })().finally(() => (this.scoring = null)));
  }
}

/** 中止时不再等（页面里的脚本会自己跑完） */
function unlessAborted<T>(p: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    const end = () => reject(new Error(t('已停止', 'Stopped')));
    signal.addEventListener('abort', end, { once: true });
    p.then(resolve, reject).finally(() => signal.removeEventListener('abort', end));
  });
}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.resolve();
  return new Promise((resolve) => {
    const end = () => {
      clearTimeout(timer);
      signal.removeEventListener('abort', end);
      resolve();
    };
    const timer = setTimeout(end, ms);
    signal.addEventListener('abort', end, { once: true });
  });
}
