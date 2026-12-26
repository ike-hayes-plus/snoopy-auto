/**
 * 记住登录：Cookie、主页面的 localStorage 与 sessionStorage，按存储分区（方案 + 账号）加密存盘，内置浏览器和外部 Chrome 共用一份。
 * 打开浏览器时放回去，网站没让它失效就不用重新登录；失效了网站照常显示未登录。
 *
 * - 外部 Chrome 每次都是新的，全部放回。
 * - 内置浏览器的分区自己存着有期限的 Cookie 与 localStorage，只补会话 Cookie 与 sessionStorage；
 *   上次用的是外部 Chrome 时分区里的是旧的，整个换掉。
 *
 * 页面存储经调试协议的 DOMStorage 事件跟着记，不在页面里留痕迹；放回时在隔离环境里、页面脚本之前写入，每个来源只放一次
 * （否则网站退出登录清空后刷新，又会被放回去）。Cookie 没有变化事件，定时读。
 */
import { mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { CDPSession } from 'playwright-core';
import type { SecretBox } from '../secrets';
import type { BrowserSession } from './sessions';

type Kind = BrowserSession['kind'];
type Items = Record<string, string>;
type Cookie = Awaited<ReturnType<typeof readCookies>>[number];
interface Saved {
  /** 最后用的是哪种浏览器；没有的是只存了会话 Cookie 的旧文件，当作内置浏览器的 */
  by?: Kind;
  cookies: Cookie[];
  /** 来源 → sessionStorage 内容；最近用过的排在后面 */
  storage: [string, Items][];
  /** 来源 → localStorage 内容 */
  local?: [string, Items][];
  /** localStorage 在外部 Chrome 里记下、还没放回内置浏览器的来源 */
  unsynced?: string[];
}
type StorageId = { storageKey?: string; isLocalStorage: boolean };

/** 只留最近用过的这么多个来源：游戏厂商的域名常换 */
const MAX_ORIGINS = 20;
const SAVE_DELAY_MS = 500;
const COOKIE_POLL_MS = 3000;
/** 关闭时每次读取最多等这么久：页面卡死、浏览器已被用户退出时用上次读到的 */
const LAST_READ_MS = 2000;
const WORLD = 'storage-restore';

const fileOf = (dir: string, partition: string) => join(dir, `${partition.replace(/^persist:/, '')}.enc`);
const readCookies = async (cdp: CDPSession) => (await cdp.send('Network.getAllCookies')).cookies;
const keyOf = (c: Cookie) => JSON.stringify([c.domain, c.path, c.name, c.partitionKey]);

async function setCookie(cdp: CDPSession, c: Cookie): Promise<void> {
  const { name, value, domain, path, secure, httpOnly, sameSite, priority, partitionKey } = c;
  await cdp.send('Network.setCookie', {
    name,
    value,
    path,
    secure,
    httpOnly,
    priority,
    partitionKey,
    url: `${secure ? 'https' : 'http'}://${domain.replace(/^\./, '')}${path}`,
    // 不带点的只属于这一个主机：不传 domain，由 url 决定
    domain: domain.startsWith('.') ? domain : undefined,
    // 旧文件里是小写的，还有 unspecified、no_restriction：当作没指定
    sameSite: sameSite && ['Strict', 'Lax', 'None'].includes(sameSite) ? sameSite : undefined,
    expires: c.session ? undefined : c.expires,
  });
}

export class LoginState {
  private readonly storage: Map<string, Items>;
  private readonly local: Map<string, Items>;
  private readonly unsynced: Set<string>;
  /** 这次打开后还没访问过、待放回的来源 → 要不要连 localStorage 一起放 */
  private readonly pending: Map<string, boolean>;
  /** 待放回的来源 → 当前页面里放回它的加载前脚本 */
  private seeds = new Map<string, string>();
  /** 最近一次读到的 */
  private cookies: Cookie[];
  private written = '';
  private cdp: CDPSession | null = null;
  private timer: NodeJS.Timeout | null = null;
  private poll: NodeJS.Timeout | null = null;
  private saving: Promise<void> = Promise.resolve();
  private closed = false;
  /** 直接读一遍当前页面的存储，不等事件 */
  private readPage: () => Promise<unknown> = () => Promise.resolve();

  private constructor(
    private readonly file: string,
    private readonly box: SecretBox,
    private readonly kind: Kind,
    saved: Saved,
    private readonly onError: (message: string) => void,
  ) {
    this.cookies = saved.cookies;
    this.storage = new Map(saved.storage);
    this.local = new Map(saved.local);
    this.unsynced = new Set(saved.unsynced);
    this.pending = new Map([...this.storage.keys(), ...this.local.keys()].map((o) => [o, this.local.has(o) && (kind === 'chrome' || this.unsynced.has(o))]));
  }

  /** 读出上次保存的状态并放回 Cookie；读不出来（换了密钥、文件损坏）就当没有。要在打开网页之前调用，之后 attach 到页面 */
  static async open(dir: string, partition: string, box: SecretBox, session: BrowserSession, onError: (message: string) => void): Promise<LoginState> {
    const file = fileOf(dir, partition);
    let saved: Saved = { cookies: [], storage: [] };
    try {
      saved = JSON.parse(box.reveal(await readFile(file, 'utf8'))) as Saved;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT') onError((e as Error).message);
    }
    const cdp = await session.cdpSession();
    if (session.kind === 'builtin' && saved.by === 'chrome') await cdp.send('Network.clearBrowserCookies');
    const present = new Set((await readCookies(cdp)).map(keyOf));
    for (const c of saved.cookies) {
      if (!present.has(keyOf(c))) await setCookie(cdp, c).catch((e: Error) => onError(`Cookie ${c.name}: ${e.message}`));
    }
    return new LoginState(file, box, session.kind, saved, onError);
  }

  /** 删掉方案保存的登录（含各账号的） */
  static async removeScheme(dir: string, partition: string): Promise<void> {
    const base = partition.replace(/^persist:/, '');
    const files = await readdir(dir).catch(() => [] as string[]);
    await Promise.all(files.filter((f) => f === `${base}.enc` || f.startsWith(`${base}-`)).map((f) => rm(join(dir, f), { force: true })));
  }

  static remove(dir: string, partition: string): Promise<void> {
    return rm(fileOf(dir, partition), { force: true });
  }

  /** 接到页面上；页面崩溃恢复后换了调试会话，再接一次 */
  async attach(session: BrowserSession): Promise<void> {
    const cdp = await session.cdpSession();
    this.cdp = cdp;
    const seeds = (this.seeds = new Map<string, string>());
    // 主页面的来源：iframe 的存储按所在页面分区，存储键里带 ^，不记
    const update = (id: StorageId, change: (items: Items) => void) => {
      if (this.cdp !== cdp || this.closed || !id.storageKey || id.storageKey.includes('^')) return;
      const origin = id.storageKey.replace(/\/$/, '');
      const all = id.isLocalStorage ? this.local : this.storage;
      const items = all.get(origin) ?? {};
      change(items);
      all.delete(origin);
      if (id.isLocalStorage && this.kind === 'chrome') this.unsynced.add(origin);
      // localStorage 清空了也要记住：换到内置浏览器时那边也得清空
      if (id.isLocalStorage || Object.keys(items).length) all.set(origin, items);
      this.schedule();
    };
    const clear = (items: Items) => Object.keys(items).forEach((k) => delete items[k]);
    const read = (origin: string, isLocalStorage: boolean) => {
      const storageId = { storageKey: `${origin}/`, isLocalStorage };
      return cdp
        .send('DOMStorage.getDOMStorageItems', { storageId })
        .then(({ entries }) => update(storageId, (s) => (clear(s), Object.assign(s, Object.fromEntries(entries as [string, string][])))))
        .catch(() => undefined); // 页面已经跳走
    };
    this.readPage = async () => {
      const origin = (await cdp.send('Page.getFrameTree')).frameTree.frame.securityOrigin;
      if (origin.startsWith('http') && !this.pending.has(origin)) await Promise.all([read(origin, true), read(origin, false)]);
    };
    cdp.on('DOMStorage.domStorageItemAdded', (e) => update(e.storageId, (s) => void (s[e.key] = e.newValue)));
    cdp.on('DOMStorage.domStorageItemUpdated', (e) => update(e.storageId, (s) => void (s[e.key] = e.newValue)));
    cdp.on('DOMStorage.domStorageItemRemoved', (e) => update(e.storageId, (s) => void delete s[e.key]));
    cdp.on('DOMStorage.domStorageItemsCleared', (e) => update(e.storageId, clear));
    cdp.on('Page.frameNavigated', ({ frame }) => {
      const origin = frame.securityOrigin;
      if (frame.parentId || !origin.startsWith('http')) return;
      const id = seeds.get(origin);
      if (id) {
        seeds.delete(origin);
        // 放回过 localStorage 的，内置浏览器分区里的就是新的了
        if (this.pending.get(origin) && this.kind === 'builtin') this.unsynced.delete(origin);
        this.pending.delete(origin);
        void cdp.send('Page.removeScriptToEvaluateOnNewDocument', { identifier: id }).catch(() => undefined);
      }
      // 事件只说变了什么，页面里原有的读一次
      void read(origin, true);
    });
    await cdp.send('Page.enable');
    await cdp.send('DOMStorage.enable');
    for (const [origin, withLocal] of this.pending) {
      const fill = (name: string, items: Items = {}) => `for (const [k, v] of Object.entries(${JSON.stringify(items)})) ${name}.setItem(k, v);`;
      const source = `if (top === window && location.origin === ${JSON.stringify(origin)}) {
        if (!sessionStorage.length) ${fill('sessionStorage', this.storage.get(origin))}
        ${withLocal ? `localStorage.clear(); ${fill('localStorage', this.local.get(origin))}` : ''}
      }`;
      const { identifier } = await cdp.send('Page.addScriptToEvaluateOnNewDocument', { source, worldName: WORLD });
      seeds.set(origin, identifier);
    }
    this.poll ??= setInterval(() => void this.save(), COOKIE_POLL_MS);
  }

  /** 清除网站数据：清掉浏览器里的，也忘掉所有记下的 */
  async clear(): Promise<void> {
    const cdp = this.cdp;
    for (const identifier of this.seeds.values()) await cdp?.send('Page.removeScriptToEvaluateOnNewDocument', { identifier }).catch(() => undefined);
    this.seeds.clear();
    this.pending.clear();
    await cdp?.send('Runtime.evaluate', { expression: 'sessionStorage.clear()' }).catch(() => undefined);
    for (const origin of this.local.keys()) await cdp?.send('Storage.clearDataForOrigin', { origin, storageTypes: 'all' }).catch(() => undefined);
    await cdp?.send('Network.clearBrowserCookies').catch(() => undefined);
    this.cookies = [];
    this.storage.clear();
    this.local.clear();
    this.unsynced.clear();
    await this.save();
  }

  /** 关闭浏览器之前调用：停止记录，写完最后的改动 */
  async close(): Promise<void> {
    if (this.closed) return;
    // 刚存进去的，事件可能还没到（机器忙时）
    await Promise.race([this.readPage().catch(() => undefined), new Promise((r) => setTimeout(r, LAST_READ_MS))]);
    this.closed = true;
    if (this.timer) clearTimeout(this.timer);
    if (this.poll) clearInterval(this.poll);
    await this.save();
  }

  private schedule(): void {
    this.timer ??= setTimeout(() => {
      this.timer = null;
      void this.save();
    }, SAVE_DELAY_MS);
  }

  private save(): Promise<void> {
    this.saving = this.saving
      .then(async () => {
        const { cdp } = this;
        if (!cdp) return; // 还没接到页面上：没有新的可存
        this.cookies = await Promise.race([readCookies(cdp), new Promise<Cookie[]>((r) => setTimeout(r, LAST_READ_MS, this.cookies))]).catch(() => this.cookies);
        const saved: Saved = {
          by: this.kind,
          cookies: this.cookies,
          storage: [...this.storage].slice(-MAX_ORIGINS),
          local: [...this.local].slice(-MAX_ORIGINS),
          unsynced: [...this.unsynced],
        };
        const text = JSON.stringify(saved);
        if (text === this.written) return;
        await mkdir(join(this.file, '..'), { recursive: true });
        await writeFile(`${this.file}.tmp`, this.box.seal(text), { mode: 0o600 });
        await rename(`${this.file}.tmp`, this.file);
        this.written = text;
      })
      .catch((e: Error) => this.onError(e.message));
    return this.saving;
  }
}
