/**
 * Worker、新窗口与跨域 iframe 里的身份与指纹，兼作 Playwright 与浏览器之间的调试协议转发。
 *
 * 跨域 iframe（另一个进程）与弹出的新窗口不跟随页面的模拟：里面报的是浏览器本来的 UA、没有触摸，
 * 网站外层当手机、里层当电脑，就会打不开或点不动。它们同样在启动时暂停，在放行前设好。
 *
 * addInitScript 只覆盖页面与 iframe；Worker 里 OffscreenCanvas、WebGL 仍是真实值，
 * 专用 Worker 的 navigator.platform、共享 Worker 与 Service Worker 的 UA 也不跟随页面的模拟。
 * 浏览器在 Worker 启动前让它暂停、通知附加着的调试会话，要在放行前设好断点、改写身份。
 *
 * Playwright 收到 Worker 会立即放行（不管用不用得到），任何一个会话放行 Worker 就开跑，
 * 另开连接去抢的话机器慢时会抢输。所以 Playwright 经这里连接浏览器：消息原样转发，
 * 只把 Worker 的附加通知拦下来，由这里在那个会话上注入后放行，Playwright 不知道有这个 Worker
 * （本项目不用 Playwright 的 Worker 接口与网络事件）。
 *
 * 同一个 Worker 可能经多条路径各附加一次（浏览器级与页面级），只由先到的会话处理，后到的直接断开
 * （断开不会放行，Worker 仍等先到的会话）。不在范围内的目标、还没有身份时立即放行并断开。
 */
import { WebSocket, WebSocketServer, type RawData } from 'ws';
import type { BrowserIdentity } from '../../shared/devices';
import { t } from '../../shared/i18n';
import { acceptLanguage, type Region } from '../../shared/network';
import { fingerprintScript, type FingerprintMask } from './fingerprint-mask';

export interface TargetInfo {
  targetId: string;
  type: string;
  browserContextId?: string;
  openerId?: string;
}

export interface WorkerIdentity {
  identity: BrowserIdentity;
  mask: FingerprintMask;
  /** 语言随 UA 覆盖一起设置；时区与 Intl 语言由页面上的覆盖带到同进程的 Worker */
  region: Region;
  /** 触摸点数，0 为没有触摸屏 */
  touchPoints: number;
}

interface Message {
  id?: number;
  method?: string;
  params?: Record<string, unknown>;
  result?: unknown;
  error?: { message: string };
  sessionId?: string;
}

/** Worker 里还要改写 navigator（UA、platform、Client Hints），与页面一致 */
function workerScript({ identity, mask }: WorkerIdentity): string {
  const { userAgent, platform, userAgentMetadata } = identity;
  return fingerprintScript({ ...mask, navigator: { userAgent, platform, userAgentMetadata } });
}

const WORKER_TYPES = new Set(['worker', 'shared_worker', 'service_worker']);
const AUTO_ATTACH = { autoAttach: true, waitForDebuggerOnStart: true, flatten: true };
/** 这里自己发的命令用的编号，远大于 Playwright 的编号，回应据此截下 */
const OWN_ID_BASE = 1_000_000_000;
/** 只解析要处理的消息：截图等大回应原样转发，不做 JSON 解析（浏览器发出的回应以 id 开头、事件以 method 开头） */
const RESPONSE_ID = /^\{"id":(\d+)/;
const EVENT_METHOD = /^\{"method":"([^"]+)"/;
const HANDLED_EVENTS = new Set(['Target.attachedToTarget', 'Target.detachedFromTarget', 'Debugger.paused', 'Inspector.targetReloadedAfterCrash', 'Fetch.requestPaused']);

/** 由这里接管的 Worker 会话；persistent 为 Service Worker（会重启，断点常驻） */
interface WorkerSession {
  targetId: string;
  persistent: boolean;
}

export interface ScreenMetrics {
  width: number;
  height: number;
  screenWidth: number;
  screenHeight: number;
  screenOrientation: { type: 'portraitPrimary' | 'landscapePrimary'; angle: number };
}

export class WorkerMask {
  private nextId = OWN_ID_BASE;
  private readonly pending = new Map<number, { resolve(v: unknown): void; reject(e: Error): void }>();
  private worker: WorkerIdentity | null = null;
  private script = '';
  private inScope: (target: TargetInfo) => boolean = () => true;
  /** 拦下的 Worker 会话：sessionId → 接管信息；只放行或断开的为 null */
  private readonly hidden = new Map<string, WorkerSession | null>();
  /** 跨域 iframe 的会话：身份变化时一起换 */
  private readonly frames = new Set<string>();
  /** 模拟手机时每个页面固定用的尺寸，见 fixMetrics */
  private metrics: ScreenMetrics | null = null;
  /** 显示缩放：窗口放不下整个页面时小于 1；页面自己看到的尺寸不变 */
  scale = 1;
  /** 正在量窗口里实际能放多大：这时不模拟尺寸 */
  measuring = false;
  /** 正在建收集页，值为 Chrome 会报的类型：隐藏页面报成 other，改成 page，Playwright 才当页面接管 */
  expectSide: 'other' | 'page' | null = null;
  /** 收集页的会话：没有窗口，或窗口要一直最小化，Playwright 查、调窗口的命令由这里代答 */
  private readonly windowless = new Set<string>();
  /** 网站开的新窗口，还没打开网页：sessionId → 窗口与发起页面；playwright 为它也在这个会话上拦请求（代理要登录时） */
  private readonly popups = new Map<string, { targetId: string; opener: string; playwright: boolean }>();
  /** 新窗口要打开网页时先问它（opener 为发起页面的 targetId）：返回 true 表示已另行打开，新窗口在发出请求前就关掉 */
  takePopup: ((opener: string, url: string) => boolean) | null = null;
  /** 已接管的 Worker：targetId → 负责它的会话 */
  private readonly ownerByTarget = new Map<string, string>();
  private upstream: WebSocket | null = null;
  private client: WebSocket | null = null;

  private constructor(
    private readonly server: WebSocketServer,
    private readonly browserUrl: string,
  ) {
    server.on('connection', (client) => this.onClient(client));
  }

  /**
   * browserEndpoint 为浏览器级调试地址：ws://…，或 http://127.0.0.1:端口（从 /json/version 取 ws 地址）。
   * Playwright 再用 endpoint 连接（connectOverCDP）。activate 之前启动的 Worker 原样放行
   */
  static async start(browserEndpoint: string): Promise<WorkerMask> {
    const browserUrl = browserEndpoint.startsWith('ws')
      ? browserEndpoint
      : ((await (await fetch(`${browserEndpoint}/json/version`)).json()) as { webSocketDebuggerUrl: string }).webSocketDebuggerUrl;
    const server = new WebSocketServer({ host: '127.0.0.1', port: 0, maxPayload: 0 });
    await new Promise<void>((resolve, reject) => {
      server.once('listening', resolve);
      server.once('error', reject);
    });
    return new WorkerMask(server, browserUrl);
  }

  /** Playwright 连接的地址 */
  get endpoint(): string {
    const { port } = this.server.address() as { port: number };
    return `ws://127.0.0.1:${port}/`;
  }

  get current(): WorkerIdentity | null {
    return this.worker;
  }

  /** 开始接管 inScope 内的 Worker；之后启动的 Worker 按这个身份 */
  activate(inScope: (target: TargetInfo) => boolean, worker: WorkerIdentity, metrics: ScreenMetrics | null = null): void {
    this.inScope = inScope;
    this.metrics = metrics;
    this.update(worker);
  }

  /** 机型或语言切换后，之后启动的 Worker 按新身份；Service Worker 之后还会重启，请求头的 UA 也跟着换 */
  update(worker: WorkerIdentity): void {
    this.worker = worker;
    this.script = workerScript(worker);
    for (const [sessionId, w] of this.hidden) if (w?.persistent) void this.setWorkerIdentity(sessionId);
    for (const sessionId of this.frames) void this.setFrameIdentity(sessionId);
  }

  close(): void {
    this.client?.close();
    this.upstream?.close();
    this.server.close();
  }

  // ───────── 转发 ─────────

  /** 只服务一个 Playwright 连接；任一端断开就关掉另一端 */
  private onClient(client: WebSocket): void {
    if (this.client) return void client.close();
    this.client = client;
    const upstream = new WebSocket(this.browserUrl, { maxPayload: 0, perMessageDeflate: false });
    this.upstream = upstream;
    const queued: string[] = [];
    client.on('message', (data) => {
      this.noteFetch(data);
      if (this.windowless.size && this.answerWindow(client, data.toString())) return;
      const text = this.fixMetrics(this.fixTouchPoints(data.toString()));
      if (upstream.readyState === WebSocket.OPEN) upstream.send(text);
      else queued.push(text);
    });
    upstream.on('open', () => {
      for (const text of queued.splice(0)) upstream.send(text);
    });
    upstream.on('message', (data) => this.onUpstream(data));
    const shut = () => {
      client.close();
      upstream.close();
      this.failPending();
    };
    for (const ws of [client, upstream]) {
      ws.on('close', shut);
      ws.on('error', shut);
    }
  }

  private answerWindow(client: WebSocket, text: string): boolean {
    if (!text.includes('"Browser.') || !text.includes('Window')) return false;
    const m = JSON.parse(text) as Message;
    if (!m.sessionId || !this.windowless.has(m.sessionId)) return false;
    if (m.method !== 'Browser.getWindowForTarget' && m.method !== 'Browser.setWindowBounds') return false;
    const result = m.method === 'Browser.getWindowForTarget' ? { windowId: 0, bounds: {} } : {};
    client.send(JSON.stringify({ id: m.id, result, sessionId: m.sessionId }));
    return true;
  }

  private noteFetch(data: RawData): void {
    if (!this.popups.size) return;
    const text = data.toString();
    if (!text.includes('"Fetch.enable"')) return;
    const popup = this.popups.get((JSON.parse(text) as Message).sessionId ?? '');
    if (popup) popup.playwright = true;
  }

  /** 新窗口的网页请求；返回 true 为不转给 Playwright */
  private onPopupRequest(m: Message): boolean {
    const popup = m.sessionId ? this.popups.get(m.sessionId) : undefined;
    if (!popup) return false;
    const { requestId, frameId, resourceType, request } = m.params as { requestId: string; frameId: string; resourceType: string; request: { url: string; method: string } };
    // 顶层网页的 frameId 就是 targetId。提交表单开的窗口带着数据，换个页面打开就丢了，照常放行
    if (resourceType === 'Document' && frameId === popup.targetId && request.method === 'GET' && this.takePopup?.(popup.opener, request.url)) {
      this.popups.delete(m.sessionId!);
      void this.send('Fetch.failRequest', { requestId, errorReason: 'Aborted' }, m.sessionId)
        .catch(() => undefined)
        .then(() => this.send('Target.closeTarget', { targetId: popup.targetId }))
        .catch(() => undefined);
      return true;
    }
    const used = resourceType === 'Document' && frameId === popup.targetId;
    if (used) this.popups.delete(m.sessionId!); // 这个窗口留着用了，之后不再管
    if (popup.playwright) return false;
    void this.send('Fetch.continueRequest', { requestId }, m.sessionId)
      .catch(() => undefined)
      .then(() => used && this.send('Fetch.disable', {}, m.sessionId))
      .catch(() => undefined);
    return true;
  }

  /** Playwright 给每个页面与跨域 iframe 打开触摸时不带点数，浏览器按 1 点算：补成机型的点数 */
  private fixTouchPoints(text: string): string {
    if (!this.worker?.touchPoints || !text.includes('"Emulation.setTouchEmulationEnabled"')) return text;
    const m = JSON.parse(text) as Message;
    if (m.method !== 'Emulation.setTouchEmulationEnabled' || !m.params?.enabled || m.params.maxTouchPoints) return text;
    return JSON.stringify({ ...m, params: { ...m.params, maxTouchPoints: this.worker.touchPoints } });
  }

  /**
   * 网站用 window.open 指定大小开新窗口时，Playwright 按那个大小模拟，手机会变成横屏的大窗口。
   * 改回设定的尺寸；Playwright 设好尺寸才放行新窗口，所以第一个网页看到的就是对的
   */
  private fixMetrics(text: string): string {
    if ((!this.metrics && this.scale === 1 && !this.measuring) || !text.includes('"Emulation.setDeviceMetricsOverride"')) return text;
    const m = JSON.parse(text) as Message;
    if (m.method !== 'Emulation.setDeviceMetricsOverride') return text;
    if (this.measuring) return JSON.stringify({ ...m, params: { width: 0, height: 0, deviceScaleFactor: 0, mobile: false } });
    return JSON.stringify({ ...m, params: { ...m.params, ...this.metrics, ...(this.scale === 1 ? {} : { scale: this.scale, dontSetVisibleSize: true }) } });
  }

  private onUpstream(data: RawData): void {
    const text = data.toString();
    const id = RESPONSE_ID.exec(text)?.[1];
    if (id !== undefined) {
      if (Number(id) >= OWN_ID_BASE) this.onResponse(JSON.parse(text) as Message);
      else this.client?.send(text);
      return;
    }
    // 拦下的会话上的其他事件 Playwright 会因会话未知而忽略，照常转发
    const method = EVENT_METHOD.exec(text)?.[1];
    if (method && !HANDLED_EVENTS.has(method)) return void this.client?.send(text);
    const m = JSON.parse(text) as Message;
    if (m.id !== undefined && m.id >= OWN_ID_BASE) return this.onResponse(m);
    if (!this.onEvent(m)) this.client?.send(text);
  }

  private onResponse(m: Message): void {
    const p = this.pending.get(m.id!);
    this.pending.delete(m.id!);
    if (m.error) p?.reject(new Error(m.error.message));
    else p?.resolve(m.result);
  }

  /** 处理了的事件返回 true，不转给 Playwright */
  private onEvent(m: Message): boolean {
    if (m.method === 'Fetch.requestPaused') return this.popups.size > 0 && this.onPopupRequest(m);
    if (m.method === 'Target.attachedToTarget') {
      const { sessionId, targetInfo, waitingForDebugger } = m.params as { sessionId: string; targetInfo: TargetInfo; waitingForDebugger: boolean };
      if (this.expectSide === targetInfo.type && !targetInfo.openerId) {
        this.expectSide = null;
        targetInfo.type = 'page';
        this.windowless.add(sessionId);
        void this.overrideIdentity('Emulation.setUserAgentOverride', sessionId);
        this.client?.send(JSON.stringify(m));
        return true;
      }
      // 跨域 iframe、弹出的新窗口：赶在转给 Playwright（它随即放行）之前设好身份。放行后再设就晚了，
      // 第一个请求会带着 Chrome 本来的 UA，网站按电脑版返回网页，脚本里看到的却是手机
      if (targetInfo.type === 'page' && waitingForDebugger && targetInfo.openerId && this.takePopup) {
        // 直接带地址的、先开空白窗口再换地址的都一样：拦在它发出第一个网页请求之前
        this.popups.set(sessionId, { targetId: targetInfo.targetId, opener: targetInfo.openerId, playwright: false });
        void this.send('Fetch.enable', { patterns: [{ urlPattern: 'http*', resourceType: 'Document' }] }, sessionId).catch(() => undefined);
      }
      if (targetInfo.type === 'page' && waitingForDebugger && this.worker && this.inScope(targetInfo)) void this.overrideIdentity('Emulation.setUserAgentOverride', sessionId);
      if (targetInfo.type === 'iframe' && (!this.worker || this.inScope(targetInfo))) {
        this.frames.add(sessionId);
        void this.setFrameIdentity(sessionId);
      }
      if (!WORKER_TYPES.has(targetInfo.type)) return false;
      void this.onWorker(sessionId, targetInfo, waitingForDebugger, m.sessionId);
      return true;
    }
    if (m.method === 'Target.detachedFromTarget') {
      const { sessionId } = m.params as { sessionId: string };
      this.frames.delete(sessionId);
      this.popups.delete(sessionId);
      this.windowless.delete(sessionId);
      if (!this.hidden.has(sessionId)) return false;
      const worker = this.hidden.get(sessionId);
      this.hidden.delete(sessionId);
      if (worker && this.ownerByTarget.get(worker.targetId) === sessionId) this.ownerByTarget.delete(worker.targetId);
      return true;
    }
    if (m.method === 'Debugger.paused' && m.sessionId && this.hidden.has(m.sessionId)) {
      void this.onPaused(m.sessionId, (m.params as { reason: string }).reason);
      return true;
    }
    // Service Worker 重新启动后又在等调试器；断点还在，放行后停在第一行脚本前重新注入
    if (m.method === 'Inspector.targetReloadedAfterCrash' && m.sessionId && this.hidden.has(m.sessionId)) {
      void this.send('Runtime.runIfWaitingForDebugger', {}, m.sessionId).catch(() => undefined);
      return true;
    }
    return false;
  }

  private send(method: string, params: object = {}, sessionId?: string): Promise<unknown> {
    const upstream = this.upstream;
    if (upstream?.readyState !== WebSocket.OPEN) return Promise.reject(new Error(t('调试连接已断开', 'The debugging connection was lost')));
    const id = ++this.nextId;
    upstream.send(JSON.stringify({ id, method, params, sessionId }));
    return new Promise((resolve, reject) => this.pending.set(id, { resolve, reject }));
  }

  private failPending(): void {
    for (const p of this.pending.values()) p.reject(new Error(t('调试连接已断开', 'The debugging connection was lost')));
    this.pending.clear();
  }

  // ───────── Worker ─────────

  /** parentSessionId 为收到附加通知的会话（浏览器级为空），断开要经它发 */
  private async onWorker(sessionId: string, target: TargetInfo, waiting: boolean, parentSessionId?: string): Promise<void> {
    const detach = () => this.send('Target.detachFromTarget', { sessionId }, parentSessionId).catch(() => undefined);
    // 后到的会话直接断开：断开不放行，Worker 仍等先到的会话注入后放行
    if (this.ownerByTarget.has(target.targetId)) {
      this.hidden.set(sessionId, null);
      return void (await detach());
    }
    if (!this.worker || !this.inScope(target)) {
      this.hidden.set(sessionId, null);
      if (waiting) await this.send('Runtime.runIfWaitingForDebugger', {}, sessionId).catch(() => undefined);
      return void (await detach());
    }
    // Service Worker 闲置后会被浏览器停掉、有事件时在同一个目标上重新启动，不会再次通知附加：
    // 会话与断点一直保留，每次启动都停在第一行脚本前重新注入
    const persistent = target.type === 'service_worker';
    this.ownerByTarget.set(target.targetId, sessionId);
    this.hidden.set(sessionId, { targetId: target.targetId, persistent });
    const send = (method: string, params: object = {}) => this.send(method, params, sessionId).catch(() => undefined);
    // Worker 暂停在脚本加载之前，还没有执行环境，命令要等放行后才执行：
    // 所以先排好命令再放行，用"脚本执行前"断点停在第一行脚本之前注入，与 DevTools 在 Worker 启动时设断点的做法一致
    const queued: Promise<unknown>[] = [];
    if (waiting || persistent) queued.push(send('Debugger.enable'), send('Debugger.setInstrumentationBreakpoint', { instrumentation: 'beforeScriptExecution' }));
    // Worker 里再建的 Worker 也经这个会话通知附加
    queued.push(this.setWorkerIdentity(sessionId), send('Target.setAutoAttach', AUTO_ATTACH));
    if (waiting) queued.push(send('Runtime.runIfWaitingForDebugger'));
    // 附加时已在运行：立即补注入；脚本自身防重入，之后断点再停也不会重复改写
    else queued.push(send('Runtime.evaluate', { expression: this.script }));
    await Promise.all(queued);
  }

  /** 不支持的目标（个别 Worker 没有 Network 域）忽略 */
  private setWorkerIdentity(sessionId: string): Promise<unknown> {
    return this.overrideIdentity('Network.setUserAgentOverride', sessionId);
  }

  private async setFrameIdentity(sessionId: string): Promise<void> {
    if (!this.worker) return;
    const { region, touchPoints } = this.worker;
    const send = (method: string, params: object) => this.send(method, params, sessionId).catch(() => undefined);
    await Promise.all([
      this.overrideIdentity('Emulation.setUserAgentOverride', sessionId),
      send('Emulation.setTouchEmulationEnabled', { enabled: touchPoints > 0, maxTouchPoints: touchPoints || undefined }),
      send('Emulation.setTimezoneOverride', { timezoneId: region.timezone ?? '' }),
      send('Emulation.setLocaleOverride', region.locale ? { locale: region.locale } : {}),
    ]);
  }

  private overrideIdentity(method: string, sessionId: string): Promise<unknown> {
    if (!this.worker) return Promise.resolve();
    const { userAgent, platform, userAgentMetadata } = this.worker.identity;
    const { locale } = this.worker.region;
    const params = { userAgent, platform, userAgentMetadata, acceptLanguage: locale ? acceptLanguage(locale) : undefined };
    return this.send(method, params, sessionId).catch(() => undefined);
  }

  /** 停在第一行脚本前：注入后继续；其他原因（页面里的 debugger 语句等）直接继续 */
  private async onPaused(sessionId: string, reason: string): Promise<void> {
    const worker = this.hidden.get(sessionId);
    if (!worker) return;
    const send = (method: string, params: object = {}) => this.send(method, params, sessionId).catch(() => undefined);
    if (reason === 'instrumentation') {
      await send('Runtime.evaluate', { expression: this.script });
      if (!worker.persistent) {
        // 专用 / 共享 Worker 只启动一次，注入后关掉调试，避免之后每段脚本都停一下
        await send('Debugger.removeInstrumentationBreakpoint', { instrumentation: 'beforeScriptExecution' });
        await send('Debugger.resume');
        await send('Debugger.disable');
        return;
      }
    }
    await send('Debugger.resume');
  }
}
