/**
 * Worker 里的身份与指纹。
 *
 * addInitScript 只覆盖页面与 iframe；Worker 里 OffscreenCanvas、WebGL 仍是真实值，
 * 专用 Worker 的 navigator.platform、共享 Worker 与 Service Worker 的 UA 也不跟随页面的模拟。
 * 这里直连浏览器调试端口（扁平协议：Playwright 的 CDPSession 不能向子会话发消息），
 * 自动附加到每个新 Worker 并让它在启动时暂停：设置 UA、注入指纹改写脚本后再放行。
 * 页面与 iframe 只用来继续附加它们创建的 Worker；不在范围内的目标立即放行并断开。
 */
import type { BrowserIdentity } from '../../shared/devices';
import { acceptLanguage, type Region } from '../../shared/network';
import { fingerprintScript, type FingerprintMask } from './fingerprint-mask';

export interface TargetInfo {
  targetId: string;
  type: string;
  browserContextId?: string;
}

export interface WorkerIdentity {
  identity: BrowserIdentity;
  mask: FingerprintMask;
  /** 语言随 UA 覆盖一起设置；时区与 Intl 语言由页面上的覆盖带到同进程的 Worker */
  region: Region;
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

export class WorkerMask {
  private nextId = 0;
  private readonly pending = new Map<number, { resolve(v: unknown): void; reject(e: Error): void }>();
  private script: string;
  /** 已接管的 Worker：targetId → 负责它的会话 */
  private readonly workerByTarget = new Map<string, string>();
  /** 负责 Worker 的会话；persistent 为 Service Worker（会重启，断点常驻）；injected 在首次注入后完成 */
  private readonly workerSessions = new Map<string, { targetId: string; persistent: boolean; injected: Promise<void>; done(): void }>();
  /** 附加着的页面与 iframe 会话 */
  private readonly pageSessions = new Set<string>();

  private constructor(
    private readonly ws: WebSocket,
    private readonly inScope: (target: TargetInfo) => boolean,
    private worker: WorkerIdentity,
  ) {
    this.script = workerScript(worker);
  }

  /** httpEndpoint 为调试端口地址（http://127.0.0.1:端口）；inScope 决定哪些目标归本会话管 */
  static async connect(httpEndpoint: string, inScope: (target: TargetInfo) => boolean, worker: WorkerIdentity): Promise<WorkerMask> {
    const { webSocketDebuggerUrl } = (await (await fetch(`${httpEndpoint}/json/version`)).json()) as { webSocketDebuggerUrl: string };
    const ws = new WebSocket(webSocketDebuggerUrl);
    await new Promise<void>((resolve, reject) => {
      ws.onopen = () => resolve();
      ws.onerror = () => reject(new Error('无法连接浏览器调试端口'));
    });
    const mask = new WorkerMask(ws, inScope, worker);
    ws.onmessage = (e) => mask.onMessage(JSON.parse(String(e.data)) as Message);
    ws.onclose = () => mask.failPending();
    await mask.send('Target.setAutoAttach', AUTO_ATTACH);
    return mask;
  }

  get current(): WorkerIdentity {
    return this.worker;
  }

  /** 机型或语言切换后，之后启动的 Worker 按新身份；附加着的页面同步新身份 */
  update(worker: WorkerIdentity): void {
    this.worker = worker;
    this.script = workerScript(worker);
    for (const sessionId of this.pageSessions) void this.setPageIdentity(sessionId).catch(() => undefined);
    // Service Worker 之后还会重启，请求头的 UA 也跟着换
    for (const [sessionId, w] of this.workerSessions) if (w.persistent) void this.setWorkerIdentity(sessionId);
  }

  /**
   * 页面上每个调试会话都要带同样的 UA 覆盖：navigator.platform 按最后附加的会话取值，
   * 本会话不设置就会把页面的 platform 重置回真实值
   */
  private setPageIdentity(sessionId: string): Promise<unknown> {
    return this.send('Emulation.setUserAgentOverride', this.userAgentOverride(), sessionId);
  }

  private userAgentOverride() {
    const { userAgent, platform, userAgentMetadata } = this.worker.identity;
    const { locale } = this.worker.region;
    return { userAgent, platform, userAgentMetadata, acceptLanguage: locale ? acceptLanguage(locale) : undefined };
  }

  /** 断开后浏览器会放行所有仍在等待的目标 */
  close(): void {
    this.ws.close();
  }

  private send(method: string, params: object = {}, sessionId?: string): Promise<unknown> {
    if (this.ws.readyState !== WebSocket.OPEN) return Promise.reject(new Error('调试连接已断开'));
    const id = ++this.nextId;
    this.ws.send(JSON.stringify({ id, method, params, sessionId }));
    return new Promise((resolve, reject) => this.pending.set(id, { resolve, reject }));
  }

  private failPending(): void {
    for (const p of this.pending.values()) p.reject(new Error('调试连接已断开'));
    this.pending.clear();
  }

  private onMessage(m: Message): void {
    if (m.id !== undefined) {
      const p = this.pending.get(m.id);
      this.pending.delete(m.id);
      if (m.error) p?.reject(new Error(m.error.message));
      else p?.resolve(m.result);
    } else if (m.method === 'Target.attachedToTarget') {
      const { sessionId, targetInfo, waitingForDebugger } = m.params as { sessionId: string; targetInfo: TargetInfo; waitingForDebugger: boolean };
      void this.onAttached(sessionId, targetInfo, waitingForDebugger);
    } else if (m.method === 'Target.detachedFromTarget') {
      const { sessionId } = m.params as { sessionId: string };
      this.pageSessions.delete(sessionId);
      const worker = this.workerSessions.get(sessionId);
      this.workerSessions.delete(sessionId);
      if (worker && this.workerByTarget.get(worker.targetId) === sessionId) this.workerByTarget.delete(worker.targetId);
    } else if (m.method === 'Debugger.paused' && m.sessionId) {
      void this.onPaused(m.sessionId, (m.params as { reason: string }).reason);
    }
  }

  private async onAttached(sessionId: string, target: TargetInfo, waiting: boolean): Promise<void> {
    const inScope = this.inScope(target);
    const isWorker = WORKER_TYPES.has(target.type);
    // 同一个 Worker 可能经浏览器与页面两条路径各附加一次，只由先到的会话处理
    const owner = this.workerByTarget.get(target.targetId);
    if (!inScope || !isWorker || owner) {
      if (inScope && !isWorker) {
        this.pageSessions.add(sessionId);
        await this.setPageIdentity(sessionId).catch(() => undefined);
        await this.send('Target.setAutoAttach', AUTO_ATTACH, sessionId).catch(() => undefined);
      }
      // 后到的会话若先放行，Worker 会在先到的会话设好断点之前开跑、读到真实身份：等它注入完（最多 3 秒）再放行
      const injected = owner ? this.workerSessions.get(owner)?.injected : undefined;
      if (waiting && injected) await Promise.race([injected, new Promise((r) => setTimeout(r, 3000))]);
      if (waiting) await this.send('Runtime.runIfWaitingForDebugger', {}, sessionId).catch(() => undefined);
      // 页面与 iframe 保持附加，以便接管它们之后创建的 Worker
      if (!inScope || isWorker) await this.send('Target.detachFromTarget', { sessionId }).catch(() => undefined);
      return;
    }
    // Service Worker 闲置后会被浏览器停掉、有事件时在同一个目标上重新启动，不会再次通知附加：
    // 断点一直保留，每次启动都停在第一行脚本前重新注入
    const persistent = target.type === 'service_worker';
    this.workerByTarget.set(target.targetId, sessionId);
    let done = () => undefined as void;
    const injected = new Promise<void>((r) => (done = r));
    this.workerSessions.set(sessionId, { targetId: target.targetId, persistent, injected, done });
    const send = (method: string, params: object = {}) => this.send(method, params, sessionId).catch(() => undefined);
    // Service Worker 暂停在脚本加载之前，还没有执行环境，命令要等放行后才执行：
    // 所以先排好命令再放行，用"脚本执行前"断点停在第一行脚本之前注入，与 DevTools 在 Worker 启动时设断点的做法一致
    // Playwright 自己的调试连接也附加着同一个 Worker，不管理的类型（如共享 Worker）会立刻放行，
    // 任何一方放行 Worker 就开跑：断点必须抢在前面设好，所以最先发，UA 等其余命令排在后面（注入的脚本也会改写 navigator）
    const queued: Promise<unknown>[] = [];
    if (waiting || persistent) queued.push(send('Debugger.enable'), send('Debugger.setInstrumentationBreakpoint', { instrumentation: 'beforeScriptExecution' }));
    queued.push(this.setWorkerIdentity(sessionId), send('Target.setAutoAttach', AUTO_ATTACH));
    if (waiting) queued.push(send('Runtime.runIfWaitingForDebugger'));
    // 附加时已在运行（如上次留下的 Service Worker）：立即补注入；脚本自身防重入，之后断点再停也不会重复改写
    else queued.push(send('Runtime.evaluate', { expression: this.script }).then(() => done()));
    await Promise.all(queued);
  }

  /** 不支持的目标（个别 Worker 没有 Network 域）忽略 */
  private setWorkerIdentity(sessionId: string): Promise<unknown> {
    return this.send('Network.setUserAgentOverride', this.userAgentOverride(), sessionId).catch(() => undefined);
  }

  /** 停在第一行脚本前：注入后继续；其他原因（页面里的 debugger 语句等）直接继续 */
  private async onPaused(sessionId: string, reason: string): Promise<void> {
    const worker = this.workerSessions.get(sessionId);
    if (!worker) return;
    const send = (method: string, params: object = {}) => this.send(method, params, sessionId).catch(() => undefined);
    if (reason === 'instrumentation') {
      await send('Runtime.evaluate', { expression: this.script });
      worker.done();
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
