/**
 * 界面端到端：预置配置启动应用，经界面打开内置浏览器、运行流程、采集回填。需先 pnpm build。
 */
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readdir, readFile, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import electronPath from 'electron';
import { strToU8, unzipSync, zipSync } from 'fflate';
import { _electron, type ElectronApplication, type Locator, type Page } from 'playwright-core';
import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest';
import { IPC } from '../shared/ipc';
import type { AppConfig } from '../shared/types';
import { demoConfig } from './fixtures/demo-config';
import { startFixtures, type FixtureServers } from './fixtures/server';
import { appEnv } from './helpers/app-env';
import { layerPage } from './helpers/layer';

let fx: FixtureServers;
let app: ElectronApplication;
let ui: Page;
let dataDir: string;
/** 假的 Telegram：token 是 12:good 才认；say 为用户在手机上发的话 */
const telegram = {
  sent: [] as { chat_id: string; text: string }[],
  inbox: [] as object[],
  update: 1,
  /** 正在等消息的请求有几个：应用刚开始听时会先丢掉以前的，等它听上了再发 */
  waiting: 0,
  say: (text: string) => void telegram.inbox.push({ update_id: telegram.update++, message: { chat: { id: 77, first_name: '小明' }, from: { id: 77 }, date: Math.floor(Date.now() / 1000), text } }),
  tap: (data: string) => void telegram.inbox.push({ update_id: telegram.update++, callback_query: { id: 'q', from: { id: 77 }, data, message: { chat: { id: 77, first_name: '小明' } } } }),
  server: createServer((req, res) => {
    let body = '';
    req.on('data', (d) => (body += d));
    req.on('end', async () => {
      const good = req.url!.startsWith('/bot12:good/');
      const args = JSON.parse(body || '{}');
      let result: unknown = true;
      if (good && req.url!.endsWith('/sendMessage')) telegram.sent.push(args);
      if (good && req.url!.endsWith('/getUpdates')) {
        if (args.timeout) telegram.waiting++;
        for (let i = 0; args.timeout && !telegram.inbox.length && !res.destroyed && i < 100; i++) await new Promise((r) => setTimeout(r, 50));
        if (args.timeout) telegram.waiting--;
        result = res.destroyed ? [] : args.timeout === 0 ? [] : telegram.inbox.splice(0);
      }
      res.writeHead(good ? 200 : 401, { 'content-type': 'application/json' });
      res.end(JSON.stringify(good ? { ok: true, result } : { ok: false, description: 'Unauthorized' }));
    });
  }),
  start: () => new Promise<string>((done) => telegram.server.listen(0, '127.0.0.1', () => done(`http://127.0.0.1:${(telegram.server.address() as AddressInfo).port}`))),
};
const shot = (name: string) => join(tmpdir(), name);

beforeAll(async () => {
  fx = await startFixtures();
  dataDir = await mkdtemp(join(tmpdir(), 'test-ui-'));
  const config = demoConfig(fx.host);
  config.browser.url = '{{host}}/index.html';
  config.activeFlowId = 'main';
  await mkdir(join(dataDir, 'schemes'));
  await writeFile(join(dataDir, 'schemes', 'demo01.json'), JSON.stringify(config));
  // 子流程方案：分别调用本方案、包里的流程（「编辑」按钮的用例用）
  // 包是 packs/<id>/ 文件夹；手写的 pack.json 里可以直接写脚本代码
  await mkdir(join(dataDir, 'packs', 'sub01'), { recursive: true });
  await mkdir(join(dataDir, 'packs', 'lib01'), { recursive: true });
  await writeFile(join(dataDir, 'packs', 'sub01', 'pack.json'), JSON.stringify({ id: 'sub01', name: '子包', flows: [{ id: 'other', name: '包里另一个' }, { id: 'inner', name: '包里的流程' }] }));
  // 从库里选的变量（说明随所选的库变化的用例用）
  await mkdir(join(dataDir, 'packs', 'mode01'), { recursive: true });
  await writeFile(
    join(dataDir, 'packs', 'mode01', 'pack.json'),
    JSON.stringify({
      id: 'mode01',
      name: '模式包',
      scripts: [
        { id: 'fast', name: '模式·快速', timing: 'library', code: '// 库「模式·快速」：最多等 {超时} 秒。\n// 参数：快速·超时\nexports.x = 1;' },
        { id: 'full', name: '模式·完整', timing: 'library', code: '// 库「模式·完整」：每一步都核对。\nexports.x = 1;' },
        // 每一单两种方法都算：快速看输赢，完整反着来
        { id: 'tables', name: '读对照', timing: 'compute', code: 'return data.rows.filter((r) => r.net).map((r) => ({ id: r.id, source: r.plan, name: r.plan + "桌", at: r.at, won: { 快速: r.net > 0, 完整: r.net < 0 } }))' },
        { id: 'again', name: '跟着清零', timing: 'compute', code: 'return "从头数"' },
        { id: 'ask', name: '先问', timing: 'compute', code: 'return { confirm: "真的要做吗", run: "sure" }' },
        { id: 'sure', name: '真的做', timing: 'compute', code: 'return { message: "做好了" }' },
        { id: 'go', name: '去', timing: 'compute', code: 'const i = data.input; return i.confirmed ? { message: "去" + i.name + (i.running ? "" : "，流程没在跑") } : { confirm: "刚离开" + i.name + "，还去吗？" }' },
      ],
      variables: [
        { id: 'mode', name: '模式', kind: 'library', prefix: '模式·', value: '模式·快速', description: '选一个模式' },
        { id: 'timeout', name: '快速·超时', kind: 'number', value: '5' },
        { id: 'avoid', name: '不要的', kind: 'select', multiple: true, options: ['甲', '乙', '丙'] },
        { id: 'deep', name: '深度', value: '3', showWhen: { name: '模式', value: '模式·完整' } },
        { id: 'rare', name: '少用', value: '1' },
        { id: 'base', name: '本金', kind: 'number', value: '96000' },
        { id: 'cap', name: '上限', kind: 'number', value: '4800', percentOf: '本金' },
        { id: 'more', name: '补细节', kind: 'select', value: '是', options: ['是', '否'] },
      ],
      research: { store: 'mode', vendor: 'V', messages: 'x', fields: ['r'], details: { when: { name: '补细节', value: '是' } } },
      datasets: ['订单'],
      panel: {
        dashboard: {
          title: '订单看板', dataset: '订单', onReset: 'again', account: 'who', unit: '单', acted: '下单', time: 'at', value: 'net', amount: 'cost', expected: 'ev', variance: 'var', reason: 'why',
          split: { field: 'mode', values: ['模拟', '实盘'] },
          filters: [{ field: 'plan', label: '方案' }],
          groups: [{ label: '按方案', field: 'plan', names: { 甲: '甲', 乙: '乙' } }], parts: { group: '按方案' }, report: { split: '模拟', settings: [{ label: '注码', names: ['补细节'] }, { label: '上限', names: ['上限'], score: true }], presets: { 上限: [5000, 9000] } },
          columns: [{ label: '方案', field: 'plan' }, { label: '输赢', field: 'net', format: 'signed' }, { label: '理由', field: 'why', missing: '照常' }],
          compare: { label: '桌台对照', source: '桌台', plan: '方法', read: 'tables', fields: ['plan', 'at', 'net'], few: 2, above: 60, using: '模式', current: { title: '这桌的胜率', data: '桌', key: ['id'], name: 'name' }, go: { label: '去这桌', run: 'go' } },
        },
        sections: [{ title: '设置', controls: ['模式', '深度', '不要的', '本金', '上限'] }, { title: '高级', controls: ['少用'], collapsed: true }, { title: '细节', area: 'status', collapsed: false, readouts: [{ label: '细节数据', data: '没有的' }] }, ...Array.from({ length: 40 }, (_, i) => ({ title: `占位 ${i}` }))],
        actions: [{ label: '改回五秒', setVariable: { name: '快速·超时', value: '5' } }, { label: '先问再做', runScript: 'ask' }],
      },
      glossary: [{ term: '重试', text: '失败后再做一次。', group: '基本概念' }],
    }),
  );
  // 看板用的记录：今天 3 单（甲赢、乙输、乙没下），40 天前 1 单，实盘没有
  await mkdir(join(dataDir, 'datasets', 'pack-mode01'), { recursive: true });
  const at = Date.now();
  const orders = [
    { at: at - 40 * 86_400_000, mode: '模拟', plan: '甲', cost: 10, net: 100, ev: -1, var: 100 },
    { at: at - 3, mode: '模拟', plan: '甲', cost: 10, net: 30, ev: -1, var: 100 },
    { at: at - 2, mode: '模拟', plan: '乙', cost: 10, net: -10, ev: -1, var: 100 },
    { at: at - 1, mode: '模拟', plan: '乙', cost: 0, why: '没有信号' },
    { at: at - 50 * 86_400_000, mode: '模拟', plan: '丙', cost: 10, net: -1000, ev: -1, var: 100, who: '别的账号' },
  ];
  await writeFile(join(dataDir, 'datasets', 'pack-mode01', '订单.jsonl'), orders.map((row, i) => JSON.stringify({ id: `o${i}`, at: row.at, up: row.at, src: 'subf01', row: { id: `o${i}`, who: '我的账号', ...row } })).join('\n') + '\n');
  // 带脚本的包（脚本列表里包的脚本只读、可试运行的用例用）
  await writeFile(
    join(dataDir, 'packs', 'lib01', 'pack.json'),
    JSON.stringify({
      id: 'lib01',
      name: '工具包',
      scripts: [
        { id: 'util', name: '判定', timing: 'library', code: 'return { ready: (d) => !!d.result };' },
        { id: 'rec', name: '结果记录', timing: 'compute', code: "if (!lib('判定').ready(data)) return skip('还没有结果');\nreturn true;" },
      ],
    }),
  );
  await writeFile(
    join(dataDir, 'schemes', 'subf01.json'),
    JSON.stringify({
      packs: [{ id: 'sub01' }, { id: 'mode01' }],
      accounts: [{ id: 'mine', name: '我的账号' }, { id: 'other', name: '别的账号' }],
      activeFlowId: 'main',
      flows: [
        {
          id: 'main',
          name: '主流程',
          steps: [
            { id: 'a', type: 'runFlow', name: '调本方案', flowId: 'helper' },
            { id: 'b', type: 'runFlow', name: '调包', flowId: 'sub01:inner' },
          ],
        },
        { id: 'helper', name: '辅助流程' },
      ],
    }),
  );
  await writeFile(
    join(dataDir, 'app.json'),
    JSON.stringify({ version: 1, activeId: 'demo01', schemes: [{ id: 'demo01', name: '默认方案' }, { id: 'subf01', name: '子流程' }] }),
  );
  app = await _electron.launch({
    executablePath: electronPath as unknown as string,
    args: [join(import.meta.dirname, '..'), `--user-data-dir=${join(dataDir, 'electron')}`],
    env: appEnv({ DATA_DIR: dataDir, TELEGRAM_URL: await telegram.start() }),
  });
  ui = await app.firstWindow();
  await ui.getByText('环境与变量配置').waitFor();
  // GitHub 的机器屏幕只有 1024×768，窗口会被压窄、顶栏的文字和按钮收起来；宽度可以超出屏幕，统一成 1440
  await app.evaluate(({ BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows().find((w) => !w.webContents.getURL().startsWith('about:'))!;
    win.setContentSize(1440, win.getContentSize()[1]!);
  });
  // 操作找不到目标时报错指出是哪个控件，而不是一直等到用例超时
  ui.setDefaultTimeout(15_000);
}, 60_000);

// 失败时打印应用日志尾部与界面文字，便于排查只在 CI 上出现的问题
beforeEach(({ onTestFailed }) => {
  onTestFailed(async () => {
    const dir = join(dataDir, 'logs');
    const file = (await readdir(dir).catch(() => [])).sort().at(-1);
    const log = file ? (await readFile(join(dir, file), 'utf8')).split('\n').slice(-40).join('\n') : '（无日志）';
    const body = await ui.locator('body').innerText({ timeout: 2000 }).catch((e: Error) => e.message);
    console.log(`── 应用日志（末 40 行）──\n${log}\n── 界面文字（末 3000 字）──\n${body.slice(-3000)}`);
  });
});

afterAll(async () => {
  await app?.close().catch(() => undefined);
  await fx?.close();
  telegram.server.close();
});

/** 内嵌视图对应的 Playwright 页面 */
const viewPage = async () => {
  for (let i = 0; i < 50; i++) {
    const p = app.windows().find((w) => w.url().startsWith(fx.host));
    if (p) return p;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error('未找到内嵌页面');
};

/** 当前方案的配置文件 */
const savedConfig = async (): Promise<AppConfig> => {
  const index = JSON.parse(await readFile(join(dataDir, 'app.json'), 'utf8')) as { activeId: string };
  return JSON.parse(await readFile(join(dataDir, 'schemes', `${index.activeId}.json`), 'utf8'));
};

/** 主界面与内嵌视图合成的整窗截图（原生视图不在主界面截图里） */
async function captureWindow(name: string) {
  const shots = await app.evaluate(async ({ BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows().find((w) => !w.webContents.getURL().startsWith('about:'))!;
    const v = win.contentView.children[0] as Electron.WebContentsView | undefined;
    const [width, height] = win.getContentSize();
    return {
      ui: (await win.webContents.capturePage()).toDataURL(),
      view: v ? (await v.webContents.capturePage()).toDataURL() : '',
      bounds: v?.getBounds(),
      size: { width, height },
    };
  });
  const png = await ui.evaluate(async (s) => {
    const load = (src: string) => new Promise<HTMLImageElement>((r) => { const i = new Image(); i.onload = () => r(i); i.src = src; });
    const c = document.createElement('canvas');
    c.width = s.size.width!;
    c.height = s.size.height!;
    const g = c.getContext('2d')!;
    g.drawImage(await load(s.ui), 0, 0, c.width, c.height);
    if (s.view && s.bounds) g.drawImage(await load(s.view), s.bounds.x, s.bounds.y, s.bounds.width, s.bounds.height);
    return c.toDataURL('image/png').split(',')[1]!;
  }, shots);
  await writeFile(shot(name), Buffer.from(png, 'base64'));
}

async function captureView(name: string) {
  const b64 = await app.evaluate(async ({ BrowserWindow }) => {
    const v = BrowserWindow.getAllWindows().find((w) => !w.webContents.getURL().startsWith('about:'))!.contentView.children[0] as Electron.WebContentsView | undefined;
    return v ? (await v.webContents.capturePage()).toPNG().toString('base64') : '';
  });
  if (b64) await writeFile(shot(name), Buffer.from(b64, 'base64'));
}

/** 打开顶栏的「浏览器」面板；按 Esc 或点外面关闭 */
const goto = (page: '运行' | '配置') => ui.getByRole('tab', { name: page, exact: true }).click();
const browserMenu = () => ui.getByRole('button', { name: '浏览器设置' }).click();

it('初始界面展示预置配置', async () => {
  await ui.screenshot({ path: shot('ui-initial.png') });
  await expect(ui.getByText('账号框').count()).resolves.toBeGreaterThan(0);
  await expect(ui.getByText('领奖按钮').count()).resolves.toBeGreaterThan(0);
  await expect(ui.getByRole('tab', { name: '登录领奖' }).count()).resolves.toBe(1);
});

it('打开内置浏览器后组件状态变为已就绪', async () => {
  const layer = await layerPage(app);
  expect(await ui.getByRole('button', { name: '画框采集' }).count()).toBe(0); // 默认折叠
  await ui.getByRole('button', { name: '展开Canvas 组件' }).click();
  await ui.getByRole('button', { name: '打开', exact: true }).click();
  await ui.getByText('已就绪').first().waitFor({ timeout: 15_000 });
  // 显示比例为“适应”时，下拉里显示实际比例
  await browserMenu();
  await expect.poll(() => layer.getByLabel('显示比例').locator('option[value="fit"]').textContent()).toMatch(/^适应\d+%$/);
  await layer.screenshot({ path: shot('ui-browser-menu.png') });
  await layer.keyboard.press('Escape');
  await ui.screenshot({ path: shot('ui-opened.png') });
}, 30_000);

it('配置页左列各块：变量和账号默认展开，折叠后记在本机', async () => {
  const add = ui.getByRole('button', { name: '添加变量' });
  await ui.getByRole('button', { name: '折叠环境与变量配置' }).click();
  await ui.getByLabel('变量名', { exact: true }).first().waitFor({ state: 'detached' });
  expect(await add.isVisible()).toBe(true); // 标题行的按钮还在
  await expect.poll(() => ui.evaluate(() => localStorage.getItem('variablesOpen'))).toBe('0');
  await ui.getByRole('button', { name: '展开环境与变量配置' }).click();
  await ui.getByLabel('变量名', { exact: true }).first().waitFor();
  await ui.getByRole('button', { name: '折叠账号', exact: true }).waitFor();
  expect(await ui.getByRole('button', { name: '展开会话保持与通知' }).count()).toBe(1);
});

it('点击开始，步骤全部完成', async () => {
  await ui.getByRole('button', { name: '开始', exact: true }).click();
  await ui.getByText('流程「登录领奖」执行完成').waitFor({ timeout: 30_000 });
  await expect(ui.getByText('已完成').count()).resolves.toBe(8);
  await ui.screenshot({ path: shot('ui-run.png') });
  await captureView('ui-view-run.png');
  await captureWindow('ui-window-run.png');
}, 40_000);

it('取色器采集回填为新 DOM 组件（含绑定网址）', async () => {
  // 默认折叠，标题上有数量
  expect(await ui.getByRole('button', { name: '取色器采集' }).count()).toBe(0);
  await ui.getByRole('heading', { name: /DOM 组件（绑定网址）\s*\d+ 个/ }).waitFor();
  await ui.getByRole('button', { name: '展开DOM 组件' }).click();
  await ui.getByRole('button', { name: '取色器采集' }).click();
  await ui.getByText('取色器：在页面中点击要采集的元素').waitFor();
  const view = await viewPage();
  // 在页面内模拟一次点击采集（真实点击已在 overlay 端到端测试覆盖）
  await view.evaluate(() => (window as any).__pageKit.send({ ch: 'overlay', id: 0, payload: { type: 'domPicked', selector: '#status', text: '已登录' } }));
  await ui.getByText('已采集 DOM：#status').waitFor();
  await new Promise((r) => setTimeout(r, 600));
  const cfg = await savedConfig();
  expect(cfg.domComponents.at(-1)).toMatchObject({ name: '已登录', selector: '#status', framePath: [], binding: { pattern: '/index.html', matchMode: 'exact' } });
});

it('展开 Canvas 区域进入编辑，页面拖动结果回写配置', async () => {
  await ui.getByText('领奖按钮').first().click();
  await ui.getByText('展开时可在页面上拖动标记框').waitFor();
  await new Promise((r) => setTimeout(r, 1200));
  await captureView('ui-view-editing.png');
  const view = await viewPage();
  const game = view.frames().find((f) => f.url().includes('game.html'))!;
  await game.evaluate(() =>
    (window as any).__pageKit.send({ ch: 'overlay', id: 0, payload: { type: 'regionEdited', id: 'claim', rect: { x: 0.2, y: 0.7, w: 0.6, h: 0.12 }, size: { width: 300, height: 400 } } }),
  );
  await new Promise((r) => setTimeout(r, 800));
  const cfg = await savedConfig();
  expect(cfg.canvasRegions.find((r) => r.id === 'claim')!.rect).toEqual({ x: 0.2, y: 0.7, w: 0.6, h: 0.12 });
  await ui.screenshot({ path: shot('ui-editing.png') });
}, 30_000);

it('H5 内嵌视图中用真实鼠标取色（采集期间鼠标不被模拟成触摸）', async () => {
  await ui.getByRole('button', { name: '取色器采集' }).click();
  await ui.getByText('取色器：在页面中点击要采集的元素').waitFor();
  const view = await viewPage();
  const box = await view.evaluate(() => {
    const r = document.getElementById('ad-close')!.closest('body')!.querySelector('#submit')!.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  });
  const scale: number = await ui.evaluate(async () => (await (window as any).api.getBrowserState()).scale);
  // CDP 输入坐标按缩放后的视图像素解释
  await view.mouse.move(box.x * scale, box.y * scale);
  await view.mouse.click(box.x * scale, box.y * scale);
  await ui.getByText('已采集 DOM：#submit').waitFor({ timeout: 5000 });
  await new Promise((r) => setTimeout(r, 600)); // 等自动保存
  const cfg = await savedConfig();
  expect(cfg.domComponents.some((c) => c.selector === '#submit' && c.id !== 'submit')).toBe(true);
}, 30_000);

it('运行中切换运行页、配置页：画面不动，流程照跑；展开的步骤、日志切回来还在，单步只在配置页', async () => {
  const view = () => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.contentView.children[0]!.getBounds());
  const before = await view();
  const slot = await ui.locator('#view-slot').boundingBox();
  await ui.locator('aside:visible').last().getByRole('button', { name: '编辑' }).first().click();
  const name = ui.getByText('名称（可选，留空自动描述）');
  await name.waitFor();
  const done = async () => (await ui.getByRole('log').getByText('流程「登录领奖」执行完成').count());
  const times = await done();
  await ui.getByRole('button', { name: '开始', exact: true }).click();
  await ui.getByText('运行中', { exact: true }).waitFor();
  await goto('运行');
  await name.waitFor({ state: 'hidden' });
  expect(await ui.getByRole('button', { name: '单步' }).count()).toBe(0);
  expect(await ui.locator('#view-slot').boundingBox()).toEqual(slot);
  await goto('配置');
  await name.waitFor();
  await goto('运行');
  await expect.poll(done, { timeout: 30_000 }).toBe(times + 1);
  expect(await view()).toEqual(before);
  // 动态只列关键的：没有前缀，也没有一步步的进度；最新的在最上面
  const feed = await ui.getByRole('log').innerText();
  expect(feed).toMatch(/^\S+\s+流程「登录领奖」执行完成/);
  expect(feed).not.toMatch(/步骤 \d|已关闭弹窗/);
  await captureWindow('ui-window-page-run.png');
  // 动态收起后只留最新一条，地方让给上面的参数；切走再回来还是收起的
  const card = ui.getByRole('region', { name: '动态' });
  const height = async () => (await card.boundingBox())!.height;
  const full = await height();
  await ui.getByRole('button', { name: '收起动态' }).click();
  expect(await ui.getByRole('log').count()).toBe(0);
  expect(await height()).toBeLessThan(full / 2);
  await captureWindow('ui-window-feed-folded.png');
  await goto('配置');
  await goto('运行');
  await card.getByText('流程「登录领奖」执行完成').waitFor();
  await ui.getByRole('button', { name: '展开动态' }).click();
  expect(await height()).toBe(full);
  await ui.getByRole('button', { name: '完整日志和数据' }).click();
  await ui.getByRole('button', { name: '收起日志与数据' }).click();
  expect(await ui.getByRole('log').count()).toBe(0);
  await ui.getByRole('button', { name: '展开日志与数据' }).click();
  await ui.getByRole('log').waitFor();
  await ui.locator('aside:visible').last().getByRole('button', { name: '编辑' }).first().click();
}, 60_000);

it('收起画面：两列占满窗口，页面大小不变、照常跑流程和截图；采集时放出来，完了收回去；重新载入还是收起的', async () => {
  const view = () => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((w) => !w.webContents.getURL().startsWith('about:'))!.contentView.children[0]!.getBounds());
  const left = async () => Math.round((await ui.locator('aside:visible').first().boundingBox())!.x);
  const size = () => ui.evaluate(() => [innerWidth, innerHeight]);
  const [before, column, win] = [await view(), await left(), await size()];
  const folded = { ...before, x: 1 - before.width };
  // 按钮贴着左列的左边，不压在画面上（画面会盖住它）
  expect(Math.round((await ui.getByRole('button', { name: /不能收起/ }).boundingBox())!.x)).toBe(column);
  // 前面的用例展开了一个区域，在配置页编辑它时不能收
  expect(await ui.getByRole('button', { name: /不能收起/ }).isDisabled()).toBe(true);
  await ui.getByText('领奖按钮').first().click();
  await ui.getByRole('button', { name: '收起画面', exact: true }).click();
  await expect.poll(view).toEqual(folded);
  expect(await left()).toBe(0);
  expect(await size()).toEqual(win);
  expect((await ui.getByRole('button', { name: '展开画面', exact: true }).boundingBox())!.x).toBe(0);
  const right = (await ui.locator('aside:visible').last().boundingBox())!;
  expect(Math.round(right.x + right.width)).toBe(win[0]);
  await ui.screenshot({ path: shot('ui-folded.png') });

  const done = () => ui.getByRole('log').getByText('流程「登录领奖」执行完成').count();
  const times = await done();
  await ui.getByRole('button', { name: '开始', exact: true }).click();
  await expect.poll(done, { timeout: 30_000 }).toBeGreaterThan(times);
  expect(await view()).toEqual(folded);
  expect((await (await viewPage()).screenshot({ timeout: 5000 })).length).toBeGreaterThan(1000);

  await ui.getByRole('button', { name: '取色器采集' }).click();
  await expect.poll(view).toEqual(before);
  expect(await left()).toBe(column);
  expect(await ui.getByRole('button', { name: /不能收起/ }).isDisabled()).toBe(true);
  await ui.getByRole('button', { name: /取消/ }).first().click();
  await expect.poll(view).toEqual(folded);

  await ui.reload();
  await ui.getByRole('button', { name: '展开画面', exact: true }).waitFor();
  await expect.poll(view).toEqual(folded);
  await ui.getByRole('button', { name: '展开画面', exact: true }).click();
  await expect.poll(view).toEqual(before);
  expect(await left()).toBe(column);
}, 60_000);

it('录制：操作追加为当前流程的步骤，复用已有组件；停止后不再记', async () => {
  const before = (await savedConfig()).flows.find((f) => f.name === '登录领奖')!.steps.length;
  await ui.getByRole('button', { name: '录制', exact: true }).click();
  await ui.getByText('录制中：页面上的点击、输入、回车会记成流程的步骤').waitFor();
  const view = await viewPage();
  // 在页面内模拟录下的操作（真实操作的录制已在 overlay 端到端测试覆盖）
  const send = (payload: object) => view.evaluate((p) => (window as any).__pageKit.send({ ch: 'overlay', id: 0, payload: p }), payload);
  await send({ type: 'recorded', action: 'input', selector: '#user', label: 'user', value: 'bob', secret: false });
  await send({ type: 'recorded', action: 'click', selector: '#status', label: '已登录' });
  await ui.getByText('录下：点击「登录状态」').waitFor();
  await ui.getByRole('button', { name: '停止录制' }).click();
  await ui.getByText('录制中：页面上的点击、输入、回车会记成流程的步骤').waitFor({ state: 'detached' });
  await send({ type: 'recorded', action: 'key', key: 'Enter' });
  await new Promise((r) => setTimeout(r, 800));
  const cfg = await savedConfig();
  const steps = cfg.flows.find((f) => f.name === '登录领奖')!.steps;
  expect(steps.length).toBe(before + 2);
  const user = cfg.domComponents.find((c) => c.selector === '#user')!;
  expect(steps.at(-2)).toMatchObject({ type: 'input', componentId: user.id, value: 'bob' });
  expect(steps.at(-1)).toMatchObject({ type: 'click', target: { kind: 'dom', componentId: 'status' } });
  expect(cfg.domComponents.filter((c) => c.selector === '#user')).toHaveLength(1);
}, 30_000);

it('上传文件步骤：点「选择文件…」填入完整路径；下拉选择填选项', async () => {
  const before = await savedConfig();
  const add = (label: string) => ui.locator('select', { has: ui.locator('option', { hasText: /^上传文件$/ }) }).selectOption({ label });
  await add('下拉选择');
  await ui.getByLabel(/^选项/).fill('上海');
  await add('上传文件');
  await app.evaluate(({ dialog }) => void (dialog.showOpenDialog = (async () => ({ canceled: false, filePaths: ['/tmp/甲.png', '/tmp/乙.png'] })) as typeof dialog.showOpenDialog));
  await ui.getByRole('button', { name: '选择文件…' }).last().click();
  await expect.poll(async () => (await savedConfig()).flows.flatMap((f) => f.steps).filter((s) => s.type === 'select' || s.type === 'upload').map((s) => (s.type === 'select' ? s.option : s.type === 'upload' ? s.files : ''))).toEqual(['上海', '/tmp/甲.png\n/tmp/乙.png']);
  // 恢复原来的流程，后面的用例还要用
  await ui.evaluate((c) => (window as any).api.saveConfig(c), before);
  await ui.reload();
  await ui.getByLabel('当前方案', { exact: true }).waitFor();
}, 30_000);

it('脚本弹窗：从模板新建并在当前页执行', async () => {
  const layer = await layerPage(app);
  await ui.getByRole('button', { name: /^脚本/ }).click();
  await layer.getByRole('heading', { name: '脚本' }).waitFor();
  await layer.locator('select').filter({ hasText: '从模板新建…' }).selectOption({ label: '读取页面状态' });
  await layer.getByRole('button', { name: '在当前页执行' }).click();
  await ui.getByText(/脚本「读取页面状态」执行完成，返回：\{"url":"http/).waitFor({ timeout: 5000 });

  await layer.getByRole('button', { name: '完成' }).click();
  await new Promise((r) => setTimeout(r, 600)); // 等自动保存
  const cfg = await savedConfig();
  expect(cfg.scripts.map((s) => s.name)).toContain('读取页面状态');
}, 30_000);

it('对话框策略与区域颜色条件：界面编辑后保存，取当前颜色写入条件', async () => {
  expect(await ui.getByLabel('原生对话框处理方式').count()).toBe(0); // 默认折叠
  await ui.getByRole('button', { name: '展开弹窗关闭' }).click();
  await ui.getByLabel('原生对话框处理方式').selectOption('fail');
  // 在第一条弹窗规则里把识别条件改成区域颜色
  await ui.getByText('广告', { exact: true }).first().click();
  const kind = ui.locator('select').filter({ hasText: 'Canvas 区域颜色' }).first();
  await kind.selectOption('regionColor');
  await ui.locator('select').filter({ hasText: '（请选择 Canvas 区域）' }).first().selectOption('claim');
  await ui.getByRole('button', { name: '取当前颜色' }).click();
  await ui.getByText(/已取区域当前颜色 #[0-9a-f]{6}/).waitFor({ timeout: 5000 });
  await new Promise((r) => setTimeout(r, 600)); // 等自动保存
  const cfg = await savedConfig();
  expect(cfg.dialogs.policy).toBe('fail');
  const detect = cfg.popup.rules[0]!.detect;
  expect(detect).toMatchObject({ kind: 'regionColor', regionId: 'claim' });
  expect((detect as { color: string }).color).toMatch(/^#[0-9a-f]{6}$/);
}, 30_000);

it('运行数据页签：脚本写入后显示值与剩余有效期，可清空', async () => {
  const layer = await layerPage(app);
  await ui.getByRole('button', { name: /^脚本/ }).click();
  await layer.getByRole('button', { name: '新建脚本' }).click();
  await layer.getByRole('button', { name: '立即执行一次', exact: true }).click();
  await layer.getByLabel('脚本代码').fill("await auto.set('round', { id: 42, status: 'open' }, { ttl: 90000 });");
  await layer.getByRole('button', { name: '在当前页执行' }).click();
  await ui.getByText(/脚本「脚本 \d+」执行完成/).waitFor({ timeout: 5000 });
  await layer.getByRole('button', { name: '完成' }).click();

  await ui.getByRole('tab', { name: /运行数据（1）/ }).click();
  await ui.getByText('{"id":42,"status":"open"}').waitFor();
  await ui.getByText(/1 分 \d+ 秒|\d+ 秒/).first().waitFor();
  await ui.getByRole('button', { name: '清空' }).click();
  await ui.getByText('暂无数据', { exact: false }).waitFor();
  await ui.getByRole('tab', { name: '执行日志' }).click();
}, 30_000);

it('数据集页签与表格；观察模式开关与步骤执行控制选项保存', async () => {
  const layer = await layerPage(app);
  await ui.getByRole('button', { name: /^脚本/ }).click();
  await layer.getByRole('button', { name: '新建脚本' }).click();
  await layer.getByRole('button', { name: '立即执行一次', exact: true }).click();
  await layer.getByLabel('脚本代码').fill(
    "const d = auto.dataset('bets'); await d.add({ id: 'r1', side: 'B', amount: 20, net: 19 }); await d.add({ id: 'r2', side: 'P', amount: 30, net: -30 }); await d.add({ id: 'r3', side: 'B', amount: 10, net: 9.5 });",
  );
  await layer.getByRole('button', { name: '在当前页执行' }).click();
  await ui.getByText(/脚本「脚本 \d+」执行完成/).last().waitFor({ timeout: 5000 });
  await layer.getByRole('button', { name: '完成' }).click();

  await ui.getByRole('tab', { name: /数据集（1）/ }).click();
  await ui.getByRole('button', { name: /bets\s*3 条/ }).click();
  await layer.getByRole('heading', { name: '数据集「bets」' }).waitFor();
  await layer.getByRole('cell', { name: 'r1', exact: true }).waitFor();
  await layer.getByRole('cell', { name: '20', exact: true }).waitFor();

  // 统计：按 side 分组、net 合计与累计曲线；筛选后只统计匹配的记录
  await layer.getByRole('button', { name: '统计', exact: true }).click();
  await layer.getByLabel('数值字段').selectOption('net');
  await layer.getByLabel('分组字段').selectOption('side');
  await layer.getByText('net 合计').locator('..').getByText('-1.5', { exact: true }).waitFor();
  await layer.getByText('最大回撤').locator('..').getByText('30', { exact: true }).waitFor();
  await layer.getByRole('img', { name: '累计曲线' }).waitFor();
  await expect.poll(() => layer.getByRole('row').filter({ hasText: /^B/ }).innerText()).toMatch(/^B\s+2\s+66\.7%\s+28\.5/);
  await layer.getByLabel('筛选字段').selectOption('side');
  await layer.getByLabel('筛选值').selectOption('P');
  await layer.getByText('net 合计').locator('..').getByText('-30', { exact: true }).waitFor();
  await layer.getByText('1 / 3', { exact: true }).waitFor();
  await layer.keyboard.press('Escape');
  await ui.getByRole('tab', { name: '执行日志' }).click();

  // 脚本打开观察模式：开关跟着变、存进方案；之后改别的设置不会把它盖回去
  const observe = ui.getByRole('switch', { name: '观察模式', exact: true });
  await ui.evaluate(async () => {
    const a = (window as any).api;
    const { config } = await a.loadConfig();
    config.scripts.push({ id: 'obs', name: '转观察', timing: 'compute', code: 'await observe();' });
    await a.saveConfig(config);
    await a.runScript('obs', 5000);
  });
  await expect.poll(() => observe.getAttribute('aria-checked')).toBe('true');
  await expect.poll(async () => (await savedConfig()).observeMode).toBe(true);
  await observe.click();
  await expect.poll(async () => (await savedConfig()).observeMode).toBe(false);

  // 开关点了立即保存：不等防抖（300 ms），也不受正在改的别的设置拖延
  const at = await ui.evaluate(async () => {
    const w = window as any;
    const start = performance.now();
    (document.querySelector('[role="switch"][aria-label="观察模式"]') as HTMLElement).click();
    while (!(await w.api.loadConfig()).config.observeMode) if (performance.now() - start > 3000) break;
    return performance.now() - start;
  });
  expect(at).toBeLessThan(250);
  await ui.getByText(/观察模式已开启，立即生效/).nth(1).waitFor();
  await ui.locator('aside').last().getByRole('button', { name: '编辑' }).first().click();
  await ui.getByText('受观察模式控制（观察模式下只记日志、不执行）').click();
  await ui.getByLabel('每个键只执行一次').fill('{{data.round.id}}');
  await expect
    .poll(async () => {
      const c = await savedConfig();
      const s = c.flows[0]!.steps[0]!;
      return [c.observeMode, s.observed, s.onceKey];
    })
    .toEqual([true, true, '{{data.round.id}}']);
  await ui.getByText('受观察模式控制（观察模式下只记日志、不执行）').click();
  await ui.getByLabel('每个键只执行一次').fill('');
  await ui.getByRole('switch', { name: '观察模式', exact: true }).click();
  await ui.locator('aside').last().getByRole('button', { name: '编辑' }).first().click();
  await expect.poll(async () => (await savedConfig()).observeMode).toBe(false);
}, 30_000);

it('库与计算脚本：在隔离进程中试运行；死循环超时后结束进程，下次自动重建', async () => {
  const layer = await layerPage(app);
  await ui.getByRole('button', { name: /^脚本/ }).click();
  const dlg = layer.getByRole('dialog', { name: '脚本' });
  await dlg.getByRole('button', { name: '新建脚本' }).click();
  await dlg.getByRole('button', { name: '库', exact: true }).click();
  await dlg.getByLabel('名称', { exact: true }).fill('工具');
  await dlg.getByLabel('脚本代码').fill('exports.double = (x) => x * 2; exports.tag = "t";');
  await dlg.getByRole('button', { name: '加载检查' }).click();
  await ui.getByText('库「工具」可用，导出：double、tag').waitFor({ timeout: 10_000 });

  await dlg.getByRole('button', { name: '新建脚本' }).click();
  await dlg.getByRole('button', { name: '计算', exact: true }).click();
  await dlg.getByLabel('脚本代码').fill("let net = ''; try { await fetch('https://example.com'); net = '能联网'; } catch { net = '不能联网'; }\nreturn decide({ reason: lib('工具').double(21) + ' ' + net + ' ' + typeof require + ' ' + typeof process });");
  await dlg.getByRole('button', { name: '试运行' }).click();
  await ui.getByText(/计算脚本「脚本 \d+」：42 不能联网 undefined undefined/).waitFor({ timeout: 10_000 });

  await dlg.getByLabel('脚本代码').fill('while (true) {}');
  await dlg.getByRole('button', { name: '试运行' }).click();
  await ui.getByText(/计算超时（10 秒），已结束计算进程/).waitFor({ timeout: 20_000 });
  await dlg.getByLabel('脚本代码').fill('return 1 + 1;');
  await dlg.getByRole('button', { name: '试运行' }).click();
  await ui.getByText(/计算脚本「脚本 \d+」：返回：2/).waitFor({ timeout: 10_000 });
  await expect.poll(() => dlg.getByLabel('返回值').innerText()).toBe('2');

  // 限时可调；试运行中可停止
  await dlg.getByLabel('试运行超时').selectOption({ label: '限时 1 分钟' });
  await dlg.getByLabel('脚本代码').fill('while (true) {}');
  await dlg.getByRole('button', { name: '试运行' }).click();
  await dlg.getByRole('button', { name: '停止' }).click();
  await ui.getByText('已停止').last().waitFor({ timeout: 10_000 });
  await dlg.getByRole('button', { name: '试运行' }).waitFor();

  await dlg.getByRole('button', { name: '完成' }).click();

  // 引用包：包里的脚本列在后面，带包名标记、只读，可以试运行（库按名称在合成后的配置里找）
  await ui.getByRole('button', { name: '管理' }).click();
  await layer.getByLabel('引用包').selectOption({ label: '工具包' });
  await layer.getByTitle('关闭（Esc）').click();
  await ui.getByRole('button', { name: /^脚本/ }).click();
  const list = dlg.locator('button div.truncate');
  for (const name of ['判定', '结果记录']) await expect.poll(() => list.getByText(name, { exact: true }).count()).toBe(1);
  await list.getByText('结果记录', { exact: true }).click();
  await dlg.getByText('包里的脚本：这里只读').waitFor();
  expect(await dlg.getByLabel('脚本代码').getAttribute('readonly')).not.toBeNull();
  await expect.poll(() => dlg.getByRole('button', { name: '删除脚本' }).count()).toBe(0);
  await dlg.getByRole('button', { name: '试运行' }).click();
  await ui.getByText('计算脚本「结果记录」：不执行，还没有结果').waitFor({ timeout: 10_000 });
  await dlg.getByRole('button', { name: '完成' }).click();
  await ui.getByRole('button', { name: '管理' }).click();
  await layer.getByTitle('移除引用').click();
  await layer.getByTitle('关闭（Esc）').click();
  await expect.poll(async () => (await savedConfig()).packs).toEqual([]);
}, 60_000);

it('计算脚本随运行数据自动运行：没有流程在运行也记录，按观察模式执行', async () => {
  const layer = await layerPage(app);
  await ui.getByRole('button', { name: /^脚本/ }).click();
  const dlg = layer.getByRole('dialog', { name: '脚本' });
  await dlg.getByRole('button', { name: '新建脚本' }).click();
  await dlg.getByRole('button', { name: '计算', exact: true }).click();
  await dlg.getByLabel('运行数据变化时自动运行').fill('order.id');
  await dlg.getByLabel('脚本代码').fill("await dataset('自动').add({ id: data.order.id, observing });\nconst rows = await dataset('自动').list({ where: { observing: true }, fields: ['id'] });\nlog('已记录 ' + rows.map((r) => r.id).join('、'));");
  await expect.poll(async () => (await savedConfig()).scripts.at(-1)!.onData).toBe('order.id');
  await dlg.getByRole('button', { name: '新建脚本' }).click();
  await dlg.getByRole('button', { name: '立即执行一次', exact: true }).click();
  await dlg.getByLabel('脚本代码').fill("for (const o of [{ id: 1 }, { id: 1, n: 2 }, { id: 2 }]) await auto.set('order', o);");
  await dlg.getByRole('button', { name: '在当前页执行' }).click();
  await ui.getByText('已记录 1、2').waitFor({ timeout: 10_000 });
  await dlg.getByRole('button', { name: '完成' }).click();
}, 30_000);

it('网络：存多个代理，浏览器面板里切换代理或直连，选择保存在方案里', async () => {
  const layer = await layerPage(app);
  // 先关掉浏览器：测试用的代理地址连不上，空闲时切换会按新设置重开
  await ui.evaluate(() => (window as any).api.closeBrowser());
  await browserMenu();
  await layer.getByRole('button', { name: '网络设置' }).click();
  const dlg = layer.getByRole('dialog', { name: '网络' });
  await dlg.getByRole('button', { name: '新建', exact: true }).click();
  await dlg.getByLabel(/^名称/).fill('印度移动');
  await dlg.getByLabel(/^代理地址/).fill('http://127.0.0.1:9');
  await dlg.getByLabel(/^账号/).fill('user-sid-1');
  await dlg.getByLabel(/^密码/).fill('pw-literal');
  await dlg.getByLabel(/^期望地区/).fill('IN');
  await dlg.getByRole('button', { name: '复制' }).click();
  await dlg.getByLabel(/^名称/).fill('印度移动 2');
  await dlg.getByLabel(/^密码/).fill('pw-second');
  // 新建、复制都会选中新的那个；点哪个就用哪个、显示哪个的设置
  expect(await dlg.getByRole('radio', { checked: true }).textContent()).toMatch(/^印度移动 2/);
  await dlg.getByRole('radio', { name: /^印度移动\s*http/ }).click();
  expect(await dlg.getByLabel(/^密码/).inputValue()).toBe('pw-literal');
  // 直连：设置为空且不可编辑
  await dlg.getByRole('radio', { name: /^直连/ }).click();
  expect(await dlg.getByLabel(/^名称/).inputValue()).toBe('');
  expect(await dlg.getByLabel(/^名称/).isDisabled()).toBe(true);
  expect(await dlg.getByRole('button', { name: '复制' }).isDisabled()).toBe(true);
  await dlg.getByRole('radio', { name: /^印度移动 2/ }).click();
  await layer.keyboard.press('Escape');

  await browserMenu();
  const pick = layer.getByLabel('代理或直连');
  expect(await pick.locator('option').allTextContents()).toEqual(['直连', '印度移动', '印度移动 2']);
  await expect.poll(async () => (await savedConfig()).browser.network.activeProxyId).not.toBe('');
  const net = (await savedConfig()).browser.network;
  // 密码加密存盘（界面里看到的是明文，见上面对话框里的断言）
  expect(net.proxies.map((p) => [p.name, p.proxy, p.username, p.password.startsWith('enc:'), p.expectCountry, p.timezone])).toEqual([
    ['印度移动', 'http://127.0.0.1:9', 'user-sid-1', true, 'IN', 'auto'],
    ['印度移动 2', 'http://127.0.0.1:9', 'user-sid-1', true, 'IN', 'auto'],
  ]);
  expect(JSON.stringify(net)).not.toMatch(/pw-literal|pw-second/);
  expect(net.activeProxyId).toBe(net.proxies[1]!.id);
  expect(await pick.inputValue()).toBe(net.proxies[1]!.id);

  await pick.selectOption({ label: '印度移动' });
  await expect.poll(async () => (await savedConfig()).browser.network.activeProxyId).toBe(net.proxies[0]!.id);
  await pick.selectOption({ label: '直连' });
  await expect.poll(async () => (await savedConfig()).browser.network.activeProxyId).toBe('');
  expect((await savedConfig()).browser.network.proxies).toHaveLength(2);
  await layer.keyboard.press('Escape');

  await ui.getByRole('button', { name: '打开', exact: true }).click();
  await ui.getByText('浏览器已启动').last().waitFor();
}, 30_000);

it('方案：新建空白方案并切换，切回后配置还在；重命名、导出（不含密码）与导入', async () => {
  const layer = await layerPage(app);
  await ui.getByRole('button', { name: '管理' }).click();
  await layer.getByLabel('新方案名称').fill('项目 B');
  await layer.getByRole('button', { name: '新建空白方案' }).click();
  await ui.getByText('已切换到方案「项目 B」').waitFor();
  expect(await ui.getByLabel('当前方案', { exact: true }).inputValue()).not.toBe('');
  // 空白方案：没有变量与 DOM 组件；浏览器已按新方案重新打开
  await ui.locator('input[value="test_user_01"]').waitFor({ state: 'detached' });
  expect((await savedConfig()).variables).toEqual([]);
  await ui.getByText('浏览器已启动').last().waitFor();

  // 切回默认方案
  await ui.getByLabel('当前方案', { exact: true }).selectOption({ label: '默认方案' });
  await ui.getByText('已切换到方案「默认方案」').waitFor();
  await ui.locator('input[value="test_user_01"]').waitFor();
  expect((await savedConfig()).variables.length).toBeGreaterThan(0);

  // 重命名、导出、导入（替换系统文件对话框）
  await ui.getByRole('button', { name: '管理' }).click();
  const nameInputs = layer.getByLabel('方案名称', { exact: true });
  await nameInputs.first().fill('登录领奖');
  await nameInputs.first().press('Enter');
  await expect.poll(async () => ui.getByLabel('当前方案', { exact: true }).locator('option').allTextContents()).toContain('登录领奖');
  const file = join(dataDir, '导出.scheme.json');
  await app.evaluate(({ dialog }, p) => {
    const g = globalThis as { asked?: { message: string; detail?: string }[]; pick?: number };
    g.asked = [];
    g.pick = 1; // 同名方案：1 新增一份，0 覆盖
    dialog.showMessageBox = (async (_w: unknown, o: { message: string; detail?: string }) => (g.asked!.push(o), { response: o.message.includes('覆盖它还是新增') ? g.pick : 0, checkboxChecked: false })) as unknown as typeof dialog.showMessageBox;
    dialog.showSaveDialog = (async () => ({ canceled: false, filePath: p })) as typeof dialog.showSaveDialog;
    dialog.showOpenDialog = (async () => ({ canceled: false, filePaths: [p] })) as typeof dialog.showOpenDialog;
  }, file);
  await layer.getByTitle('导出').first().click();
  await ui.getByText(`已导出方案「登录领奖」到 ${file}`).waitFor();
  const exported = await readFile(file, 'utf8');
  expect(exported).toContain('"format": "scheme"');
  expect(exported).not.toContain('"value": "secret"');
  // 代理密码不导出，账号保留
  expect(exported).not.toContain('pw-literal');
  expect(exported).not.toContain('pw-second');
  expect(exported).toContain('"username": "user-sid-1"');
  await layer.getByRole('button', { name: '导入', exact: true }).click();
  await ui.getByText('已导入方案「登录领奖 (2)」').waitFor();
  // 默认方案、预置的「子流程」方案、新建的空白方案、导入的副本
  expect(await nameInputs.count()).toBe(4);

  // 覆盖当前方案：列出改动；观察模式、密码保留本机的，不多出一份，界面载入新内容
  // 存盘的密码每次加密都不同，比较解密后的
  const plainConfig = () => ui.evaluate(() => (window as unknown as { api: { loadConfig(): Promise<{ config: AppConfig }> } }).api.loadConfig().then((r) => r.config));
  const before = await plainConfig();
  const changed = JSON.parse(exported) as { config: AppConfig };
  changed.config.observeMode = !before.observeMode;
  changed.config.variables.find((v) => v.name === '测试账号')!.value = 'user_from_file';
  await writeFile(file, JSON.stringify(changed));
  await app.evaluate(() => void Object.assign(globalThis, { pick: 0, asked: [] }));
  await layer.getByRole('button', { name: '导入', exact: true }).click();
  await ui.getByText('已用文件覆盖方案「登录领奖」').waitFor();
  const detail = await app.evaluate(() => (globalThis as { asked?: { message: string; detail?: string }[] }).asked!.find((a) => a.message.includes('覆盖它还是新增'))!.detail!);
  expect(detail).toContain('变量「测试账号」：test_user_01 → user_from_file');
  expect(await nameInputs.count()).toBe(4);
  await ui.locator('input[value="user_from_file"]').waitFor();
  const after = await plainConfig();
  expect(after.observeMode).toBe(before.observeMode);
  expect(after.variables.filter((v) => v.kind === 'secret')).toEqual(before.variables.filter((v) => v.kind === 'secret'));
  expect(after.browser.network).toEqual(before.browser.network);

  // 换回来，后面的用例还要用
  changed.config.variables.find((v) => v.name === '测试账号')!.value = 'test_user_01';
  await writeFile(file, JSON.stringify(changed));
  await layer.getByRole('button', { name: '导入', exact: true }).click();
  await ui.locator('input[value="test_user_01"]').waitFor();
  await ui.getByText('浏览器已启动').last().waitFor();
  await layer.keyboard.press('Escape');
}, 60_000);

it('包：从 git 仓库安装（确认代码后装上，显示版本与来源），“更新”拉取新版本', async () => {
  const layer = await layerPage(app);
  const src = await mkdtemp(join(tmpdir(), 'test-pack-repo-'));
  const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd: src, stdio: 'pipe' });
  const publish = async (version: string) => {
    await writeFile(join(src, 'pack.json'), JSON.stringify({ id: 'git-shop', name: '商城', version, scripts: [{ id: 'k', name: '库', timing: 'library', code: 'return 1;' }] }));
    git('add', '-A');
    git('commit', '-q', '-m', version);
  };
  git('init', '-q', '-b', 'main');
  await publish('1.0.0');
  await app.evaluate(({ dialog }) => {
    const g = globalThis as { asked?: string[] };
    g.asked = [];
    dialog.showMessageBox = (async (_w: unknown, o: { message: string }) => (g.asked!.push(o.message), { response: 0, checkboxChecked: false })) as unknown as typeof dialog.showMessageBox;
  });

  await ui.getByRole('button', { name: '管理' }).click();
  await layer.getByLabel('包的 git 仓库地址').fill(src);
  await layer.getByRole('button', { name: '安装', exact: true }).click();
  // git 记下的地址写法随平台不同（Windows 上斜杠方向、短路径名），按仓库文件夹名找
  const repo = basename(src);
  await ui.getByText(new RegExp(`已从 .*${repo} 安装包「商城」1\\.0\\.0`)).waitFor();
  expect(await app.evaluate(() => (globalThis as { asked?: string[] }).asked)).toEqual(['仓库里的包里有会执行的代码']);
  expect(await layer.getByLabel('包的 git 仓库地址').inputValue()).toBe('');
  await layer.locator(`[title$="${repo}"]`).first().waitFor();

  await publish('1.1.0');
  await layer.getByRole('button', { name: '检查更新', exact: true }).click();
  await layer.getByText('有更新，1 项改动：').waitFor();
  await layer.screenshot({ path: join(tmpdir(), 'pack-update.png') });
  await layer.getByRole('button', { name: '更新', exact: true }).click();
  await ui.getByText('包「商城」已从 1.0.0 更新到 1.1.0').waitFor();
  await layer.getByText('1.1.0', { exact: true }).first().waitFor();
  await layer.getByText('有更新，1 项改动：').waitFor({ state: 'detached' });

  // 导入方案：文件里带的同一个包内容不同，也不覆盖从 git 安装的
  const file = join(src, '别处.json');
  await writeFile(file, JSON.stringify({ format: 'scheme', version: 1, name: '别处', config: {}, packs: [{ id: 'git-shop', name: '商城', version: '0.1.0' }] }));
  await app.evaluate(({ dialog }, p) => {
    (globalThis as { asked?: string[] }).asked = [];
    dialog.showOpenDialog = (async () => ({ canceled: false, filePaths: [p] })) as typeof dialog.showOpenDialog;
  }, file);
  await layer.getByRole('button', { name: '导入', exact: true }).click();
  await ui.getByText('已导入方案「别处」，带 1 个包（git-shop 用的是本机的）').waitFor();
  await ui.getByText(/包 git-shop 是从 git 安装的，.*保留了本机的/).waitFor();
  expect(await app.evaluate(() => (globalThis as { asked?: string[] }).asked)).toEqual([]);
  expect(await layer.locator(`[title$="${repo}"]`).count()).toBe(1);
  await layer.keyboard.press('Escape');
}, 30_000);

it('包：从 zip 导入（导入新的 zip 即覆盖，列出版本变化），导出为 zip；从 git 装的不覆盖', async () => {
  const layer = await layerPage(app);
  const dir = await mkdtemp(join(tmpdir(), 'test-pack-zip-'));
  const make = async (name: string, packs: { id: string; name: string; version: string }[]) => {
    const file = join(dir, name);
    const tree = Object.fromEntries(packs.map((p) => [`${p.id}/pack.json`, strToU8(JSON.stringify({ ...p, scripts: [{ id: 'k', name: '库', timing: 'library', code: `return '${p.version}';` }] }))]));
    await writeFile(file, zipSync(tree));
    return file;
  };
  const choose = (file: string, response = 0) =>
    app.evaluate(({ dialog }, { file, response }) => {
      const g = globalThis as { asked?: string[] };
      g.asked = [];
      dialog.showOpenDialog = (async () => ({ canceled: false, filePaths: [file] })) as unknown as typeof dialog.showOpenDialog;
      dialog.showSaveDialog = (async () => ({ canceled: false, filePath: file })) as unknown as typeof dialog.showSaveDialog;
      dialog.showMessageBox = (async (_w: unknown, o: { message: string }) => (g.asked!.push(o.message), { response, checkboxChecked: false })) as unknown as typeof dialog.showMessageBox;
    }, { file, response });
  const asked = () => app.evaluate(() => (globalThis as { asked?: string[] }).asked);

  await ui.getByRole('button', { name: '管理' }).click();
  await choose(await make('v1.zip', [{ id: 'zip-tools', name: '工具', version: '1.0.0' }]));
  await layer.getByRole('button', { name: '从 zip 导入', exact: true }).click();
  await ui.getByText('已从 v1.zip 导入包「工具」1.0.0').waitFor();
  expect(await asked()).toEqual(['压缩包里的包里有会执行的代码']);

  // 新版本：确认代码后列出版本变化，覆盖
  await choose(await make('v2.zip', [{ id: 'zip-tools', name: '工具', version: '2.0.0' }]));
  await layer.getByRole('button', { name: '从 zip 导入', exact: true }).click();
  await ui.getByText('已从 v2.zip 导入包「工具」1.0.0 → 2.0.0').waitFor();
  expect(await asked()).toEqual(['压缩包里的包里有会执行的代码', '本机已有这些包，换成压缩包里的？']);
  await layer.getByText('2.0.0', { exact: true }).waitFor();

  // 导出
  const out = join(dir, 'out.zip');
  await choose(out);
  await layer.getByTitle(/^导出为 zip/).first().click();
  await ui.getByText(new RegExp(`已导出包「.+」.* 到 ${out.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`)).waitFor();
  expect(Object.keys(unzipSync(await readFile(out))).some((f) => f.endsWith('/pack.json'))).toBe(true);

  // 从 git 安装的包不被 zip 覆盖
  await choose(await make('shop.zip', [{ id: 'git-shop', name: '商城', version: '9.0.0' }]));
  await layer.getByRole('button', { name: '从 zip 导入', exact: true }).click();
  await ui.getByText(/本机的包 git-shop 是从 git 安装的/).first().waitFor();
  expect(await asked()).toEqual([]);
  await layer.keyboard.press('Escape');
}, 30_000);

// 放在最后：会关闭应用
it('清空变量名：就地提示，不影响保存其他修改', async () => {
  const name = ui.getByLabel('变量名', { exact: true }).first();
  await name.fill('');
  await ui.getByText('变量名为空，无法引用').waitFor();
  await ui.locator('input[value="test_user_01"]').fill('user_while_name_empty');
  await expect.poll(async () => (await savedConfig()).variables.map((v) => [v.name, v.value])).toContainEqual(['测试账号', 'user_while_name_empty']);
  expect((await savedConfig()).variables[0]!.name).toBe('');
  expect(await ui.getByText(/配置未保存/).count()).toBe(0);
  await name.fill('host');
  await ui.getByText('变量名为空，无法引用').waitFor({ state: 'detached' });
  await ui.locator('input[value="user_while_name_empty"]').fill('test_user_01');
  await expect.poll(async () => (await savedConfig()).variables[0]!.name).toBe('host');
});

it('数字输入框：能删光再输入新的数字；离开时空着则恢复原值', async () => {
  await ui.getByRole('button', { name: '展开会话保持与通知' }).click(); // 里面有“间隔（分钟）”
  const input = ui.locator('input[type="number"]:visible:enabled').first();
  const before = await input.inputValue();
  await input.focus();
  await input.press('End');
  for (const _ of before) await input.press('Backspace');
  expect(await input.inputValue()).toBe('');
  await input.blur();
  expect(Number(await input.inputValue())).toBeGreaterThan(0);
  await input.focus();
  await input.press('End');
  for (let n = (await input.inputValue()).length; n > 0; n--) await input.press('Backspace');
  await input.pressSequentially('500');
  await input.blur();
  expect(await input.inputValue()).toBe('500');
  await input.fill(before);
  await input.blur();
  await ui.getByRole('button', { name: '折叠会话保持与通知' }).click(); // 下一条验证打开开关时自动展开
});

it('循环起点、无人值守失效规则与会话保持：界面编辑后保存', { timeout: 30_000 }, async () => {
  await ui.locator('select', { has: ui.locator('option[value="forever"]') }).selectOption('forever');
  const start = ui.getByLabel('循环起点', { exact: true });
  await start.selectOption({ index: 2 });
  await ui.getByRole('switch', { name: '无人值守', exact: true }).click();
  await ui.getByRole('button', { name: '无人值守', exact: false }).first().click();
  await ui.getByRole('button', { name: '添加失效规则' }).click();
  await ui.getByLabel('规则名称').fill('会话过期');
  await ui.getByLabel('恢复起点').selectOption({ index: 1 });
  await ui.getByRole('switch', { name: '会话保持', exact: true }).click();
  await ui.getByLabel('会话保持网址').fill('/api/ping');
  await expect
    .poll(async () => {
      const c = await savedConfig();
      const f = c.flows[0]!;
      return [f.repeat.mode, f.repeat.fromStepId === f.steps[1]!.id, f.unattended.enabled, f.unattended.rules[0]?.name, f.unattended.rules[0]?.restartFromStepId === f.steps[0]!.id, c.keepAlive.enabled, c.keepAlive.url];
    })
    .toEqual(['forever', true, true, '会话过期', true, true, '/api/ping']);
  await ui.getByText(/会话保持已开启：每 10 分钟请求 \/api\/ping/).waitFor();
});

it('账号：只在账号区填，每次用一个；第一个账号沿用原来的登录状态，各账号的登录状态隔离并保留', async () => {
  const who = async (set?: string) => {
    const p = await viewPage();
    await p.waitForLoadState('domcontentloaded');
    return p.evaluate((v) => {
      if (v) localStorage.setItem('who', v);
      return localStorage.getItem('who');
    }, set);
  };
  const value = (await savedConfig()).variables.find((v) => v.name === '测试账号')!.value;
  await who('default');
  // 变量改为每个账号各填各的：从变量列表挪到账号里，填过的值成为第一个账号
  await ui.getByRole('button', { name: /^「测试账号」改为每个账号各填各的/ }).click();
  // 点箭头展开、折叠
  await ui.getByRole('button', { name: value, exact: true }).locator('xpath=..').getByRole('button', { name: '展开', exact: true }).click();
  await ui.getByRole('button', { name: '折叠', exact: true }).click();
  await ui.getByLabel('账号变量 测试账号').waitFor({ state: 'detached' });
  await ui.getByRole('button', { name: value, exact: true }).click();
  await expect.poll(() => ui.getByLabel('账号变量 测试账号').inputValue()).toBe(value);
  await ui.getByLabel('账号备注名').fill('账号1');
  await ui.getByRole('button', { name: '添加账号' }).click();
  await ui.getByText('没填：测试账号').waitFor();
  await ui.getByLabel('账号变量 测试账号').fill('user_b');
  await ui.getByRole('button', { name: 'user_b', exact: true }).waitFor(); // 没有备注名时显示账号
  await ui.getByLabel('账号备注名').fill('账号2');
  expect(await who()).toBe('default');
  await expect.poll(async () => (await savedConfig()).accounts.map((a) => a.name)).toEqual(['账号1', '账号2']);

  const using = (name: string) => ui.getByRole('switch', { name: new RegExp(`账号?「${name}」`) });
  const switched = async (name: string, act: () => Promise<unknown>) => {
    const done = ui.getByText(`[${name}] 已切换到账号「${name}」`);
    const before = await done.count();
    await act();
    // 切换会重开浏览器，慢的机器上超过轮询默认的 1 秒
    await expect.poll(() => done.count(), { timeout: 10_000 }).toBe(before + 1);
  };
  await switched('账号2', () => ui.getByRole('switch', { name: '使用账号「账号2」' }).click());
  expect(await ui.getByRole('switch', { name: /^正在用「账号2」/ }).getAttribute('aria-checked')).toBe('true');
  expect(await using('账号1').getAttribute('aria-checked')).toBe('false');
  expect(await who()).toBeNull();
  await who('a2');
  await switched('账号1', () => ui.getByLabel('当前账号', { exact: true }).selectOption({ label: '账号1' })); // 顶栏也能换
  expect(await who()).toBe('default');
  await switched('账号2', () => ui.getByRole('switch', { name: '使用账号「账号2」' }).click());
  expect(await who()).toBe('a2');
  await switched('账号1', () => ui.getByLabel('当前账号', { exact: true }).selectOption({ label: '账号1' })); // 顶栏也能换
  await expect
    .poll(async () => {
      const c = await savedConfig();
      const id = c.variables.find((v) => v.name === '测试账号')!.id;
      return [c.accounts.map((a) => a.values[id]), c.activeAccountId === c.accounts[0]!.id];
    })
    .toEqual([[value, 'user_b'], true]);

  // 清理：改回共用（取正在用的账号的值），删除账号（确认框自动确定）
  ui.on('dialog', (d) => void d.accept().catch(() => undefined));
  await ui.getByRole('button', { name: /^「测试账号」改为所有账号共用/ }).click();
  await ui.getByRole('button', { name: '删除账号' }).first().click();
  await ui.getByRole('button', { name: '删除账号' }).first().click();
  await expect.poll(async () => [(await savedConfig()).accounts.length, (await savedConfig()).variables.find((v) => v.name === '测试账号')!.value]).toEqual([0, value]);
  ui.removeAllListeners('dialog');
}, 60_000);

it('拖分隔条调整左右两列宽度：画面不动；双击恢复', async () => {
  const width = (l: ReturnType<typeof ui.locator>) => l.evaluate((e) => Math.round(e.getBoundingClientRect().width));
  const sizes = async () => ({ left: await width(ui.locator('aside:visible').first()), center: await width(ui.locator('main')), right: await width(ui.locator('aside:visible').last()) });
  const view = () => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((w) => w.contentView.children.length)!.contentView.children[0]!.getBounds());
  const before = await sizes();
  const page = await view();
  const bar = (await ui.getByRole('separator', { name: '调整两列宽度' }).boundingBox())!;
  await ui.mouse.move(bar.x + 3, bar.y + 200);
  await ui.mouse.down();
  await ui.mouse.move(bar.x - 14, bar.y + 200, { steps: 4 });
  await ui.mouse.move(bar.x - 34, bar.y + 200, { steps: 4 });
  await ui.mouse.up();
  await expect.poll(async () => (await sizes()).left).toBeLessThan(before.left);
  const after = await sizes();
  expect(after.center).toBe(before.center);
  expect(Math.abs(after.left + after.right - before.left - before.right)).toBeLessThanOrEqual(1); // 各自取整
  expect(await view()).toEqual(page);
  await ui.getByRole('separator', { name: '调整两列宽度' }).dblclick();
  await expect.poll(sizes).toEqual(before);
});

it('选外部 Chrome：画面区域收起、两列占满；换回内置浏览器恢复', async () => {
  const layer = await layerPage(app);
  await ui.getByRole('button', { name: '关闭', exact: true }).click(); // 开着时切换会真的打开 Chrome
  await ui.getByRole('button', { name: '打开', exact: true }).waitFor();
  const width = (l: ReturnType<typeof ui.locator>) => l.evaluate((e) => Math.round(e.getBoundingClientRect().width));
  const main = ui.locator('main');
  const before = await width(main);
  await browserMenu();
  await layer.getByRole('button', { name: '外部 Chrome' }).click();
  await layer.keyboard.press('Escape');
  await main.waitFor({ state: 'hidden' });
  expect(await ui.getByRole('separator').count()).toBe(1);
  const left = await width(ui.locator('aside:visible').first());
  expect(left + 6 + (await width(ui.locator('aside:visible').last()))).toBeGreaterThanOrEqual((await ui.evaluate(() => innerWidth)) - 1);
  const separator = ui.getByRole('separator');
  // GitHub 的 Windows 机器上，拖到一半会被系统的鼠标事件打断：没拖到位就恢复默认再拖
  const drag = async () => {
    await separator.dblclick();
    const bar = (await separator.boundingBox())!;
    await ui.mouse.move(bar.x + 3, bar.y + 200);
    await ui.mouse.down();
    await ui.mouse.move(bar.x - 57, bar.y + 200, { steps: 4 });
    await ui.mouse.up();
    await ui.waitForTimeout(100);
    return Math.abs((await width(ui.locator('aside:visible').first())) - (left - 60));
  };
  await expect.poll(drag).toBeLessThanOrEqual(1);
  await ui.screenshot({ path: shot('ui-chrome.png') });
  // 真的打开：浏览器在左、应用在右，应用正好占满右边剩下的；换回内置浏览器时窗口回到原位
  if (process.platform !== 'linux' || process.env.DISPLAY) {
    const place = () =>
      app.evaluate(({ BrowserWindow, screen }) => {
        const b = BrowserWindow.getAllWindows().find((w) => !w.webContents.getURL().startsWith('about:'))!.getBounds();
        return { b, area: screen.getDisplayMatching(b).workArea };
      });
    const { b: old, area } = await place();
    await ui.getByRole('button', { name: '打开', exact: true }).click();
    await ui.getByRole('button', { name: '关闭', exact: true }).waitFor({ timeout: 30_000 });
    const { b } = await place();
    expect(b.x).toBeGreaterThan(area.x + 100);
    expect([b.x + b.width, b.y, b.height]).toEqual([area.x + area.width, area.y, area.height]);
    await browserMenu();
    await layer.getByRole('button', { name: '内置浏览器' }).click();
    await layer.keyboard.press('Escape');
    // 屏幕比应用的最小高度还矮时，按最小高度放回
    const least = await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((w) => !w.webContents.getURL().startsWith('about:'))!.getMinimumSize()[1]!);
    await expect.poll(async () => (await place()).b, { timeout: 20_000 }).toEqual({ ...old, height: Math.max(old.height, least) });
    await ui.getByRole('button', { name: '关闭', exact: true }).click();
    await ui.getByRole('button', { name: '打开', exact: true }).waitFor();
  }
  await browserMenu();
  await layer.getByRole('button', { name: '内置浏览器' }).click();
  await layer.keyboard.press('Escape');
  await expect.poll(() => width(main)).toBe(before);
  await ui.getByRole('button', { name: '打开', exact: true }).click();
  await ui.getByRole('button', { name: '关闭', exact: true }).waitFor();
}, 90_000);

it('执行日志按天写入数据目录 logs/', async () => {
  const dir = join(dataDir, 'logs');
  const files = (await readdir(dir)).filter((f) => /^\d{4}-\d{2}-\d{2}\.log$/.test(f));
  expect(files.length).toBeGreaterThan(0);
  const text = await readFile(join(dir, files.at(-1)!), 'utf8');
  expect(text).toMatch(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}\.\d{3} INFO  /);
  expect(text).toContain('执行完成');
});

it('主进程有没接住的错误时写进日志、继续运行，不弹框卡住', async () => {
  await app.evaluate(() => void setImmediate(() => { throw new Error('测试用的内部错误'); }));
  await ui.getByText('程序内部出错，已继续运行：测试用的内部错误').waitFor();
  // 调用位置只写进文件
  const dir = join(dataDir, 'logs');
  await expect.poll(async () => readFile(join(dir, (await readdir(dir)).sort().at(-1)!), 'utf8')).toMatch(/DEBUG Error: 测试用的内部错误\n\s+at /);
  expect(await ui.evaluate(() => (window as any).api.loadConfig().then((r: any) => !!r.config))).toBe(true);
});

it('执行日志停在最新：密集写入、超过保留条数、切标签后都在底部；往上翻时不动，点「回到最新」恢复', async () => {
  const box = ui.getByRole('log');
  const gap = () => box.evaluate((el) => Math.round(el.scrollHeight - el.scrollTop - el.clientHeight));
  let n = 0;
  const send = async (batches: number, size: number) => {
    await app.evaluate(
      async ({ BrowserWindow }, { channel, batches, size, from }) => {
        const wc = BrowserWindow.getAllWindows().find((w) => !w.webContents.getURL().startsWith('about:'))!.webContents;
        for (let b = 0; b < batches; b++) {
          wc.send(channel, Array.from({ length: size }, (_, i) => ({ time: Date.now(), level: 'info', message: `滚动测试 ${from + b * size + i} ${'很长的一行 '.repeat(20)}` })));
          await new Promise((r) => setTimeout(r, 7));
        }
      },
      { channel: IPC.evLogs, batches, size, from: n },
    );
    n += batches * size;
    await box.getByText(`滚动测试 ${n - 1} `).waitFor();
  };
  const latest = ui.getByRole('button', { name: '回到最新' });
  await send(60, 2);
  await expect.poll(gap).toBeLessThan(2);
  await send(60, 20); // 超过保留的 1000 条，旧的被删掉
  await expect.poll(gap).toBeLessThan(2);
  expect(await latest.count()).toBe(0);

  await box.hover();
  await ui.mouse.wheel(0, -600);
  await latest.waitFor();
  await send(5, 2);
  expect(await gap()).toBeGreaterThan(500);
  await latest.click();
  await expect.poll(gap).toBeLessThan(2);
  await latest.waitFor({ state: 'detached' });

  await ui.getByRole('tab', { name: /^运行数据/ }).click();
  await ui.getByRole('tab', { name: '执行日志' }).click();
  await expect.poll(gap).toBeLessThan(2);

  // 运行页的动态：最新的在最上面，往下翻着看旧的时来了新的也不动，点「回到最新」回到最上面
  await goto('运行');
  const top = () => box.evaluate((el) => Math.round(el.scrollTop));
  await box.hover();
  await ui.mouse.wheel(0, 600);
  await latest.waitFor();
  const seen = await top();
  await send(5, 2);
  expect(await top()).toBeGreaterThan(seen);
  await latest.click();
  await expect.poll(top).toBe(0);
  await latest.waitFor({ state: 'detached' });
  await send(5, 2);
  expect(await top()).toBe(0);

  // 动态的「清空」：两页的日志一起清，之后来的照常显示
  const clear = ui.getByRole('region', { name: '动态' }).getByRole('button', { name: '清空' });
  await captureWindow('ui-window-feed-clear.png');
  await clear.click();
  await ui.getByText('还没有动态').waitFor();
  expect(await clear.isDisabled()).toBe(true);
  await goto('配置');
  await ui.getByText('暂无日志').waitFor();
  await send(5, 2);
  expect(await box.innerText()).not.toContain(`滚动测试 ${n - 11} `);
});

it('主窗口不会被拖入的文件或链接替换，界面调用仍可用', async () => {
  // 从主进程检查：被取消的跳转会让 Playwright 的定位器一直以为页面在跳转（测试工具的限制，界面本身正常）
  const state = await app.evaluate(async ({ BrowserWindow }) => {
    const wc = BrowserWindow.getAllWindows().find((w) => !w.webContents.getURL().startsWith('about:'))!.webContents;
    const before = wc.getURL();
    for (const u of ['https://example.com/', 'file:///etc/hosts']) {
      await wc.executeJavaScript(`location.href = ${JSON.stringify(u)}`);
      await new Promise((r) => setTimeout(r, 300));
    }
    const ipcOk = await wc.executeJavaScript('window.api.loadConfig().then((r) => !!r.config)');
    const ui = await wc.executeJavaScript('document.body.innerText.includes("环境与变量配置")');
    const unchanged = wc.getURL() === before && !wc.isLoading();
    wc.reload();
    return { unchanged, ipcOk, ui };
  });
  expect(state).toEqual({ unchanged: true, ipcOk: true, ui: true });
  await ui.getByText('环境与变量配置').waitFor();
});

it('调用子流程的「编辑」：本方案的流程直接切过去，包里的流程进入编辑包并打开它', async () => {
  const scheme = ui.getByLabel('当前方案', { exact: true });
  const before = await scheme.inputValue();
  await scheme.selectOption({ label: '子流程' });
  await expect.poll(() => scheme.locator('option:checked').textContent()).toBe('子流程'); // 切换完再点，不然点的是旧方案的页面
  // 有面板的方案默认打开运行页
  await ui.getByRole('tab', { name: '运行', exact: true, selected: true }).waitFor();
  await goto('配置');
  // 页签只有直接运行的流程；被调用的「辅助流程」和包里的在「子流程」下拉里
  const main = ui.getByRole('tab', { name: '主流程' });
  const sub = ui.getByLabel('查看子流程', { exact: true });
  await expect.poll(() => main.getAttribute('aria-selected')).toBe('true');
  expect(await ui.getByRole('tab').filter({ hasText: '辅助流程' }).count()).toBe(0);
  const editOf = (step: string) => async () => {
    await ui.getByRole('button', { name: new RegExp(`^\\d+\\. ${step}`) }).click();
    return ui.getByLabel('子流程', { exact: true }).locator('..').getByRole('button', { name: '编辑', exact: true });
  };

  // 本方案的流程：切到「辅助流程」
  await (await editOf('调本方案')()).click();
  await expect.poll(() => sub.locator('option:checked').textContent()).toMatch(/^辅助流程/);
  expect(await main.getAttribute('aria-selected')).toBe('false');

  // 包：进入编辑包，打开被调用的那个流程（不是包里的第一个）
  await main.click();
  await (await editOf('调包')()).click();
  await ui.getByText('正在编辑包').waitFor();
  await expect.poll(() => ui.locator('aside:visible').getByText(/^包里的流程/).first().isVisible()).toBe(true);

  await ui.getByRole('button', { name: '返回方案', exact: true }).click();
  await scheme.selectOption(before);
  await expect.poll(() => scheme.inputValue()).toBe(before); // 浏览器开着时要等它重开完才算切换好
  await ui.getByText('环境与变量配置').waitFor();
});

it('顶栏始终一行：窗口再窄也不换行、不超出，按钮都点得到；去掉文字的按钮仍有名称', async () => {
  const resize = (w: number, h: number) =>
    app.evaluate(({ BrowserWindow }, [w, h]) => {
      const win = BrowserWindow.getAllWindows().find((x) => !x.webContents.getURL().startsWith('about:'))!;
      win.setMinimumSize(300, 300); // 内置浏览器的最小宽度比外部 Chrome 的大，这里直接量最窄的
      win.setContentSize(w!, h!);
    }, [w, h]);
  const [w, h] = await ui.evaluate(() => [innerWidth, innerHeight]);
  const labels: Record<number, number> = {};
  await ui.getByRole('button', { name: '添加账号' }).click(); // 有账号时顶栏多一个选择
  await ui.getByLabel('当前账号', { exact: true }).waitFor();
  for (const width of [780, 980, 1100, 1241, 1321, 1440]) {
    await resize(width, h!);
    await expect.poll(() => ui.evaluate(() => innerWidth)).toBe(width);
    const bar = await ui.locator('header').evaluate((el) => ({
      height: el.getBoundingClientRect().height,
      over: el.scrollWidth - el.clientWidth,
      page: document.documentElement.scrollWidth - innerWidth,
      status: el.lastElementChild!.getBoundingClientRect().width,
    }));
    expect(bar, `${width}`).toMatchObject({ height: 48, over: 0, page: 0 });
    expect(bar.status, `${width}`).toBeGreaterThan(50);
    for (const name of ['管理', '浏览器设置', ...(width > 960 ? ['暂停'] : []), '开始', '单步', '停止', '更多']) expect(await ui.locator('header').getByRole('button', { name, exact: true }).isVisible(), `${width} ${name}`).toBe(true);
    labels[width] = await ui.locator('header').getByText('开始', { exact: true }).evaluate((e) => (e as HTMLElement).offsetWidth);
    await ui.screenshot({ path: shot(`ui-bar-${width}.png`) });
  }
  expect([labels[980] === 0, labels[1241]! > 0]).toEqual([true, true]);
  await resize(w!, h!);
  ui.once('dialog', (d) => void d.accept().catch(() => undefined));
  await ui.getByRole('button', { name: '删除账号' }).click();
  await ui.getByLabel('当前账号', { exact: true }).waitFor({ state: 'detached' });
}, 60_000);

it('从库里选的变量：下面的说明默认收起，展开后随所选的库和参数变化，可以看全部选项', async () => {
  const layer = await layerPage(app);
  const scheme = ui.getByLabel('当前方案', { exact: true });
  const before = await scheme.inputValue();
  await scheme.selectOption({ label: '子流程' });
  await expect.poll(() => scheme.locator('option:checked').textContent()).toBe('子流程'); // 切换完再点，不然点的是旧方案的页面
  const notes = ui.getByLabel('模式的说明', { exact: true });
  const both = (text: string) => expect.poll(() => notes.allInnerTexts()).toEqual([text, text]); // 配置页的变量列表和运行页的操作面板
  await goto('配置');
  expect(await ui.getByLabel('包变量 模式', { exact: true }).count()).toBe(0); // 有面板的包，变量列表里默认收起
  await ui.getByRole('button', { name: /模式包.*声明的 8 个变量/ }).click();
  expect(await notes.count()).toBe(0); // 说明默认收起
  const about = () => ui.getByRole('button', { name: '「快速」的说明' }).filter({ visible: true }).click();
  await about();
  await goto('运行');
  await about();
  await both('最多等 5 秒。');
  await goto('配置');
  await ui.getByLabel('包变量 快速·超时', { exact: true }).fill('8');
  await both('最多等 8 秒。');
  // 多选：勾选几个、反选，值用逗号连起来存进方案；面板和变量列表是同一个值
  await goto('运行');
  const multi = ui.getByLabel('不要的', { exact: true });
  await multi.click();
  await ui.getByLabel('甲', { exact: true }).check();
  await ui.getByLabel('丙', { exact: true }).check();
  await expect.poll(async () => (await savedConfig()).variables.find((v) => v.name === '不要的')?.value).toBe('甲, 丙');
  await ui.getByRole('button', { name: '反选', exact: true }).click();
  await expect.poll(async () => (await savedConfig()).variables.find((v) => v.name === '不要的')?.value).toBe('乙');
  await ui.getByRole('button', { name: '反选', exact: true }).click();
  await ui.getByLabel('甲', { exact: true }).uncheck();
  await expect.poll(() => ui.getByLabel('包变量 不要的', { exact: true }).innerText()).toContain('丙');
  await multi.click();
  // 数值和占另一个变量的百分比联动：改哪边另一边都变，存的是数值；改基数时数值不变
  const cap = ui.getByLabel('上限', { exact: true });
  const percent = ui.getByLabel('上限，占本金的百分比', { exact: true });
  expect(await percent.inputValue()).toBe('5');
  await percent.fill('12.5');
  await expect.poll(() => cap.inputValue()).toBe('12000');
  await expect.poll(async () => (await savedConfig()).variables.find((v) => v.name === '上限')?.value).toBe('12000');
  await cap.fill('9600');
  await expect.poll(() => percent.inputValue()).toBe('10');
  await ui.getByLabel('本金', { exact: true }).fill('48000');
  await expect.poll(() => percent.inputValue()).toBe('20');
  expect(await cap.inputValue()).toBe('9600');
  await ui.getByLabel('本金', { exact: true }).fill('0');
  await expect.poll(() => percent.isDisabled()).toBe(true);
  // 用得上才显示；高级的默认收起
  expect(await ui.getByLabel('深度', { exact: true }).count()).toBe(0);
  await goto('配置');
  await ui.getByLabel('包变量 模式', { exact: true }).selectOption('模式·完整');
  await goto('运行');
  await ui.getByLabel('深度', { exact: true }).waitFor();
  expect(await ui.getByLabel('少用', { exact: true }).count()).toBe(0);
  await ui.getByRole('button', { name: '高级', exact: true }).click();
  await ui.getByLabel('少用', { exact: true }).waitFor();
  // collapsed: false 的默认展开，也能收起
  const detail = ui.getByRole('button', { name: '细节', exact: true });
  await ui.getByText('细节数据').waitFor();
  await detail.click();
  await ui.getByText('细节数据').waitFor({ state: 'hidden' });
  await detail.click();
  await ui.getByText('细节数据').waitFor();
  await both('每一步都核对。');
  await ui.getByRole('button', { name: '看全部 2 个选项的说明' }).click();
  await ui.getByRole('listitem').filter({ hasText: '快速：最多等 8 秒。' }).waitFor();

  // 术语解释：包声明的术语、变量说明、可选库的说明、应用用语都在里面，可以搜索
  await ui.getByRole('button', { name: '更多', exact: true }).click();
  await layer.getByRole('menuitem', { name: '术语解释' }).click();
  const glossary = layer.getByRole('dialog', { name: '术语解释' });
  const terms = () => glossary.locator('dt').allInnerTexts();
  expect(await terms()).toEqual(expect.arrayContaining(['重试', '快速', '完整', '模式', '观察模式']));
  expect(await glossary.locator('section').first().evaluate((e) => e.parentElement!.scrollWidth - e.parentElement!.clientWidth)).toBe(0); // 长说明要换行
  await glossary.getByRole('button', { name: /^基本概念/ }).click();
  expect(await terms()).toEqual(['重试']);
  await glossary.getByLabel('搜索术语').fill('最多等 8 秒'); // 搜索不限于选中的分组，说明里的参数是现在的值
  await expect.poll(terms).toEqual(['快速']);
  await glossary.getByLabel('搜索术语').fill('没有这个词');
  await glossary.getByText('没有找到「没有这个词」').waitFor();
  await layer.keyboard.press('Escape');
  await glossary.waitFor({ state: 'hidden' });

  await goto('配置');
  await scheme.selectOption(before);
  await expect.poll(() => scheme.inputValue()).toBe(before); // 浏览器开着时要等它重开完才算切换好
});

it('手机通知：填 token、自动获取对话、发测试消息；在手机上启动、停止、查成绩、切换账号、改上限、清零；总开关关了选择还在，重新打开照旧', async () => {
  const layer = await layerPage(app);
  const scheme = ui.getByLabel('当前方案', { exact: true });
  const before = await scheme.inputValue();
  await scheme.selectOption({ label: '子流程' });
  await expect.poll(() => scheme.locator('option:checked').textContent()).toBe('子流程');
  await goto('运行');
  const open = async () => {
    await ui.getByRole('button', { name: '更多', exact: true }).click();
    await layer.getByRole('menuitem', { name: '手机通知…' }).click();
  };
  await open();
  const box = layer.getByRole('dialog', { name: '手机通知' });
  const boxes = () => box.getByRole('checkbox').evaluateAll((l) => l.map((e) => (e as HTMLInputElement).checked));
  await expect.poll(boxes).toEqual([true, true, true, true, true, true]);
  await box.getByLabel('机器人 token').fill('12:bad');
  await box.getByRole('button', { name: '自动获取' }).click();
  await box.getByText('token 不对').waitFor();
  const token = box.getByLabel('机器人 token');
  await token.fill('12:good');
  // 默认隐藏，点眼睛才看得到
  await expect.poll(() => token.getAttribute('type')).toBe('password');
  await box.getByRole('button', { name: '显示 token' }).click();
  await expect.poll(() => token.getAttribute('type')).toBe('text');
  await box.getByRole('button', { name: '隐藏 token' }).click();
  await expect.poll(() => token.getAttribute('type')).toBe('password');
  telegram.say('你好');
  await box.getByRole('button', { name: '自动获取' }).click();
  await box.getByText('发给「小明」').waitFor();
  expect(await box.getByLabel('发给谁（Chat ID）').inputValue()).toBe('77');
  await box.getByRole('button', { name: '发测试消息' }).click();
  await box.getByText('已发出').waitFor();
  expect(telegram.sent).toMatchObject([{ chat_id: '77', text: expect.stringMatching(/^测试消息\n账号：/) }]);
  // 换成发到群里，再换回私聊
  telegram.inbox.push({ update_id: telegram.update++, my_chat_member: { chat: { id: -5, title: '通知群' }, new_chat_member: { status: 'member' } } });
  await box.getByRole('button', { name: '自动获取' }).click();
  await box.getByRole('button', { name: '群：通知群' }).click();
  await box.getByText('发给「通知群」').waitFor();
  expect(await box.getByLabel('发给谁（Chat ID）').inputValue()).toBe('-5');
  expect(await box.getByLabel(/只让谁操作/).inputValue()).toBe('');
  await layer.screenshot({ path: shot('ui-notify-group.png') });
  await box.getByRole('button', { name: '发测试消息' }).click();
  await expect.poll(() => telegram.sent.at(-1)!.chat_id).toBe('-5');
  await box.getByRole('button', { name: '私聊：小明' }).click();
  await expect.poll(() => box.getByLabel('发给谁（Chat ID）').inputValue()).toBe('77');
  expect(await box.getByLabel(/只让谁操作/).count()).toBe(0);
  await new Promise((r) => setTimeout(r, 300));
  await expect.poll(() => telegram.waiting).toBe(1);
  // 在手机上操作：没在运行时停不了，查成绩能换时间段
  const answer = async (ask: () => void) => {
    const before = telegram.sent.length;
    ask();
    await expect.poll(() => telegram.sent.length, { timeout: 10_000 }).toBe(before + 1);
    return telegram.sent.at(-1)!.text;
  };
  expect(await answer(() => telegram.say('停止'))).toContain('没有在运行');
  expect(await answer(() => telegram.say('查成绩'))).toMatch(/^实盘成绩\n/);
  expect(await answer(() => telegram.tap('7d'))).toMatch(/^实盘成绩\n账号：我的账号\n时间：\d\d:\d\d（UTC[+-][\d:]+）\n没有在运行\n余额：.*\n\n近 7 天\n综合 \+20 · 胜率 50\.0%\n1 胜 1 负 0 平\n.*\n\n甲 /);
  // 改上限、清零：先问，点了「确定」才改，界面跟着变
  const yes = () => telegram.tap(((telegram.sent.at(-1) as any).reply_markup.inline_keyboard[0][0] as { callback_data: string }).callback_data);
  const button = (name: string) => telegram.tap((telegram.sent.at(-1) as any).reply_markup.inline_keyboard.flat().find((b: any) => b.text === name).callback_data);
  // 「设置」里点一项：点现成的数，或者自己填
  expect(await answer(() => telegram.say('设置'))).toMatch(/补细节 是[^]*上限 \d+/);
  expect(await answer(() => button('上限'))).toMatch(/「上限」现在是 \d+/);
  expect(await answer(() => button('5,000'))).toMatch(/「上限」从 \d+ 改成 5000？/);
  expect(JSON.stringify(await savedConfig())).not.toContain('"5000"');
  expect(await answer(yes)).toContain('改好了');
  await expect.poll(async () => JSON.stringify(await savedConfig())).toContain('"5000"');
  await expect.poll(() => ui.getByLabel('上限', { exact: true }).inputValue()).toBe('5000');
  await answer(() => telegram.say('设置'));
  await answer(() => button('上限'));
  // 点错了：返回、取消都退到上一层，什么都不改
  expect(await answer(() => button('‹ 返回'))).toMatch(/补细节 是/);
  await answer(() => button('上限'));
  await answer(() => button('9,000'));
  expect(await answer(() => button('取消'))).toMatch(/已取消，没有改[^]*上限 5000/);
  await answer(() => button('上限'));
  const sent = telegram.sent.length;
  button('自己填');
  await expect.poll(() => telegram.sent.length).toBe(sent + 2);
  expect(telegram.sent.at(-2)!.text).toContain('要改成多少？');
  expect(await answer(() => telegram.say('0'))).toContain('要大于 0');
  expect(await answer(() => telegram.say('6000'))).toMatch(/「上限」从 5000 改成 6000？/);
  expect(await answer(yes)).toContain('改好了');
  await expect.poll(() => ui.getByLabel('上限', { exact: true }).inputValue()).toBe('6000');
  // 通知开关：点了就改，再点改回来
  await answer(() => telegram.say('设置'));
  await answer(() => button('通知开关'));
  const notify = () => ui.evaluate(() => (window as any).api.getNotify().then((s: any) => [s.halts.fault, s.report]));
  await answer(() => button('✓ 程序故障'));
  await answer(() => button('✓ 定时成绩'));
  expect(await notify()).toEqual([false, false]);
  await answer(() => button('✕ 程序故障'));
  await answer(() => button('✕ 定时成绩'));
  expect(await notify()).toEqual([true, true]);
  expect(await answer(() => telegram.tap('next:board'))).toContain('重开一场？');
  expect(await answer(yes)).toContain('已清零');
  await ui.getByText(/清零开始/).waitFor();
  await ui.getByText('计算脚本「跟着清零」：返回：从头数').first().waitFor();
  // 浏览器没开也能启动：先开浏览器再跑当前流程
  expect(await answer(() => telegram.say('/start'))).toMatch(/^已启动\n账号：.*\n时间：.*\n流程「主流程」\n实盘/);
  await ui.getByText('Telegram 里的操作：/start').first().waitFor();
  // 运行中不能换；停了以后选一个、点「确定」才换，界面跟着变，不会自己启动
  expect(await answer(() => telegram.say('切换账号'))).toMatch(/要先点「停止」|换成哪个账号/);
  expect(await answer(() => telegram.say('停止'))).toMatch(/已停止|没有在运行/);
  const account = ui.getByLabel('当前账号', { exact: true });
  const used = () => account.locator('option:checked').textContent();
  for (const [from, to] of [['我的账号', '别的账号'], ['别的账号', '我的账号']] as const) {
    expect(await answer(() => telegram.say('切换账号'))).toContain('换成哪个账号');
    expect((telegram.sent.at(-1) as any).reply_markup.inline_keyboard.flat().map((b: any) => b.text)).toContain(`✓ ${from}`);
    expect(await answer(() => button(to))).toMatch(new RegExp(`切换到「${to}」？[^]*它的成绩：[^]*今天[^]*累计`));
    expect(await used()).toBe(from);
    expect(await answer(yes)).toMatch(new RegExp(`^已切换账号\n账号：${to}\n[^]*还没有启动`));
    await expect.poll(used).toBe(to);
  }
  expect(await ui.evaluate(() => (window as any).api.getRunnerState().then((s: any) => s.status))).toBe('idle');
  await ui.evaluate(() => (window as any).api.closeBrowser());
  await box.getByText('账号被挤').click();
  await box.getByLabel('隔多少分钟').fill('30');
  await box.getByRole('switch', { name: '手机通知总开关' }).click();
  await layer.screenshot({ path: shot('ui-notify.png') });
  await box.getByRole('button', { name: '关闭' }).click();
  await open();
  // 查到过的群和私聊都存着，重新打开还能换
  await box.getByRole('button', { name: '群：通知群' }).waitFor();
  await box.getByRole('button', { name: '私聊：小明' }).waitFor();
  await expect.poll(boxes).toEqual([true, true, false, true, true, true]);
  expect(await box.getByLabel('隔多少分钟').inputValue()).toBe('30');
  expect(await box.getByRole('switch', { name: '手机通知总开关' }).isChecked()).toBe(false);
  expect(await readFile(join(dataDir, 'app.json'), 'utf8')).not.toContain('12:good');
  await box.getByRole('button', { name: '关闭' }).click();
  await ui.evaluate(() => sessionStorage.removeItem('scoreboard'));
  await scheme.selectOption(before);
  await ui.reload();
  await ui.getByText('环境与变量配置').waitFor();
});

it('计分板和看板：计分板从启动算起，清零不删记录，历史弹窗按时间段看；看板点开是独立窗口，可按时间和字段筛选、切换分组；不挡页面，可拖动，切页面不关、换方案关掉', async () => {
  const scheme = ui.getByLabel('当前方案', { exact: true });
  const before = await scheme.inputValue();
  await scheme.selectOption({ label: '子流程' });
  await expect.poll(() => scheme.locator('option:checked').textContent()).toBe('子流程'); // 切换完再点，不然点的是旧方案的页面
  await goto('运行');
  // 参数很长时，按钮也固定在下面，不用滚动
  await expect.poll(async () => {
    const [button, column] = await Promise.all([ui.getByRole('button', { name: '改回五秒' }).boundingBox(), ui.locator('aside:visible').last().boundingBox()]);
    return !!button && !!column && button.y + button.height <= column.y + column.height;
  }).toBe(true);
  // 按钮的脚本要先问的：取消不做，确定了才做
  const answer = ui.locator('aside:visible').last().getByRole('status');
  await ui.getByRole('button', { name: '先问再做' }).click();
  await answer.getByText('真的要做吗').waitFor();
  await answer.getByRole('button', { name: '取消' }).click();
  await answer.waitFor({ state: 'hidden' });
  await ui.getByRole('button', { name: '先问再做' }).click();
  await answer.getByRole('button', { name: '确定' }).click();
  await answer.getByText('做好了').waitFor();
  await answer.getByRole('button', { name: '知道了' }).click();
  await answer.waitFor({ state: 'hidden' });
  // 四部分：没写放哪的按内容定，默认收起的排在最后
  expect(await ui.locator('aside:visible').last().getByRole('region').evaluateAll((l) => l.map((e) => e.getAttribute('aria-label')))).toEqual(['设置', '高级', '动态']);
  expect(await ui.locator('aside:visible').first().getByRole('region').first().getAttribute('aria-label')).toBe('计分板');
  // 启动前的记录不算进计分板
  const score = () => ui.getByRole('table').first().getByRole('row').nth(1).getByRole('cell').allInnerTexts();
  await expect.poll(score).toEqual(['0', '—', '0 / 0 / 0', '0']);
  await ui.getByText(/启动开始/).waitFor();
  // 分析模式补不补细节的开关：没开分析时不显示；改的是包的变量，存进方案
  const more = ui.getByRole('switch', { name: '补细节', exact: true });
  const analysis = async (on: boolean) => {
    const state = await ui.evaluate(() => (window as any).api.getResearchState());
    await app.evaluate(({ BrowserWindow }, s) => BrowserWindow.getAllWindows().forEach((w) => w.webContents.send('research:ev', s)), { ...state, on });
  };
  await ui.getByRole('switch', { name: '分析模式' }).waitFor();
  expect(await more.count()).toBe(0);
  await analysis(true);
  await expect.poll(() => more.isChecked()).toBe(true);
  await more.click();
  await expect.poll(async () => JSON.stringify((await savedConfig()).variables.concat((await savedConfig()).packs as never))).toContain('"否"');
  await more.click();
  await expect.poll(() => more.isChecked()).toBe(true);
  await analysis(false);
  await expect.poll(() => more.count()).toBe(0);
  // 起点往前挪，看算进来的；重新载入界面起点不变，清零后从头算
  await ui.evaluate(() => sessionStorage.setItem('scoreboard', JSON.stringify({ launched: Date.now() - 3600_000, cleared: {} })));
  await ui.reload();
  await goto('运行');
  await expect.poll(score, { timeout: 15_000 }).toEqual(['+20', '50.0%', '1 / 1 / 0', '20']);
  // 合计下面按声明的分组再分几行，只展开正在用的那种
  const names = (table: Locator) => table.getByRole('rowheader').allInnerTexts();
  expect(await names(ui.getByRole('table').first())).toEqual(['模拟', '甲', '乙', '实盘']);
  expect(await ui.getByRole('table').first().getByRole('row').nth(3).getByRole('cell').allInnerTexts()).toEqual(['-10', '0.0%', '0 / 1 / 0', '10']);
  await ui.locator('aside:visible').first().screenshot({ path: shot('ui-scoreboard.png') });
  await ui.getByRole('button', { name: '清零', exact: true }).click();
  await expect.poll(score).toEqual(['0', '—', '0 / 0 / 0', '0']);
  await ui.getByText(/清零开始/).waitFor();
  await ui.getByText('计算脚本「跟着清零」：返回：从头数').first().waitFor(); // 包声明的脚本跟着运行
  // 历史弹窗不受清零影响：默认今天，可以换时间段、自己选起止
  const layer = await layerPage(app);
  await ui.getByRole('button', { name: '历史', exact: true }).click();
  const past = layer.getByRole('dialog', { name: '历史成绩' });
  const line = (table: number) => past.getByRole('table').nth(table).getByRole('row').nth(1).getByRole('cell').allInnerTexts();
  await expect.poll(() => line(0)).toEqual(['+20', '50.0%', '1 / 1 / 0', '20']);
  expect(await line(1)).toEqual(['+20', '50.0%', '1 / 1 / 0', '20']);
  await past.getByRole('button', { name: '全部', exact: true }).click();
  await expect.poll(() => line(0)).toEqual(['+120', '66.7%', '2 / 1 / 0', '30']);
  // 每天也分，只有第一类的那天不分
  const byDay = await names(past.getByRole('table').nth(1));
  expect(byDay.slice(1)).toEqual(['甲', '乙', expect.stringMatching(/^\d{4}-/)]);
  expect((await names(past.getByRole('table').first())).slice(0, 3)).toEqual(['模拟', '甲', '乙']);
  await layer.screenshot({ path: shot('ui-history.png') });
  // 按住标题能拖动，拖不出窗口；拖完还开着，按钮照常能点
  const drag = async (dx: number, dy: number) => {
    const { x, y } = (await past.getByRole('heading', { name: /历史成绩/ }).boundingBox())!;
    await layer.mouse.move(x + 10, y + 10);
    await layer.mouse.down();
    await layer.mouse.move(x + 10 + dx, y + 10 + dy, { steps: 5 });
    await layer.mouse.up();
    return (await past.boundingBox())!;
  };
  const start = (await past.boundingBox())!;
  const moved = await drag(-120, 60);
  expect([Math.round(moved.x - start.x), Math.round(moved.y - start.y)]).toEqual([-120, 60]);
  const corner = await drag(-5000, -5000);
  expect([Math.round(corner.x), Math.round(corner.y)]).toEqual([0, 0]);
  await past.getByRole('button', { name: '昨天', exact: true }).click();
  await expect.poll(() => line(0)).toEqual(['0', '—', '0 / 0 / 0', '0']);
  await past.getByRole('button', { name: '自定义', exact: true }).click();
  await past.getByLabel('结束时间').fill('2020-01-01T00:00');
  await past.getByText('结束时间要晚于开始时间').waitFor();
  await past.getByLabel('开始时间').fill('2019-01-01T00:00');
  await past.getByText('这段时间还没有。').waitFor();
  await past.getByLabel('结束时间').fill('2099-01-01T00:00');
  await expect.poll(() => line(0)).toEqual(['+120', '66.7%', '2 / 1 / 0', '30']);
  await past.getByRole('button', { name: '关闭' }).click();
  await expect.poll(() => past.count()).toBe(0);
  const open = async () => (await Promise.all([app.waitForEvent('window'), ui.getByRole('button', { name: '查看看板' }).click()]))[0];
  let win = await open();
  const board = win.getByRole('main', { name: '订单看板' });
  const tile = (title: string) => board.getByText(title, { exact: true }).locator('..').locator('div').last().innerText();
  await expect.poll(() => tile('净输赢')).toBe('+120');
  expect(await Promise.all(['总单数', '下单单数', '赢 / 输 / 平', '预期输赢'].map(tile))).toEqual(['4', '3', '2 / 1 / 0', '-3']);
  await board.getByRole('listitem').getByText('没有信号').waitFor();
  // 横轴按单数，另标时间和停了多久；指上去两样都有
  const chart = board.getByRole('img', { name: '累计曲线' });
  await chart.getByText('停 40 天', { exact: true }).waitFor();
  const box = (await chart.boundingBox())!;
  await win.mouse.move(box.x + box.width - 20, box.y + box.height / 2);
  await chart.getByText(/^第 3 单 · \d\d:\d\d$/).waitFor();
  await chart.getByText('实际 120 · 预期 -3', { exact: true }).waitFor();
  await win.mouse.move(box.x + box.width / 3, box.y + box.height / 2);
  await chart.getByText(/^第 1 单 · \d\d\/\d\d \d\d:\d\d$/).waitFor();
  // 明细默认连没下的也列出来，可以只看一种
  const latest = () => board.locator('table').last().locator('tbody tr').evaluateAll((l) => l.map((r) => [...r.querySelectorAll('td')].map((c) => c.textContent).join(' ')));
  await expect.poll(latest).toEqual(['乙 — 没有信号', '乙 -10 照常', '甲 +30 照常', '甲 +100 照常']);
  await board.getByRole('button', { name: '只看没下单的' }).click();
  await expect.poll(latest).toEqual(['乙 — 没有信号']);
  await board.getByRole('button', { name: '只看下单的' }).click();
  await expect.poll(latest).toEqual(['乙 -10 照常', '甲 +30 照常', '甲 +100 照常']);
  await win.screenshot({ path: shot('ui-dashboard.png') });
  const who = board.getByLabel('账号', { exact: true });
  const chosen = () => who.locator('option:checked').textContent();
  expect(await chosen()).toBe('我的账号');
  // 只算当前账号的：换账号，计分板和看板跟着换；清零也只清自己的
  const user = ui.getByLabel('当前账号', { exact: true });
  await user.selectOption({ label: '别的账号' });
  await expect.poll(chosen, { timeout: 15_000 }).toBe('别的账号');
  await expect.poll(() => tile('净输赢')).toBe('-1,000');
  await ui.getByText(/启动开始/).waitFor();
  await user.selectOption({ label: '我的账号' });
  await ui.getByText(/清零开始/).waitFor();
  await expect.poll(() => tile('净输赢'), { timeout: 15_000 }).toBe('+120');
  await who.selectOption({ label: '全部账号' });
  await expect.poll(() => tile('净输赢')).toBe('-880');
  await who.selectOption({ label: '别的账号' });
  await expect.poll(() => tile('净输赢')).toBe('-1,000');
  await who.selectOption({ label: '我的账号' });
  await expect.poll(() => tile('净输赢')).toBe('+120');
  // 对照表：没在桌上先看正在用的方法；点桌名、方法名换方向；去这桌先问再去
  await board.getByRole('button', { name: '桌台对照', exact: true }).click();
  const cells = (name: string | RegExp) => board.getByRole('table', { name }).getByRole('row').evaluateAll((l) => l.map((r) => [...r.querySelectorAll('th,td')].map((c) => c.textContent).join(' ')));
  await expect.poll(() => cells('桌台对照')).toEqual(['桌台 快速 完整 ', '甲桌 100.0%2 0.0%2 去这桌', '丙桌 0.0%1 100.0%1 去这桌', '乙桌 0.0%1 100.0%1 去这桌']);
  const rank = board.getByRole('region', { name: '排名' });
  await rank.getByText(/^(快速|完整)：哪个桌台高$/).waitFor(); // 正在用哪种，看前面的用例改成了什么
  await board.getByRole('button', { name: '快速', exact: true }).click();
  await rank.getByText('快速：哪个桌台高').waitFor();
  expect((await rank.getByRole('rowheader').allInnerTexts())[0]).toBe('甲桌');
  await board.getByRole('button', { name: '乙桌', exact: true }).click();
  await rank.getByText('乙桌：哪个方法高').waitFor();
  await rank.getByText('正在用').waitFor();
  await board.getByRole('button', { name: '快速', exact: true }).click();
  // 按钮只在桌台表格里，排名只用来看
  expect(await rank.getByRole('button').count()).toBe(0);
  await board.getByRole('table', { name: '桌台对照' }).getByRole('button', { name: '去这桌 甲桌' }).click();
  await board.getByText('刚离开甲桌，还去吗？').waitFor();
  await win.screenshot({ path: shot('ui-compare.png') });
  await board.getByRole('button', { name: '还是去' }).click();
  await board.getByText('去甲桌，流程没在跑').waitFor();
  await board.getByRole('button', { name: '模拟', exact: true }).click();
  await expect.poll(() => tile('净输赢')).toBe('+120');
  await ui.getByRole('region', { name: '这桌的胜率' }).getByText('进了以后显示').waitFor();
  // 样式也带过去了；窗口能移动、能缩放，页面照常显示
  expect(await board.evaluate((el) => getComputedStyle(el).display)).toBe('flex');
  const native = await app.browserWindow(win);
  expect(await native.evaluate((w) => [w.isMovable(), w.isResizable(), w.getTitle()])).toEqual([true, true, '订单看板']);
  await native.evaluate((w) => w.setPosition(60, 80));
  await expect.poll(() => native.evaluate((w) => w.getPosition())).toEqual([60, 80]);
  expect(await ui.getByAltText('页面画面（暂停显示）').count()).toBe(0);
  // 再点一次不会开第二个
  await ui.getByRole('button', { name: '查看看板' }).click();
  expect(app.windows().filter((w) => w.url() === 'about:blank' && w !== win).length).toBe(app.windows().filter((w) => w.url() === 'about:blank').length - 1);

  await board.getByRole('button', { name: '按方案', exact: true }).click();
  const rows = () => board.locator('table').first().locator('tbody tr').evaluateAll((l) => l.map((r) => [...r.querySelectorAll('td')].map((c) => c.textContent).slice(0, 2).join(' ')));
  await expect.poll(rows).toEqual(['甲 2', '乙 1']);
  await board.getByLabel('时间范围').selectOption('1h');
  await expect.poll(() => tile('净输赢')).toBe('+20');
  await board.getByLabel('时间范围').selectOption('today');
  await expect.poll(() => tile('净输赢')).toBe('+20');
  await board.getByLabel('方案', { exact: true }).selectOption('乙');
  await expect.poll(() => tile('净输赢')).toBe('-10');
  await board.getByRole('button', { name: '实盘', exact: true }).click();
  await expect.poll(() => tile('下单单数')).toBe('0');
  await win.keyboard.press('Escape').catch(() => undefined); // 窗口随即关闭，按键的回执可能收不到
  await expect.poll(() => win.isClosed()).toBe(true);

  win = await open();
  await win.getByRole('listitem').getByText('没有信号').waitFor();
  await goto('配置');
  expect(win.isClosed()).toBe(false);
  await scheme.selectOption(before);
  await expect.poll(() => win.isClosed()).toBe(true);
  await expect.poll(() => scheme.inputValue()).toBe(before);
}, 60_000);

it('菜单和弹窗画在内嵌页面上面：页面照常显示、画面在动，开关马上看到效果；按 Esc、点外面关闭；窗口变大小、界面重新载入后也一样', async () => {
  let layer = await layerPage(app);
  const views = () =>
    app.evaluate(({ BrowserWindow }) => {
      const win = BrowserWindow.getAllWindows().find((w) => !w.webContents.getURL().startsWith('about:'))!;
      const [width, height] = win.getContentSize();
      return { size: { width, height }, list: win.contentView.children.map((v) => ({ layer: (v as Electron.WebContentsView).webContents.getURL() === 'about:blank', visible: v.getVisible(), bounds: v.getBounds() })) };
    });
  /** 从下到上：内嵌页面、浮层 */
  const shown = async () => (await views()).list.map((v) => [v.layer ? '浮层' : '页面', v.visible]);
  const open = [['页面', true], ['浮层', true]];
  const closed = [['页面', true], ['浮层', false]];
  // 上一条测试最后切了方案，浏览器可能还在打开，撞上时会报错
  await expect.poll(() => ui.evaluate(() => window.api.openBrowser().then(() => true, () => false)), { timeout: 10_000 }).toBe(true);
  await expect.poll(shown, { timeout: 10_000 }).toEqual(closed);

  const more = ui.getByRole('button', { name: '更多', exact: true });
  const menu = () => layer.getByRole('menu', { name: '更多' });
  await more.click();
  await menu().waitFor();
  await expect.poll(shown).toEqual(open);
  const button = (await more.boundingBox())!;
  const box = (await menu().boundingBox())!;
  expect(Math.abs(box.x + box.width - (button.x + button.width))).toBeLessThanOrEqual(1); // 右边对齐按钮
  await layer.screenshot({ path: shot('ui-more-menu.png') });

  // 菜单开着时页面没有停：开关一拨，标记框就没了
  const page = await viewPage();
  const frames = () => page.evaluate(() => new Promise<number>((r) => { let n = 0; const next = () => (++n, requestAnimationFrame(next)); next(); setTimeout(() => r(n), 500); }));
  expect(await frames()).toBeGreaterThan(5);
  const markers = layer.getByRole('switch', { name: '标记框显示' });
  await markers.click();
  await expect.poll(() => page.locator('page-overlay').count()).toBe(0);
  await markers.click();
  await expect.poll(() => page.locator('page-overlay').count()).toBe(1);

  await layer.mouse.click(5, 400);
  await expect.poll(shown).toEqual(closed);
  await browserMenu();
  await layer.getByRole('button', { name: '网络设置' }).click();
  await layer.getByRole('dialog', { name: '网络' }).waitFor();
  // 弹窗开着时重开浏览器：新的页面仍在弹窗下面
  await ui.evaluate(() => window.api.closeBrowser());
  await ui.evaluate(() => window.api.openBrowser());
  expect(await shown()).toEqual(open);
  await layer.keyboard.press('Escape');
  await expect.poll(shown).toEqual(closed);

  // 连着开关：最后是关着的，浮层不能留在上面挡住点击
  for (let i = 0; i < 5; i++) {
    await more.click();
    await layer.keyboard.press('Escape');
  }
  await expect.poll(shown).toEqual(closed);

  const size = (await views()).size as { width: number; height: number };
  await app.evaluate(({ BrowserWindow }, s) => BrowserWindow.getAllWindows().find((w) => !w.webContents.getURL().startsWith('about:'))!.setContentSize(s.width - 80, s.height - 60), size);
  await expect.poll(async () => { const v = await views(); const b = v.list.at(-1)!.bounds; return b.width === v.size.width && b.height === v.size.height && b.width !== size.width; }).toBe(true);
  await app.evaluate(({ BrowserWindow }, s) => BrowserWindow.getAllWindows().find((w) => !w.webContents.getURL().startsWith('about:'))!.setContentSize(s.width, s.height), size);

  await ui.reload();
  await more.waitFor();
  layer = await layerPage(app);
  await more.click();
  await menu().waitFor();
  await expect.poll(shown).toEqual(open);
  await layer.keyboard.press('Escape');
  await expect.poll(shown).toEqual(closed);
  await ui.evaluate(() => window.api.closeBrowser());
}, 60_000);

it('改完立即关闭窗口，防抖中的修改也会保存', async () => {
  await ui.locator('input[value="test_user_01"]').fill('changed_user');
  const exited = new Promise((r) => app.process().once('exit', r));
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((w) => !w.webContents.getURL().startsWith('about:'))!.close());
  await exited;
  const cfg = await savedConfig();
  expect(cfg.variables.find((v) => v.name === '测试账号')?.value).toBe('changed_user');
}, 30_000);
