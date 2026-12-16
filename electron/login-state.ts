/**
 * 记住登录：浏览器一关就没的两样——会话 Cookie 与主页面的 sessionStorage——按存储分区（方案 + 账号）加密存盘，
 * 下次打开时放回去，网站没让它失效就不用重新登录；失效了网站照常显示未登录。Cookie（有期限的）与本地存储由分区自己保存。
 *
 * sessionStorage 经调试协议的 DOMStorage 事件跟着记，不在页面里留痕迹；放回时在隔离环境里、页面脚本之前写入，每个来源只放一次
 * （否则网站退出登录清空后刷新，又会被放回去）。
 */
import { mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Cookie, Session } from 'electron';
import type { CDPSession } from 'playwright-core';
import type { SecretBox } from '../core/secrets';

type Items = Record<string, string>;
interface Saved {
  cookies: Cookie[];
  /** 来源 → sessionStorage 内容；最近用过的排在后面 */
  storage: [string, Items][];
}

/** 只留最近用过的这么多个来源：游戏厂商的域名常换 */
const MAX_ORIGINS = 20;
const SAVE_DELAY_MS = 500;
const WORLD = 'storage-restore';

const fileOf = (dir: string, partition: string) => join(dir, `${partition.replace(/^persist:/, '')}.enc`);

export class LoginState {
  private readonly storage: Map<string, Items>;
  /** 这次打开后还没访问过、待放回的来源 */
  private readonly pending: Set<string>;
  private cdp: CDPSession | null = null;
  private timer: NodeJS.Timeout | null = null;
  private saving: Promise<void> = Promise.resolve();
  private closed = false;

  private constructor(
    private readonly file: string,
    private readonly box: SecretBox,
    private readonly ses: Session,
    saved: Saved,
    private readonly onError: (message: string) => void,
  ) {
    this.storage = new Map(saved.storage);
    this.pending = new Set(this.storage.keys());
    ses.cookies.on('changed', this.cookieChanged);
  }

  /** 读出上次保存的状态并放回会话 Cookie；读不出来（换了密钥、文件损坏）就当没有 */
  static async open(dir: string, partition: string, box: SecretBox, ses: Session, onError: (message: string) => void): Promise<LoginState> {
    const file = fileOf(dir, partition);
    let saved: Saved = { cookies: [], storage: [] };
    try {
      saved = JSON.parse(box.reveal(await readFile(file, 'utf8'))) as Saved;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT') onError((e as Error).message);
    }
    const key = (c: Cookie) => `${c.domain}|${c.path}|${c.name}`;
    const present = new Set((await ses.cookies.get({})).map(key));
    for (const c of saved.cookies) {
      if (present.has(key(c))) continue;
      const url = `${c.secure ? 'https' : 'http'}://${c.domain?.replace(/^\./, '')}${c.path}`;
      await ses.cookies
        .set({ url, name: c.name, value: c.value, domain: c.hostOnly ? undefined : c.domain, path: c.path, secure: c.secure, httpOnly: c.httpOnly, sameSite: c.sameSite })
        .catch((e: Error) => onError(`Cookie ${c.name}: ${e.message}`));
    }
    return new LoginState(file, box, ses, saved, onError);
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
  async attach(cdp: CDPSession): Promise<void> {
    this.cdp = cdp;
    const seeds = new Map<string, string>();
    // 主页面的来源：iframe 的 sessionStorage 按所在页面分区，存储键里带 ^，不记
    const own = (id: { storageKey?: string; isLocalStorage: boolean }) => {
      if (id.isLocalStorage || this.cdp !== cdp || this.closed || !id.storageKey || id.storageKey.includes('^')) return null;
      return id.storageKey.replace(/\/$/, '');
    };
    const update = (id: { storageKey?: string; isLocalStorage: boolean }, change: (items: Items) => void) => {
      const origin = own(id);
      if (!origin) return;
      const items = this.storage.get(origin) ?? {};
      change(items);
      this.storage.delete(origin);
      if (Object.keys(items).length) this.storage.set(origin, items);
      this.schedule();
    };
    cdp.on('DOMStorage.domStorageItemAdded', (e) => update(e.storageId, (s) => void (s[e.key] = e.newValue)));
    cdp.on('DOMStorage.domStorageItemUpdated', (e) => update(e.storageId, (s) => void (s[e.key] = e.newValue)));
    cdp.on('DOMStorage.domStorageItemRemoved', (e) => update(e.storageId, (s) => void delete s[e.key]));
    cdp.on('DOMStorage.domStorageItemsCleared', (e) => update(e.storageId, (s) => Object.keys(s).forEach((k) => delete s[k])));
    cdp.on('Page.frameNavigated', ({ frame }) => {
      const id = seeds.get(frame.securityOrigin);
      if (frame.parentId || !id) return;
      seeds.delete(frame.securityOrigin);
      this.pending.delete(frame.securityOrigin);
      void cdp.send('Page.removeScriptToEvaluateOnNewDocument', { identifier: id }).catch(() => undefined);
    });
    await cdp.send('Page.enable');
    await cdp.send('DOMStorage.enable');
    for (const origin of this.pending) {
      const source = `if (top === window && location.origin === ${JSON.stringify(origin)} && !sessionStorage.length) for (const [k, v] of Object.entries(${JSON.stringify(this.storage.get(origin) ?? {})})) sessionStorage.setItem(k, v);`;
      const { identifier } = await cdp.send('Page.addScriptToEvaluateOnNewDocument', { source, worldName: WORLD });
      seeds.set(origin, identifier);
    }
  }

  /** 清除网站数据：忘掉所有记下的内容 */
  clear(): void {
    this.storage.clear();
    this.schedule();
  }

  /** 浏览器关闭：停止记录，写完最后的改动 */
  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    this.ses.cookies.off('changed', this.cookieChanged);
    if (this.timer) clearTimeout(this.timer);
    await this.save();
  }

  private readonly cookieChanged = (_e: unknown, cookie: Cookie): void => {
    if (cookie.session) this.schedule();
  };

  private schedule(): void {
    this.timer ??= setTimeout(() => {
      this.timer = null;
      void this.save();
    }, SAVE_DELAY_MS);
  }

  private save(): Promise<void> {
    this.saving = this.saving
      .then(async () => {
        const saved: Saved = { cookies: (await this.ses.cookies.get({})).filter((c) => c.session), storage: [...this.storage].slice(-MAX_ORIGINS) };
        await mkdir(join(this.file, '..'), { recursive: true });
        await writeFile(`${this.file}.tmp`, this.box.seal(JSON.stringify(saved)), { mode: 0o600 });
        await rename(`${this.file}.tmp`, this.file);
      })
      .catch((e: Error) => this.onError(e.message));
    return this.saving;
  }
}
