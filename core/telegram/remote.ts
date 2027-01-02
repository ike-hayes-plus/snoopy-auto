/**
 * 在 Telegram 里操作：应用开着时一直等机器人收到的消息，启动、停止流程，查成绩，切换账号，改设置。
 * 只认设置里的那个对话：本人的私聊，或一个群（群里谁都能操作，设置里指定了人就只认这些人）。
 * 刚开始听之前、隔太久才收到的启动和改数不执行，免得过时的「启动」突然生效。
 */
import { isGroup, mayOperate, NEXTS, nextLabel, SCORE_RANGES, scoreRangeLabel, type Next, type NotifySettings, type ScoreRange, type TelegramChat } from '../../shared/notify';
import { t } from '../../shared/i18n';
import { TelegramError, type Telegram, type TelegramMessage } from './api';

const POLL_S = 25;
const STALE_MS = 2 * 60_000;
const RETRY_MS = [5_000, 15_000, 60_000];

type Button = 'start' | 'stop' | 'status' | 'accounts' | 'settings';
/** 要做的事：按钮、看某一段成绩、换成某个账号、停了以后怎么继续、打开观察、改一项设置（edit 点了哪一项，pick 选了第几个，fill 要自己填，set 填了数字）、看和开关通知 */
export type RemoteAction = { do: 'start' | 'stop' | 'accounts' | 'settings' | 'observe' } | { do: 'account'; id: string } | { do: 'status'; range: ScoreRange } | { do: 'next'; next: Next } | { do: 'edit' | 'fill'; id: string } | { do: 'pick'; id: string; index: number } | { do: 'set'; id: string; value: number } | { do: 'notices'; change: string };
export interface Choice {
  label: string;
  data: string;
}
/** 回的话；choices 为消息下面给人选的，一行一组；number 为等人填数字的那一项；confirm 不为空时先问一句，点了「确定」才做，做完回它返回的话；back 为上一层的按钮，有它就能返回，问的时候点「取消」也回到那里 */
export interface RemoteReply {
  text: string;
  choices?: Choice[][];
  number?: { id: string; name: string };
  back?: string;
  confirm?(): Promise<string>;
}
const CONFIRM_MS = 2 * 60_000;

const actions = (): { command: Button; label: string }[] => [
  { command: 'start', label: t('启动', 'Start') },
  { command: 'stop', label: t('停止', 'Stop') },
  { command: 'status', label: t('查成绩', 'Results') },
  { command: 'accounts', label: t('切换账号', 'Switch account') },
  { command: 'settings', label: t('设置', 'Settings') },
];

/** 常驻在输入框下面的菜单。群里点它等于回复机器人的消息，所以机器人收得到（群里的普通消息它默认收不到） */
export const remoteKeyboard = () => ({ keyboard: [actions().slice(0, 3), actions().slice(3)].map((row) => row.map((a) => ({ text: a.label }))), resize_keyboard: true, is_persistent: true });

/** 成绩消息下面的按钮：换一段时间看 */
const rangeKeyboard = () => ({ inline_keyboard: [SCORE_RANGES.map((r) => ({ text: scoreRangeLabel(r), callback_data: r }))] });

export const choiceKeyboard = (rows: Choice[][]) => ({ inline_keyboard: rows.map((row) => row.map((c) => ({ text: c.label, callback_data: c.data }))) });
const button = (label: string, data: string) => choiceKeyboard([[{ label, data }]]);
/** 直接弹出输入框，填的就是对这条消息的回复，群里也收得到 */
const numberKeyboard = (name: string) => ({ force_reply: true, input_field_placeholder: t(`${name}：只填数字`, `${name}: number only`).slice(0, 64) });

export const nextChoice = (next: Next): Choice => ({ label: nextLabel(next), data: `next:${next}` });
const confirmKeyboard = (id: number) => ({ inline_keyboard: [[{ text: t('确定', 'Confirm'), callback_data: `yes:${id}` }, { text: t('取消', 'Cancel'), callback_data: `no:${id}` }]] });

/** 消息下面的按钮要做的事 */
function tapped(data: string): RemoteAction | null {
  const range = SCORE_RANGES.find((r) => r === data);
  if (range) return { do: 'status', range };
  if (data === 'observe' || data === 'settings' || data === 'accounts') return { do: data };
  const [, what, id] = /^(account|edit|fill):(.+)$/.exec(data) ?? [];
  if (id) return { do: what as 'account' | 'edit' | 'fill', id };
  const [, pick, index] = /^pick:(.+):(\d+)$/.exec(data) ?? [];
  if (pick) return { do: 'pick', id: pick, index: Number(index) };
  const [notices, change = ''] = /^notices(?::(\w+))?$/.exec(data) ?? [];
  if (notices) return { do: 'notices', change };
  const next = NEXTS.find((n) => `next:${n}` === data);
  return next ? { do: 'next', next } : null;
}

/** 听不懂的返回 null */
function actionOf(m: TelegramMessage): RemoteAction | null {
  if (m.tap) return tapped(m.tap.data);
  const said = m.text.trim().replace(/^\//, '').replace(/@\w+$/, '').toLowerCase();
  const button = actions().find((a) => a.command === said || a.label.toLowerCase() === said)?.command;
  if (!button) return null;
  return button === 'status' ? { do: 'status', range: 'today' } : { do: button };
}

/** 听不懂时回的话 */
const help = () => t(`点下面的按钮：${actions().map((a) => a.label).join('、')}`, `Use the buttons below: ${actions().map((a) => a.label).join(', ')}`);

export interface RemoteDeps {
  settings(): NotifySettings | null;
  telegram: Pick<Telegram, 'messages' | 'setCommands' | 'send' | 'chats' | 'answerTap'>;
  /** 做不了就抛错，原因照样回 */
  act(a: RemoteAction): Promise<RemoteReply>;
  log(level: 'info' | 'warn', message: string): void;
  wait?(ms: number, signal: AbortSignal): Promise<void>;
  now?(): number;
}

const sleep = (ms: number, signal: AbortSignal) =>
  new Promise<void>((done) => {
    const end = () => (clearTimeout(timer), signal.removeEventListener('abort', end), done());
    const timer = setTimeout(end, ms);
    signal.addEventListener('abort', end);
  });

export class TelegramRemote {
  private key = '';
  private abort: AbortController | null = null;
  /** 见过的对话，新的在前：取过的消息「自动获取」就查不到了 */
  private seen: TelegramChat[] = [];
  /** 等着点「确定」的那一件；问了新的，旧的就作废 */
  private asking: { id: number; at: number; back?: string | undefined; run(): Promise<string> } | null = null;
  /** 等着填数字的那一项，和要谁填 */
  private filling: { id: string; from: string; at: number } | null = null;
  /** 问到第几个；从当前时间数起，重开应用后不会和以前消息上的按钮重号 */
  private asked = Date.now();

  constructor(private readonly deps: RemoteDeps) {}

  /** 设置变了：该听就听，不该听就停；和听有关的没变时不动 */
  sync(): void {
    const s = this.deps.settings();
    const key = s?.on && s.remote && s.token && s.chatId ? `${s.token} ${s.chatId} ${s.operators}` : '';
    if (key === this.key) return;
    this.stop();
    this.key = key;
    if (!s || !key) return;
    this.abort = new AbortController();
    void this.listen(s, this.abort.signal);
  }

  stop(): void {
    this.abort?.abort();
    this.abort = null;
    this.key = '';
  }

  /** 给机器人发过消息的对话，新的在前。同一个机器人不能两处同时等消息，先停下来再查 */
  async chats(token: string): Promise<TelegramChat[]> {
    this.stop();
    try {
      await this.recall(token);
      return this.seen;
    } finally {
      this.sync();
    }
  }

  private async listen(s: NotifySettings, signal: AbortSignal): Promise<void> {
    const { telegram, log } = this.deps;
    let offset: number | null = null;
    let fails = 0;
    while (!signal.aborted) {
      try {
        if (offset === null) {
          await telegram.setCommands(s.token, actions().map((a) => ({ command: a.command, description: a.label })));
          // 以前的都算看过，不执行，只记下有哪些对话：先看一遍，再从最后一条往后听
          await this.recall(s.token);
          const old = await telegram.messages(s.token, -1, 0, signal);
          old.forEach((m) => this.remember(m));
          offset = (old.at(-1)?.update ?? -1) + 1;
        }
        const list = await telegram.messages(s.token, offset, POLL_S, signal);
        if (signal.aborted) return;
        if (fails) log('info', t('Telegram 又连上了', 'Telegram is connected again'));
        fails = 0;
        for (const m of list) {
          offset = m.update + 1;
          this.remember(m);
          await this.handle(s, m);
        }
      } catch (e) {
        if (signal.aborted) return;
        if (!fails) log('warn', t(`收不到 Telegram 里的操作：${(e as Error).message}`, `Can't receive Telegram commands: ${(e as Error).message}`));
        if (e instanceof TelegramError && !e.retry) return; // 设置不对，改了会重新听
        await (this.deps.wait ?? sleep)(RETRY_MS[Math.min(fails++, RETRY_MS.length - 1)]!, signal);
      }
    }
  }

  /** 把 Telegram 那边还留着的对话记下来 */
  private async recall(token: string): Promise<void> {
    for (const chat of (await this.deps.telegram.chats(token)).reverse()) this.remember({ chat });
  }

  private remember({ chat }: Pick<TelegramMessage, 'chat'>): void {
    if (chat) this.seen = [chat, ...this.seen.filter((c) => c.id !== chat.id)].slice(0, 20);
  }

  private async handle(s: NotifySettings, m: TelegramMessage): Promise<void> {
    const { telegram, log } = this.deps;
    if (m.chat?.id !== s.chatId) return;
    if (!mayOperate(s, m.from)) {
      const no = t(`你不能操作。要能操作，把你的 ID ${m.from} 填到应用的「只让谁操作」里`, `You can't do this. To allow it, add your ID ${m.from} under "Only these people" in the app`);
      if (m.tap) await telegram.answerTap(s.token, m.tap.id, no).catch(() => undefined);
      else if (actionOf(m)) await telegram.send(s.token, s.chatId, no).catch(() => undefined);
      return;
    }
    const now = this.deps.now?.() ?? Date.now();
    const reply = (text: string, keyboard: object = remoteKeyboard()) => telegram.send(s.token, s.chatId, text, keyboard).catch((e: Error) => log('warn', t(`Telegram 没回上话：${e.message}`, `Couldn't reply in Telegram: ${e.message}`)));
    const failed = (e: Error) => reply(t(`没成功：${e.message}`, `Failed: ${e.message}`));
    if (m.tap) await telegram.answerTap(s.token, m.tap.id).catch(() => undefined);

    const act = (a: RemoteAction, before = '') => this.deps.act(a).then(async ({ text, choices, number, confirm, back }) => {
      const say = before + text;
      if (number) {
        this.filling = { id: number.id, from: m.from, at: now };
        // 弹输入框的消息带不了按钮，所以「取消」放在前一条
        await reply(say, button(t('取消', 'Cancel'), back!));
        return reply(t('在这里填：', 'Type it here:'), numberKeyboard(number.name));
      }
      if (confirm) {
        this.asking = { id: ++this.asked, at: now, back, run: confirm };
        return reply(say, confirmKeyboard(this.asked));
      }
      if (choices) return reply(say, choiceKeyboard([...choices, ...(back ? [[{ label: t('‹ 返回', '‹ Back'), data: back }]] : [])]));
      return reply(say, a.do === 'status' ? rangeKeyboard() : undefined);
    });

    const [, answer, id] = /^(yes|no):(\d+)$/.exec(m.tap?.data ?? '') ?? [];
    if (answer) {
      const ask = this.asking?.id === Number(id) ? this.asking : null;
      if (!ask || now - ask.at > CONFIRM_MS) return void (await reply(t('这个已经过期了，没有执行', 'This has expired; nothing was done')));
      this.asking = null;
      if (answer === 'yes') return void (await ask.run().then((text) => reply(text), failed));
      const cancelled = t('已取消，没有改', 'Cancelled; nothing changed');
      const back = ask.back && tapped(ask.back);
      return void (await (back ? act(back, `${cancelled}\n\n`).catch(failed) : reply(cancelled)));
    }

    const filling = this.filling?.from === m.from && now - this.filling.at <= CONFIRM_MS ? this.filling : null;
    const filled = filling && !m.tap && /^\d[\d,]*(\.\d+)?$/.test(m.text.trim()) ? Number(m.text.replaceAll(',', '')) : null;
    let action: RemoteAction | null = filled === null ? actionOf(m) : { do: 'set', id: filling!.id, value: filled };
    if (action) this.filling = null;
    const group = isGroup(s.chatId);
    if (group && action?.do === 'start') action = { do: 'next', next: 'start' }; // 人多容易误点，再问一次
    if (!action && group && m.text && !m.text.startsWith('/')) return; // 群里聊天，不是对机器人说的
    if (!action) return void (await reply(help()));
    // 停止、查成绩晚到也照做；消息下面的按钮没有点的时间，但都要再确认
    if (!m.tap && (action.do === 'start' || action.do === 'set') && now - m.at > STALE_MS) return void (await reply(t(`「${m.text}」隔得太久才收到，没有执行。还要的话再发一次`, `"${m.text}" arrived too late and was not carried out. Send it again if you still want it`)));
    const said = m.text || (action.do === 'next' ? nextLabel(action.next) : action.do === 'account' ? t('切换账号', 'Switch account') : action.do === 'observe' ? t('打开观察', 'Turn observe on') : t('设置', 'Settings'));
    if (action.do !== 'status') log('info', t(`Telegram 里的操作：${said}`, `From Telegram: ${said}`));
    await act(action).catch((e: Error) => {
      if (filled !== null) this.filling = filling; // 填得不对，接着等他重填
      return failed(e);
    });
  }
}
