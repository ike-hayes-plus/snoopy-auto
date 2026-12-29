/**
 * 分析模式端到端：打开开关 → 自己用流程登录进去 → 在隐藏页面里旁听 WebSocket 入库、评分 → 看板里能看；用户运行流程时照常收集。需先 pnpm build。
 */
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import electronPath from 'electron';
import { _electron, type ElectronApplication, type Page } from 'playwright-core';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { WebSocketServer } from 'ws';
import { appEnv } from './helpers/app-env';

// 两个页面用同一份；房间要等画面真的渲染、看得见才订阅（同真实页面），不显示的窗口也要能做到
const HALL = `<!doctype html><meta name="viewport" content="width=device-width"><body style="margin:0"><div id="top">大厅</div><ul id="hall"></ul><script>
  const ws = new WebSocket(location.href.replace('http', 'ws'));
  const me = () => JSON.stringify({ ua: navigator.userAgent, platform: navigator.platform, touch: navigator.maxTouchPoints, size: [innerWidth, innerHeight, devicePixelRatio], zone: Intl.DateTimeFormat().resolvedOptions().timeZone, visible: document.visibilityState });
  ws.onopen = () => new IntersectionObserver((list) => list[0].isIntersecting && requestAnimationFrame(() => ws.send(me()))).observe(document.querySelector('#top'));
  ws.onmessage = (e) => { const m = JSON.parse(e.data); if (m.type === 'hall.rooms') hall.innerHTML = Object.keys(m.rooms).map((id) => '<li id="' + id + '">房间 ' + id + '</li>').join(''); };
</script>`;

let server: Server;
let wss: any;
const seenBy: Record<string, { agent: string; me: string }> = {};
const push = (rooms: object) => wss.clients.forEach((c: any) => c.path === '/collect' && c.send(JSON.stringify({ type: 'hall.rooms', rooms })));
let app: ElectronApplication;
let ui: Page;
let open: () => Promise<void>; // 用同一个数据目录启动应用

beforeAll(async () => {
  // 收集的页面要带着主页面登录得到的 cookie 才能打开
  server = createServer((q, r) =>
    q.url === '/' ? r.writeHead(200, { 'content-type': 'text/html' }).end('<!doctype html><meta name="viewport" content="width=device-width"><body style="margin:0"><iframe id="game" src="/hall" style="display:block;border:0;width:100vw;height:100vh"></iframe>') : q.url === '/collect' && !q.headers.cookie?.includes('in=1') ? r.writeHead(403).end() : r.writeHead(200, { 'content-type': 'text/html; charset=utf-8', ...(q.url === '/hall' ? { 'set-cookie': 'in=1; HttpOnly' } : {}) }).end(HALL),
  );
  wss = new WebSocketServer({ server });
  wss.on('connection', (c: any, q: any) => {
    c.path = q.url;
    c.on('message', (m: any) => {
      seenBy[q.url] = { agent: q.headers['user-agent'], me: String(m) };
      c.send(JSON.stringify({ type: 'hall.rooms', rooms: { a: 'XXOX', b: 'OO' } }));
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;

  const dataDir = await mkdtemp(join(tmpdir(), 'test-research-'));
  await mkdir(join(dataDir, 'schemes'));
  await mkdir(join(dataDir, 'packs', 'hall01'), { recursive: true });
  await writeFile(
    join(dataDir, 'packs', 'hall01', 'pack.json'),
    JSON.stringify({
      id: 'hall01',
      name: '大厅包',
      datasets: ['订单'],
      variables: [{ id: 'side', name: '押哪边', value: 'X' }],
      scripts: [
        { id: 'parse', name: '读消息', timing: 'compute', code: "return { list: data.messages.flatMap((m) => Object.entries(JSON.parse(m.text).rooms).map(([code, s]) => ({ code, seq: [...s].map((x) => [x]), live: true }))) };" },
        { id: 'link', name: '大厅地址', timing: 'now', code: "return { url: document.querySelector('#hall li') ? location.origin + '/collect' : '' };" },
        { id: 'spy', name: '页面脚本', timing: 'beforeLoad', scope: 'all', autoInject: true, code: "if (location.pathname === '/collect') auto.log('页面脚本跑到收集页面里了');" },
        { id: 'ready', name: '在大厅', timing: 'now', code: "return { ok: !!document.querySelector('#hall li') };" },
        { id: 'sweep', name: '走一遍', timing: 'now', code: "return { names: Object.fromEntries([...document.querySelectorAll('#hall li')].map((li) => [li.id, li.textContent])) };" },
        { id: 'read', name: '读记录', timing: 'compute', code: "return data.rows.map((r) => ({ id: r.id, vendor: '甲', code: 'a', name: '房间 a', at: r.at, road: [...r.road], index: r.road.length, values: [r.road.at(-1)], act: { mode: r.mode, plan: '固定一边', amount: r.cost, value: r.net, expected: 0 } }));" },
        { id: 'score', name: '评分', timing: 'compute', code: "return data.series.map(({ id, items, at }) => { const w = items.filter(([x]) => x === vars.押哪边).length, l = items.length - w, sum = ['固定一边', items.length, w, l, items.length * 10, (w - l) * 10, 0]; return { id, scores: [sum], slots: [[Math.floor(at.at(-1) / data.slotMs) * data.slotMs, ...sum]] }; });" },
      ],
      panel: { dashboard: { title: '看板', dataset: '订单', value: 'net', amount: 'cost', split: { field: 'mode', values: ['模拟', '实盘'] } } },
      research: { store: 'demo', vendor: '甲', note: '两个房间的说明', units: { source: '房间', series: '组', item: '条' }, messages: '"hall.', fields: ['r'], parse: 'parse', link: 'link', ready: 'ready', sweep: 'sweep', score: 'score', scoreVars: ['押哪边'], kinds: [{ name: '甲类', match: 'a$', base: true }, { name: '乙类', base: false }], kindsLabel: '规则一样的', records: { dataset: '订单', read: 'read' }, intervalMs: 1000, silentMs: 600_000 },
    }),
  );
  await writeFile(
    join(dataDir, 'schemes', 'main01.json'),
    JSON.stringify({
      observeMode: false,
      packs: [{ id: 'hall01', framePath: ['#game'] }], // 同真实页面：主页面上在入口框架里，隐藏页面直接打开里面那一页
      activeFlowId: 'go',
      scripts: [{ id: 'bet', name: '下单', timing: 'compute', code: "await dataset('订单').add({ id: '1', at: Date.now(), road: 'XXOXX', mode: '实盘', cost: 10, net: 10 });" }, { id: 'say', name: '报告', timing: 'compute', code: "log('观察模式：' + (observing ? '是' : '否'));" }],
      flows: [{ id: 'bet', name: '下单', steps: [{ id: 'b', type: 'compute', scriptId: 'bet' }] }, { id: 'go', name: '进大厅', steps: [{ id: 's', type: 'compute', scriptId: 'say' }, { id: 'n', type: 'navigate', url }, { id: 'w', type: 'sleep', durationMs: 4000 }] }],
    }),
  );
  await writeFile(join(dataDir, 'app.json'), JSON.stringify({ version: 1, activeId: 'main01', schemes: [{ id: 'main01', name: '大厅' }] }));
  open = async () => {
    app = await _electron.launch({ executablePath: electronPath as unknown as string, args: [join(import.meta.dirname, '..'), `--user-data-dir=${join(dataDir, 'electron')}`], env: appEnv({ DATA_DIR: dataDir }) });
    ui = await app.firstWindow();
    await ui.getByRole('tab', { name: '运行', exact: true, selected: true }).waitFor(); // 有面板的方案默认打开运行页
    ui.setDefaultTimeout(20_000);
  };
  await open();
}, 60_000);

afterAll(async () => {
  await app?.close();
  wss?.close();
  server?.close();
});

const logs = () => ui.evaluate(() => document.body.innerText);

it('收集、评分、在看板里看；进去的流程按观察模式执行；用户运行流程时照常收集', async () => {
  await ui.evaluate(() => {
    (window as any).seen = [];
    window.api.onLogs((l) => (window as any).seen.push(...l.map((x) => x.message)));
  });
  const seen = () => ui.evaluate(() => ((window as any).seen as string[]).join('\n'));
  const view = () => ui.evaluate(() => window.api.researchView({ since: null, vendor: '', source: '', kind: '*', part: 'all', periods: [] }).then((v) => v.report));
  const state = () => ui.evaluate(() => window.api.getResearchState());
  await ui.getByRole('switch', { name: '分析模式' }).click();
  await expect.poll(async () => (await state()).phase, { timeout: 30_000 }).toBe('collecting');
  expect(await seen()).toContain('观察模式：是');
  expect(await seen()).not.toContain('观察模式：否');
  await expect.poll(async () => (await state()).items).toBe(6);
  // 隐藏页面和主页面报的身份一致；包的页面脚本没有跑进去；窗口没有显示
  expect(seenBy['/collect']).toEqual(seenBy['/hall']);
  expect(await seen()).not.toContain('页面脚本跑到收集页面里了');
  expect(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().filter((w) => w.isVisible()).length)).toBe(1);

  await ui.getByText('正在收集 · 甲 2 房间 · 2 组 · 6 条').waitFor();
  const openBoard = async () => (await Promise.all([app.waitForEvent('window'), ui.getByRole('button', { name: '查看看板' }).click()]))[0];
  let win = await openBoard();
  let board = win.getByRole('main', { name: '看板' });
  await board.getByRole('button', { name: '分析', exact: true }).click();
  await board.getByText('两个房间的说明').waitFor();
  // 统计在单独的进程里算，不占主进程
  await expect.poll(() => app.evaluate(({ app: a }) => a.getAppMetrics().some((m) => m.name === 'research-report' || m.serviceName === 'research-report'))).toBe(true);
  await board.getByText('甲 一共 2 房间 · 2 组 · 6 条（甲类 1、乙类 1）').waitFor();
  expect(await board.getByLabel('类型').locator('option:checked').innerText()).toBe('全部类型'); // 默认不筛选，免得看着像少了数据
  const row = () => board.locator('tbody tr').first().innerText();
  await expect.poll(row).toMatch(/^固定一边\s+6\s+50\.0%\s+0\s/);
  await board.getByLabel('类型').selectOption('乙类');
  await expect.poll(row).toMatch(/^固定一边\s+2\s+0\.0%\s+-100\s/);
  await board.getByLabel('类型').selectOption({ label: '规则一样的' });
  await board.getByLabel('房间', { exact: true }).selectOption('房间 a');
  await expect.poll(row).toMatch(/^固定一边\s+4\s+75\.0%\s+\+50\s+—/);
  const header = board.getByRole('columnheader', { name: '胜率' }).first();
  for (const sorted of ['descending', 'ascending', null]) {
    await header.getByRole('button').click();
    expect(await header.getAttribute('aria-sort')).toBe(sorted);
  }
  await win.screenshot({ path: join(tmpdir(), 'ui-research.png') });
  await board.getByRole('button', { name: '模拟', exact: true }).click();
  await board.getByText('两个房间的说明').waitFor({ state: 'hidden' });
  await win.keyboard.press('Escape').catch(() => undefined);
  await expect.poll(() => win.isClosed()).toBe(true);

  // 用户运行流程：照方案的观察模式（关着）执行，收集不停
  await ui.evaluate(() => window.api.runFlow('go'));
  await expect.poll(seen).toContain('观察模式：否');
  push({ b: 'OOX' });
  await expect.poll(async () => (await view()).items).toBe(7);
  expect(await ui.evaluate(() => window.api.getRunnerState().then((s) => s.status))).toBe('running');
  expect((await state()).phase).toBe('collecting');

  // 自己的记录自动进库：和收集到的前 4 条是同一组，只多出第 5 条，不另起一组；和同一方案放在一起比
  await ui.evaluate(() => window.api.stop());
  await ui.evaluate(() => window.api.runFlow('bet'));
  await expect.poll(async () => (await view()).acts.length).toBe(1);
  expect(await view()).toMatchObject({ series: 2, items: 8, acts: [{ mode: '实盘', name: '固定一边', acted: 1, value: 10 }] });
  win = await openBoard();
  board = win.getByRole('main', { name: '看板' });
  await board.getByRole('button', { name: '分析', exact: true }).click();
  await board.getByLabel('类型').selectOption({ label: '规则一样的' });
  // 刚收的都在一小时内：每个时段都一样
  await expect.poll(() => board.getByRole('region', { name: '各时段对比' }).locator('tbody tr').innerText()).toMatch(/^固定一边(\s+80\.0% 太少 · 5){8}$/);
  await expect.poll(() => board.locator('table').nth(2).locator('tbody tr').first().innerText()).toMatch(/^实盘\s+固定一边\s+1\s+100\.0%\s+\+100\s/);
  expect(await row()).toMatch(/^固定一边\s+5\s/); // 只比规则一样的
  await win.screenshot({ path: join(tmpdir(), 'ui-research.png') });

  // 训练 / 验证：只有同时开始的两组时分不出前后；房间 b 换了新的一组后，新的那组算验证
  await board.getByRole('button', { name: '划分训练 / 验证' }).click();
  await expect.poll(logs).toContain('数据太少，还不能划分');
  push({ b: 'XXXXXX' });
  await expect.poll(async () => (await view()).series).toBe(3);
  await board.getByLabel('类型').selectOption({ label: '全部类型' });
  await board.getByRole('button', { name: '划分训练 / 验证' }).click();
  await board.getByLabel('数据分段').waitFor();
  await expect.poll(row).toMatch(/^固定一边\s+8\s/);
  await board.getByLabel('数据分段').selectOption('test');
  await expect.poll(row).toMatch(/^固定一边\s+6\s[\s\S]*训练段就没过$/);
  await win.screenshot({ path: join(tmpdir(), 'ui-research-split.png') });
  // 等一会儿再点确定：内置浏览器开着时，应用自己的确认框不能被它的连接自动关掉
  win.once('dialog', (d) => setTimeout(() => void d.accept().catch(() => undefined), 1000));
  await board.getByRole('button', { name: '取消划分' }).click();
  await board.getByLabel('数据分段').waitFor({ state: 'hidden' });
  await win.close();

  await ui.getByRole('switch', { name: '分析模式' }).click();
  await expect.poll(async () => (await state()).on).toBe(false);
  expect(await ui.evaluate(() => window.api.getRunnerState().then((s) => s.status))).not.toBe('paused');
  expect(await logs()).not.toContain('分析模式出错');
  await expect.poll(() => [...wss.clients].filter((c: any) => c.path === '/collect').length).toBe(0); // 隐藏页面关掉了
}, 90_000);

it('「分析模式」保持用户最后的选择：重启、关掉浏览器再打开都还开着，用户运行流程后接着收集，不会自己运行；关掉的重启后还是关的', async () => {
  const state = () => ui.evaluate(() => window.api.getResearchState());
  const collecting = () => expect.poll(async () => (await state()).phase, { timeout: 30_000 }).toBe('collecting');
  const toggle = () => ui.getByRole('switch', { name: '分析模式' });
  const restart = async () => {
    await app.close();
    await open();
  };
  await toggle().click();
  await collecting();
  /** 开着，但没有自己去运行流程 */
  const waits = async () => {
    await expect.poll(async () => (await state()).message).toBe('运行流程后开始收集');
    await ui.waitForTimeout(3000);
    expect((await state()).phase).toBe('waiting');
    expect(await ui.evaluate(() => window.api.getRunnerState().then((s) => s.status))).toBe('idle');
  };
  await restart();
  await waits();
  expect(await toggle().getAttribute('aria-checked')).toBe('true');
  await ui.evaluate(() => window.api.openBrowser());
  await ui.evaluate(() => window.api.runFlow('go'));
  await collecting();
  await ui.evaluate(() => window.api.closeBrowser());
  await expect.poll(async () => (await state()).on).toBe(false);
  await ui.evaluate(() => window.api.openBrowser());
  await waits();
  await toggle().click();
  await expect.poll(async () => (await state()).on).toBe(false);
  await restart();
  await ui.waitForTimeout(3000);
  expect((await state()).on).toBe(false);
}, 120_000);
