import { describe, expect, it } from 'vitest';
import { NotifySettingsSchema } from '../shared/notify';
import { TelegramError, type TelegramMessage } from './telegram';
import { TelegramRemote } from './telegram-remote';

const NOW = 1_800_000_000_000;

function setup(old: TelegramMessage[] = []) {
  let settings = NotifySettingsSchema.parse({ token: '1:a', chatId: '9' });
  const inbox: (TelegramMessage[] | Error)[] = [];
  const offsets: number[] = [];
  const replies: { text: string; keyboard: any }[] = [];
  const acts: string[] = [];
  const logs: string[] = [];
  const taps: string[] = [];
  let polls = 0;
  let later = 0;
  const remote = new TelegramRemote({
    settings: () => settings,
    telegram: {
      setCommands: async () => undefined,
      chats: async () => [],
      send: async (_t, _c, text, keyboard) => void replies.push({ text, keyboard }),
      answerTap: async (_t, id, alert) => void taps.push(alert ? `${id} ${alert}` : id),
      messages: async (_t, offset, wait, signal) => {
        if (wait === 0) return old;
        offsets.push(offset);
        polls++;
        while (!inbox.length && !signal!.aborted) await new Promise((r) => setTimeout(r, 1));
        polls--;
        const next = inbox.shift() ?? [];
        if (next instanceof Error) throw next;
        return next;
      },
    },
    act: async (a) => {
      acts.push(Object.values(a).join(' '));
      if (a.do === 'stop') throw new Error('停不了');
      if (a.do === 'next' || a.do === 'set') return { text: '要做吗', confirm: async () => (acts.push('确定了'), '做好了') };
      return { text: `做了 ${a.do}` };
    },
    help: () => '怎么用',
    log: (_l, m) => void logs.push(m),
    wait: async () => undefined,
    now: () => NOW + later,
  });
  let update = 100;
  const msg = (text: string, over: Partial<TelegramMessage> = {}): TelegramMessage => ({ update: update++, chat: { id: '9', name: '我' }, from: '9', at: NOW - 1000, text, ...over });
  const give = async (...list: (TelegramMessage | Error)[]) => {
    for (const m of list) inbox.push(m instanceof Error ? m : [m]);
    await expect.poll(() => inbox.length).toBe(0);
    await new Promise((r) => setTimeout(r, 10));
  };
  return { remote, msg, give, offsets, replies, acts, logs, taps, polls: () => polls, wait: (ms: number) => (later += ms), set: (o: object) => ((settings = { ...settings, ...o }), remote.sync()) };
}

describe('在 Telegram 里操作', () => {
  it('按钮和命令都认；做不成的把原因回过去；别的话回按钮', async () => {
    const t = setup();
    t.remote.sync();
    await t.give(t.msg('启动'), t.msg('/start@my_bot'), t.msg('/stop'), t.msg('你好'));
    expect(t.acts).toEqual(['start', 'start', 'stop']);
    expect(t.replies.map((r) => r.text)).toEqual(['做了 start', '做了 start', '没成功：停不了', '怎么用']);
    expect(t.replies[0]!.keyboard.keyboard[0].map((b: any) => b.text)).toEqual(['启动', '停止', '查成绩']);
    t.remote.stop();
  });

  it('查成绩先给今天的，下面的按钮换别的时间段', async () => {
    const t = setup();
    t.remote.sync();
    await t.give(t.msg('查成绩'), t.msg('', { at: 0, tap: { id: 'q1', data: '7d' } }), t.msg('', { at: 0, tap: { id: 'q2', data: 'board' } }));
    expect(t.acts).toEqual(['status today', 'status 7d', 'status board']);
    expect(t.taps).toEqual(['q1', 'q2']);
    expect(t.replies[0]!.keyboard.inline_keyboard[0].map((b: any) => b.text)).toEqual(['今天', '昨天', '近 7 天', '计分板']);
    t.remote.stop();
  });

  it('改数、停了以后继续：先问，点「确定」才做，只做一次；点「不用了」、过期、问了新的都不做', async () => {
    const t = setup();
    t.remote.sync();
    const tap = (data: string) => t.msg('', { at: 0, tap: { id: 'q', data } });
    const yes = () => t.replies.at(-1)!.keyboard.inline_keyboard[0][0].callback_data as string;
    await t.give(t.msg('单日亏损上限 35,000'));
    expect([t.acts, t.replies.at(-1)!.text]).toEqual([['set 单日亏损上限 35000'], '要做吗']);
    const first = yes();
    await t.give(tap(first), tap(first));
    expect(t.acts.slice(1)).toEqual(['确定了']);
    expect(t.replies.slice(-2).map((r) => r.text)).toEqual(['做好了', '这个已经过期了，没有执行']);
    await t.give(tap('next:live'));
    await t.give(tap(yes().replace('yes', 'no')));
    await t.give(tap('next:board'));
    const old = yes();
    await t.give(tap('next:start'), tap(old));
    const late = t.replies.at(-2)!.keyboard.inline_keyboard[0][0].callback_data;
    t.wait(3 * 60_000);
    await t.give(tap(late));
    expect(t.acts.slice(2)).toEqual(['next live', 'next board', 'next start']);
    t.remote.stop();
  });

  it('发到群里：谁都能操作，也有常驻菜单，启动要再确认；聊天不理；别的对话不认', async () => {
    const t = setup();
    t.set({ chatId: '-5' });
    const group = { chat: { id: '-5', name: '群' } };
    await t.give(t.msg('/status@my_bot', group), t.msg('吃饭了吗', group), t.msg('启动', group), t.msg('/start', group), t.msg('停止', group), t.msg('上限 5', group), t.msg('/帮助', group), t.msg('/stop'));
    expect(t.acts).toEqual(['status today', 'next start', 'next start', 'stop', 'set 上限 5']);
    expect(t.replies.at(-1)!.keyboard.keyboard[0].map((b: any) => b.text)).toEqual(['启动', '停止', '查成绩']);
    // 指定了人：只认这些人，别人会看到自己的 ID；换回私聊就不看它
    t.set({ operators: '7，9' });
    const [acts, replies] = [t.acts.length, t.replies.length];
    await t.give(t.msg('', { ...group, from: '8', tap: { id: 'q', data: 'today' } }), t.msg('停止', { ...group, from: '8' }), t.msg('你好', { ...group, from: '8' }));
    expect([t.acts.length, t.replies.length]).toEqual([acts, replies + 1]);
    expect([t.taps.at(-1), t.replies.at(-1)!.text]).toEqual([expect.stringContaining('你的 ID 8 '), expect.stringContaining('你的 ID 8 ')]);
    await t.give(t.msg('停止', group), t.msg('停止', { ...group, from: '7' }));
    expect(t.acts.length).toBe(acts + 2);
    t.set({ chatId: '9', operators: '7' });
    await t.give(t.msg('/stop'));
    expect(t.acts.length).toBe(acts + 3);
    t.remote.stop();
  });

  it('重开应用以后，以前消息上的「确定」不算数', async () => {
    const a = setup();
    a.remote.sync();
    await a.give(a.msg('上限 5'));
    const yes = a.replies[0]!.keyboard.inline_keyboard[0][0].callback_data;
    a.remote.stop();
    await new Promise((r) => setTimeout(r, 5));
    const b = setup();
    b.remote.sync();
    await b.give(b.msg('上限 9'), b.msg('', { tap: { id: 'q', data: yes } }));
    expect(b.acts).toEqual(['set 上限 9']);
    b.remote.stop();
  });

  it('不执行：别人发的、群里的、开始听之前的、隔太久才收到的', async () => {
    const t = setup([{ update: 50, chat: { id: '9', name: '我' }, from: '9', at: NOW - 1000, text: '启动' }]);
    t.remote.sync();
    await t.give(t.msg('启动', { chat: { id: '8', name: '别人' } }), t.msg('启动', { chat: { id: '-5', name: '群' } }), t.msg('启动', { at: NOW - 10 * 60_000 }));
    expect(t.offsets[0]).toBe(51);
    expect(t.acts).toEqual([]);
    expect(t.replies.map((r) => r.text)).toEqual([expect.stringContaining('隔得太久')]);
    await t.give(t.msg('停止', { at: NOW - 10 * 60_000 }));
    expect(t.acts).toEqual(['stop']);
    expect((await t.remote.chats('1:a')).map((c) => c.name)).toEqual(['我', '群', '别人']);
    t.remote.stop();
  });

  it('断网后接着听、不重复执行，只提示一次；设置不对就停；关了总开关或这一项不听，改别的不重连', async () => {
    const t = setup();
    t.remote.sync();
    await t.give(t.msg('启动'), new TelegramError('断网', true), new TelegramError('断网', true), t.msg('启动'));
    expect(t.acts).toEqual(['start', 'start']);
    expect(t.logs.filter((l) => l.includes('断网')).length).toBe(1);
    const before = t.offsets.length;
    t.set({ everyMinutes: 5 });
    expect(t.offsets.length).toBe(before);
    t.set({ on: false });
    await expect.poll(t.polls).toBe(0);
    t.set({ on: true });
    await expect.poll(t.polls).toBe(1);
    t.set({ remote: false });
    await expect.poll(t.polls).toBe(0);
    t.set({ remote: true });
    await t.give(new TelegramError('token 不对', false));
    expect(t.polls()).toBe(0);
  });
});
