/**
 * 代理与出口：本地起一个要求认证的 HTTP 代理，它同时扮演目标网站（site.test）和查 IP 服务（check.test）。
 * 页面把自己看到的时区、语言、WebRTC 候选地址报回来，内置浏览器与外部 Chrome 用同一套检查。需先 pnpm build。
 */
import { mkdtemp } from 'node:fs/promises';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import electronPath from 'electron';
import { _electron, type ElectronApplication, type Page } from 'playwright-core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { BrowserState } from '../shared/ipc';
import { AppConfigSchema, BrowserSettingsSchema } from '../shared/types';
import { launchChrome } from '../core/browser/sessions';
import { appEnv } from './helpers/app-env';

interface Report {
  page: Probe;
  worker: Probe;
  candidates: number;
}
interface Probe {
  tz: string;
  lang: string;
  langs: string;
  loc: string;
}

const PROBE = `({ tz: Intl.DateTimeFormat().resolvedOptions().timeZone, lang: navigator.language, langs: navigator.languages.join(','), loc: Intl.DateTimeFormat().resolvedOptions().locale })`;
const PAGE = `<!doctype html><meta charset="utf-8"><body>site<script>
(async () => {
  const worker = await new Promise((r) => { const w = new Worker('/w.js'); w.onmessage = (e) => r(e.data); w.postMessage(1); });
  const pc = new RTCPeerConnection({ iceServers: [] });
  pc.createDataChannel('x');
  const found = [];
  pc.onicecandidate = (e) => e.candidate && e.candidate.candidate && found.push(e.candidate.candidate);
  await pc.setLocalDescription(await pc.createOffer());
  await new Promise((r) => setTimeout(r, 1500));
  pc.close();
  await fetch('/report', { method: 'POST', body: JSON.stringify({ page: ${PROBE}, worker, candidates: found.length }) });
})();
</script></body>`;

/** 网站本身：页面、Worker、回报；代理与直连共用 */
function site(req: IncomingMessage, res: ServerResponse, path: string, reports: Report[]): void {
  if (path === '/w.js') {
    res.writeHead(200, { 'content-type': 'text/javascript' });
    res.end(`onmessage = () => postMessage(${PROBE});`);
  } else if (path === '/report') {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      reports.push(JSON.parse(body) as Report);
      res.end('ok');
    });
  } else if (path === '/slow') {
    // 慢网站：3 秒后才返回页面，用来看加载提示
    setTimeout(() => {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      res.end('<!doctype html><body>slow</body>');
    }, 3000);
  } else {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end(PAGE);
  }
}

interface ProxyFixture {
  url: string;
  /** 经代理的请求：主机、路径、Accept-Language */
  requests: { host: string; path: string; lang?: string }[];
  /** 没带对账号密码、被要求认证的次数 */
  challenged: number;
  reports: Report[];
  close(): Promise<void>;
}

const EXIT = { ip: '203.0.113.7', country: 'PH', timezone: 'Asia/Manila', city: 'Manila' };

function listen(server: Server): Promise<number> {
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve((server.address() as AddressInfo).port)));
}

async function startProxy(user: string, pass: string): Promise<ProxyFixture> {
  const fx: ProxyFixture = { url: '', requests: [], challenged: 0, reports: [], close: async () => undefined };
  const expected = `Basic ${Buffer.from(`${user}:${pass}`).toString('base64')}`;
  const server = createServer((req, res) => {
    if (req.headers['proxy-authorization'] !== expected) {
      fx.challenged++;
      res.writeHead(407, { 'proxy-authenticate': 'Basic realm="test"' });
      return res.end();
    }
    const url = new URL(req.url ?? '/');
    fx.requests.push({ host: url.host, path: url.pathname, lang: req.headers['accept-language'] });
    if (url.host === 'check.test') {
      res.writeHead(200, { 'content-type': 'application/json' });
      return res.end(JSON.stringify(EXIT));
    }
    site(req, res, url.pathname, fx.reports);
  });
  fx.url = `http://127.0.0.1:${await listen(server)}`;
  fx.close = () => new Promise((r) => server.close(() => r()));
  return fx;
}

async function waitFor<T>(get: () => T | undefined, ms = 15_000): Promise<T> {
  const deadline = Date.now() + ms;
  for (;;) {
    const v = get();
    if (v !== undefined) return v;
    if (Date.now() > deadline) throw new Error('等待超时');
    await new Promise((r) => setTimeout(r, 100));
  }
}

let proxy: ProxyFixture;
let direct: { url: string; reports: Report[]; close(): Promise<void> };

beforeAll(async () => {
  proxy = await startProxy('alice', 'p@ss');
  const reports: Report[] = [];
  const server = createServer((req, res) => site(req, res, new URL(req.url ?? '/', 'http://x').pathname, reports));
  direct = { url: `http://127.0.0.1:${await listen(server)}/`, reports, close: () => new Promise((r) => server.close(() => r())) };
});

afterAll(async () => {
  await proxy?.close();
  await direct?.close();
});

describe('内置浏览器', () => {
  let app: ElectronApplication;
  let ui: Page;

  beforeAll(async () => {
    app = await _electron.launch({
      executablePath: electronPath as unknown as string,
      // 单独的 Electron 目录：应用同时只开一个，不隔开的话本机正开着应用时测试里的会马上退出
      args: [join(import.meta.dirname, '..'), `--user-data-dir=${await mkdtemp(join(tmpdir(), 'test-electron-'))}`],
      env: appEnv({ DATA_DIR: await mkdtemp(join(tmpdir(), 'test-data-')) }),
    });
    ui = await app.firstWindow();
    await ui.waitForFunction(() => 'api' in window);
  }, 60_000);

  afterAll(async () => {
    await app?.close();
  });

  /** 两个代理：「测试代理」按 profile 设置，「备用」指向一个不存在的地址；selected 为选中的代理 id（空为直连） */
  const network = (profile: Record<string, string>, selected = 'p1') => ({
    proxies: [
      { id: 'p1', name: '测试代理', ...profile },
      { id: 'p2', name: '备用', proxy: 'http://127.0.0.1:9' },
    ],
    activeProxyId: selected,
    ipCheckUrl: 'http://check.test/json',
  });
  /** 保存配置并打开浏览器；返回打开的错误（成功为空） */
  const open = (network: Record<string, unknown>, url = 'http://site.test/') =>
    ui.evaluate(
      async (c) => {
        const s = (window as any).api;
        await s.closeBrowser();
        await s.saveConfig(c);
        return s.openBrowser().then(
          () => '',
          (e: Error) => e.message,
        );
      },
      AppConfigSchema.parse({
        browser: { kind: 'builtin', pageMode: 'web', url, network },
      }),
    );
  const state = (): Promise<BrowserState> => ui.evaluate(() => (window as any).api.getBrowserState());

  it('经代理访问：认证、出口检查、时区跟随出口、语言、WebRTC 不走代理外', async () => {
    const before = proxy.reports.length;
    const error = await open(network({ proxy: proxy.url, username: 'alice', password: 'p@ss', expectCountry: 'PH', timezone: 'auto', language: 'en-PH' }));
    expect(error).toBe('');
    expect(proxy.challenged).toBeGreaterThan(0); // 先被要求认证，再带上账号密码
    expect((await state()).network).toEqual({ proxy: proxy.url, name: '测试代理', exit: { ip: EXIT.ip, country: 'PH', timezone: 'Asia/Manila' } });

    const report = await waitFor(() => proxy.reports[before]);
    expect(report.page).toEqual({ tz: 'Asia/Manila', lang: 'en-PH', langs: 'en-PH,en', loc: 'en-PH' });
    expect(report.worker).toEqual(report.page);
    expect(report.candidates).toBe(0);
    const pageRequest = proxy.requests.find((r) => r.host === 'site.test' && r.path === '/');
    expect(pageRequest?.lang).toBe('en-PH,en;q=0.9');
    // 先查出口，再打开目标网址
    expect(proxy.requests.findIndex((r) => r.host === 'check.test')).toBeLessThan(proxy.requests.indexOf(pageRequest!));
  }, 60_000);

  it('出口不在期望地区：浏览器不打开，也不访问目标网站', async () => {
    const before = proxy.requests.filter((r) => r.host === 'site.test').length;
    const error = await open(network({ proxy: proxy.url, username: 'alice', password: 'p@ss', expectCountry: 'SG' }));
    expect(error).toContain('不是期望的 SG');
    expect((await state()).open).toBe(false);
    expect(proxy.requests.filter((r) => r.host === 'site.test').length).toBe(before);
  }, 60_000);

  it('代理密码不对、代理连不上：出口检查失败，不会改用直连', async () => {
    expect(await open(network({ proxy: proxy.url, username: 'alice', password: 'wrong' }))).toContain('出口检查失败');
    expect((await state()).open).toBe(false);

    const dead = createServer();
    const port = await listen(dead);
    await new Promise((r) => dead.close(r));
    const before = direct.reports.length;
    expect(await open(network({ proxy: `http://127.0.0.1:${port}` }), direct.url)).toContain('出口检查失败');
    expect((await state()).open).toBe(false);
    expect(direct.reports.length).toBe(before);
  }, 60_000);

  it('切换为直连：代理都还在，但不走代理、不查出口，时区跟随系统，WebRTC 不受限；选中的代理已被删除时不打开', async () => {
    const before = direct.reports.length;
    const checks = proxy.requests.length;
    const profile = { proxy: proxy.url, username: 'alice', password: 'p@ss', timezone: 'Asia/Tokyo', language: 'ja-JP' };
    expect(await open(network(profile, ''), direct.url)).toBe('');
    expect((await state()).network).toEqual({ proxy: null });
    const report = await waitFor(() => direct.reports[before]);
    const system = Intl.DateTimeFormat().resolvedOptions().timeZone;
    expect(report.page.tz).toBe(system);
    expect(report.worker.tz).toBe(system);
    expect(report.candidates).toBeGreaterThan(0);
    expect(proxy.requests.length).toBe(checks);

    expect(await open(network(profile, 'gone'), direct.url)).toContain('选中的代理已被删除');
    expect((await state()).open).toBe(false);
  }, 60_000);

  it('加载提示：页面加载期间显示正在加载哪个网站，加载完消失', async () => {
    expect(await open(network({}, ''), direct.url)).toBe('');
    const status = ui.getByRole('status', { name: '加载中' });
    await expect.poll(() => status.count()).toBe(0);
    const host = new URL(direct.url).host;
    const going = ui.evaluate((u) => (window as any).api.navigate(u), `${direct.url}slow`);
    await expect.poll(() => status.textContent(), { timeout: 2000 }).toBe(`正在加载 ${host}…`);
    expect((await state()).loading).toBe(`正在加载 ${host}…`);
    await going;
    await expect.poll(() => status.count(), { timeout: 5000 }).toBe(0);
    expect((await state()).loading).toBeUndefined();
  }, 60_000);
});

it('外部 Chrome：经认证代理访问，时区与语言在页面和 Worker 一致，WebRTC 只走代理', async () => {
  const before = proxy.reports.length;
  const settings = BrowserSettingsSchema.parse({ kind: 'chrome', pageMode: 'web' });
  const session = await launchChrome(settings, {
    headless: true,
    proxy: { server: proxy.url, scheme: 'http', host: '127.0.0.1', port: Number(new URL(proxy.url).port), username: 'alice', password: 'p@ss', bypass: '' },
    region: { timezone: 'Asia/Manila', locale: 'en-PH' },
  });
  try {
    await session.page.goto('http://site.test/');
    const report = await waitFor(() => proxy.reports[before]);
    expect(report.page).toEqual({ tz: 'Asia/Manila', lang: 'en-PH', langs: 'en-PH,en', loc: 'en-PH' });
    expect(report.worker).toEqual(report.page);
    expect(report.candidates).toBe(0);

    // 运行中改时区（如跟随出口）：新加载的页面与 Worker 随之变化
    await session.setRegion({ timezone: 'Asia/Singapore', locale: 'en-PH' });
    await session.page.reload();
    const after = await waitFor(() => proxy.reports[before + 1]);
    expect(after.page.tz).toBe('Asia/Singapore');
    expect(after.worker.tz).toBe('Asia/Singapore');
  } finally {
    await session.close();
  }
}, 60_000);
