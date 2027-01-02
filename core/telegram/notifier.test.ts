import { describe, expect, it } from 'vitest';
import { DashboardSchema, dashboardStats, DashboardQuerySchema } from '../../shared/dashboard';
import { NotifySettingsSchema, scoreLines } from '../../shared/notify';
import { Notifier } from './notifier';
import { Telegram, TelegramError } from './api';

const MIN = 60_000;

function setup(over: object = {}) {
  const at = { now: new Date(2027, 0, 2, 12).getTime(), live: true, fails: [] as Error[] };
  const settings = NotifySettingsSchema.parse({ token: '1:a', chatId: '9', ...over });
  const sent: string[] = [];
  const logs: string[] = [];
  const waits: number[] = [];
  const n = new Notifier({
    settings: () => settings,
    live: () => at.live,
    account: () => '甲',
    score: (m) => [m ? `近 ${m}` : '今天'],
    send: async (_s, text) => {
      const e = at.fails.shift();
      if (e) throw e;
      sent.push(text);
    },
    retryable: (e) => e instanceof TelegramError && e.retry,
    log: (_l, m) => void logs.push(m),
    wait: async (ms) => void waits.push(ms),
    now: () => at.now,
  });
  const settle = () => new Promise((r) => setTimeout(r));
  /** 过 m 分钟，每分钟看一次 */
  const pass = async (m: number) => {
    for (let i = 0; i < m; i++) {
      at.now += MIN;
      n.tick();
    }
    await settle();
  };
  return { n, at, settings, sent, logs, waits, settle, pass };
}

const east = -new Date().getTimezoneOffset();
const zone = `UTC${east < 0 ? '-' : '+'}${Math.floor(Math.abs(east) / 60)}${east % 60 ? `:${Math.abs(east) % 60}` : ''}`;

describe('手机通知', () => {
  it('默认全部勾选、60 分钟、总开关开', () => {
    expect(NotifySettingsSchema.parse({})).toEqual({ on: true, token: '', chatId: '', chats: [], operators: '', halts: { profit: true, loss: true, kicked: true, fault: true }, report: true, remote: true, everyMinutes: 60 });
  });

  it('停止投注：带账号、原因和成绩；没勾的、没在真实执行的、总开关关了的不发', async () => {
    const t = setup({ halts: { kicked: false } });
    t.n.halted('loss', '到了上限');
    t.n.halted('kicked', '被挤');
    t.at.live = false;
    t.n.halted('profit', '赢够了');
    t.at.live = true;
    t.settings.on = false;
    t.n.halted('profit', '赢够了');
    await t.settle();
    expect(t.sent).toEqual([`**停止投注：止损**\n账号：甲\n时间：12:00（${zone}）\n到了上限\n今天`]);
  });

  it('脚本报过的原因，流程随后因它暂停不再报；别的故障照报；没勾那一种的也不换成故障报', async () => {
    const t = setup({ halts: { loss: false } });
    t.n.halted('loss', '净输 5 局');
    t.n.halted('fault', '自动暂停：净输 5 局');
    t.n.halted('fault', '步骤 3 失败');
    await t.settle();
    expect(t.sent.map((x) => x.split('\n')[3])).toEqual(['步骤 3 失败']);
  });

  it('定时：真实执行满了时间才发；停很久再开始重新计时，停一下接着算；没勾、总开关关了不发', async () => {
    const t = setup();
    t.n.tick();
    await t.pass(59);
    expect(t.sent).toEqual([]);
    await t.pass(1);
    expect(t.sent).toEqual([`**定时成绩**\n账号：甲\n时间：13:00（${zone}）\n近 60`]);
    await t.pass(30);
    t.at.live = false;
    await t.pass(5);
    t.at.live = true;
    await t.pass(25);
    expect(t.sent.length).toBe(2);
    t.at.live = false;
    await t.pass(200);
    t.at.live = true;
    await t.pass(60);
    expect(t.sent.length).toBe(2);
    await t.pass(1);
    expect(t.sent.length).toBe(3);
    t.settings.report = false;
    await t.pass(120);
    t.settings.report = true;
    t.settings.on = false;
    await t.pass(120);
    expect(t.sent.length).toBe(3);
  });

  it('网络断了过一会儿再发，设置不对的不再试；发不出去只写日志', async () => {
    const t = setup();
    t.at.fails = [new TelegramError('断网', true)];
    t.n.halted('loss', 'a');
    await t.settle();
    expect([t.sent.length, t.waits]).toEqual([1, [5000]]);
    t.at.fails = [new TelegramError('token 不对', false)];
    t.n.halted('loss', 'b');
    await t.settle();
    expect([t.sent.length, t.logs.at(-1)]).toEqual([1, 'Telegram 通知「停止投注：止损」没发出去：token 不对']);
  });

  it('成绩：合计、分开的几行、最近一段、余额', () => {
    const spec = DashboardSchema.parse({ dataset: 'd', time: 'at', value: 'net', amount: 'cost', decided: '流水', split: { field: 'm', values: ['实盘'] }, groups: [{ label: 'k', field: 'k', names: { a: '主策略', b: '补注' } }], parts: { group: 'k' } });
    const rows = [[1, 'a', 1250, 1250], [2, 'a', -625, 625], [3, 'b', 0, 125]].map(([at, k, net, cost]) => ({ at, k, net, cost, m: '实盘' }));
    const stats = (since: number) => dashboardStats(rows, spec, DashboardQuerySchema.parse({ split: '实盘', since }));
    expect(scoreLines(spec, [{ label: '今天', stats: stats(0) }, { label: '近 60 分钟', stats: stats(3) }], { value: '1,000.50' })).toEqual([
      '余额：**1,000.50**',
      '', '**今天**',
      '> 综合 **+625** · 胜率 50.0%', '> 1 胜 1 负 1 平', '> 流水 1,875', '> ',
      '> 主策略 **+625** · 胜率 50.0%', '> 1 胜 1 负 0 平', '> 流水 1,875', '> ',
      '> 补注 **0** · 胜率 —', '> 0 胜 0 负 1 平', '> 流水 0',
      // 这段时间没下过主策略，不列
      '', '**近 60 分钟**',
      '> 综合 **0** · 胜率 —', '> 0 胜 0 负 1 平', '> 流水 0', '> ',
      '> 补注 **0** · 胜率 —', '> 0 胜 0 负 1 平', '> 流水 0',
    ]);
    expect(scoreLines(spec, [{ label: '今天', stats: stats(0) }], { value: undefined })[0]).toBe('余额：**读不到**');
    // 不是当前账号的没有余额可读，不列
    expect(scoreLines(spec, [{ label: '今天', stats: stats(0) }]).join('\n')).not.toContain('余额');
  });
});

describe('Telegram 接口', () => {
  const reply = (status: number, body: unknown) => async () => new Response(JSON.stringify(body), { status });

  it('列出给机器人发过消息的对话，新的在前、不重复', async () => {
    const chat = (id: number, o: object) => ({ update_id: 1, message: { date: 1, chat: { id, ...o } } });
    const tg = new Telegram(reply(200, { ok: true, result: [chat(1, { first_name: '张', last_name: '三' }), chat(-2, { title: '群' }), chat(1, { first_name: '张', last_name: '三' }), { update_id: 4, edited_message: {} }, { update_id: 5, my_chat_member: { chat: { id: -3, title: '刚拉进的群' }, new_chat_member: { status: 'member' } } }, { update_id: 6, my_chat_member: { chat: { id: -4, title: '移出的群' }, new_chat_member: { status: 'left' } } }] }));
    expect(await tg.chats('1:a')).toEqual([{ id: '-3', name: '刚拉进的群' }, { id: '1', name: '张 三' }, { id: '-2', name: '群' }]);
  });

  it('加粗、引用框变成样式，别的字符原样发', async () => {
    let body: any;
    await new Telegram(async (_u, init) => ((body = JSON.parse(init.body as string)), new Response('{"ok":true}'))).send('1:a', '9', '**标题**\n<甲> & *乙*\n> 综合 **5** 元\n> 流水 6\n\n> 再一框');
    expect(body.text).toBe('标题\n<甲> & *乙*\n综合 5 元\n流水 6\n\n再一框');
    expect(body.entities.map((e: any) => [e.type, body.text.slice(e.offset, e.offset + e.length)])).toEqual([['bold', '标题'], ['blockquote', '综合 5 元\n流水 6'], ['bold', '5'], ['blockquote', '再一框']]);
  });

  it('报错说清原因，不带 token；断网、对方忙可以再试', async () => {
    const fail = (fetcher: ConstructorParameters<typeof Telegram>[0], token = '1:secret') => new Telegram(fetcher).send(token, '9', 'x').catch((e: TelegramError) => [e.message, e.retry]);
    expect(await fail(reply(401, { ok: false, description: 'Unauthorized' }))).toEqual([expect.stringContaining('token 不对'), false]);
    expect(await fail(reply(200, {}), 'abc')).toEqual([expect.stringContaining('连冒号前面的数字一起'), false]);
    expect(await fail(reply(400, { ok: false, description: 'Bad Request: chat not found' }))).toEqual([expect.stringContaining('找不到这个对话'), false]);
    expect(await fail(reply(429, { ok: false, description: 'Too Many Requests' }))).toEqual([expect.stringContaining('429'), true]);
    const offline = await fail(async (url) => Promise.reject(new Error(`连不上 ${url}`)));
    expect(offline).toEqual(['连不上 Telegram，检查网络或代理', true]);
  });
});
