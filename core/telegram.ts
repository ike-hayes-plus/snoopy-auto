/**
 * Telegram 机器人：发消息、找出给机器人发过消息的对话。报错里不带网址：网址里有 token。
 */
import { z } from 'zod';
import { t } from '../shared/i18n';
import type { TelegramChat } from '../shared/notify';

const TIMEOUT_MS = 15_000;
const TOKEN = /^\d+:[\w-]+$/;

const Reply = z.object({ ok: z.boolean(), result: z.unknown().optional(), description: z.string().optional() });
const Chat = z.object({ id: z.number(), title: z.string().optional(), first_name: z.string().optional(), last_name: z.string().optional(), username: z.string().optional() });
const Updates = z.array(
  z.object({
    update_id: z.number(),
    message: z.object({ chat: Chat, from: z.object({ id: z.number() }).optional(), date: z.number(), text: z.string().default('') }).optional(),
    channel_post: z.object({ chat: Chat }).optional(),
    callback_query: z.object({ id: z.string(), from: z.object({ id: z.number() }), data: z.string().default(''), message: z.object({ chat: Chat }).optional() }).optional(),
  }),
);

export interface TelegramMessage {
  /** 消息的先后编号；取过的不再取 */
  update: number;
  chat?: TelegramChat;
  /** 谁发的 */
  from: string;
  /** 发出的时间（毫秒） */
  at: number;
  text: string;
  /** 点的是消息下面的按钮：要应答的编号和按钮带的内容 */
  tap?: { id: string; data: string };
}

const chatOf = (c: z.infer<typeof Chat>): TelegramChat => ({ id: String(c.id), name: c.title || [c.first_name, c.last_name].filter(Boolean).join(' ') || c.username || String(c.id) });

/** retry：网络断了、对方忙，过一会儿再发可能就行；设置不对的再发也没用 */
export class TelegramError extends Error {
  constructor(
    message: string,
    readonly retry: boolean,
  ) {
    super(message);
  }
}

function explain(status: number, description: string): string {
  if (status === 401 || status === 404) return t('token 不对：从 @BotFather 重新复制一次', 'Wrong token: copy it again from @BotFather');
  if (status === 403) return t('机器人发不了给你：在 Telegram 里打开它，点一下「开始」', "The bot can't message you: open it in Telegram and press Start");
  if (status === 409) return t('这个机器人正被别的程序占用', 'Another program is using this bot');
  if (/chat not found/i.test(description)) return t('找不到这个对话：先给机器人发一句话，再点「自动获取」', 'Chat not found: send the bot a message first, then click "Detect"');
  return t(`Telegram 返回错误（${status}）：${description}`, `Telegram returned an error (${status}): ${description}`);
}

export class Telegram {
  constructor(
    private readonly fetcher: (url: string, init: RequestInit) => Promise<Response>,
    private readonly base = 'https://api.telegram.org',
  ) {}

  /** keyboard：常驻在输入框下面的按钮，或消息下面的按钮 */
  async send(token: string, chatId: string, text: string, keyboard?: object): Promise<void> {
    if (!chatId) throw new TelegramError(t('还没填发给谁（Chat ID）', 'No chat ID yet'), false);
    await this.call(token, 'sendMessage', { chat_id: chatId, text, ...(keyboard ? { reply_markup: keyboard } : {}) });
  }

  /** 应答消息下面的按钮，不应答它会一直转圈 */
  async answerTap(token: string, id: string): Promise<void> {
    await this.call(token, 'answerCallbackQuery', { callback_query_id: id });
  }

  /** 输入框旁边菜单里的命令 */
  async setCommands(token: string, commands: { command: string; description: string }[]): Promise<void> {
    await this.call(token, 'setMyCommands', { commands });
  }

  /** 从 offset 起的消息，没有就最多等 waitS 秒；offset 为 -1 时只取最后一条。之前的不会再给 */
  async messages(token: string, offset: number, waitS: number, signal?: AbortSignal): Promise<TelegramMessage[]> {
    const updates = Updates.parse(await this.call(token, 'getUpdates', { offset, timeout: waitS }, waitS, signal));
    return updates.map(({ update_id: update, message: m, callback_query: q }) => {
      const chat = m?.chat ?? q?.message?.chat;
      return { update, chat: chat && chatOf(chat), from: String(m?.from?.id ?? q?.from.id ?? ''), at: (m?.date ?? 0) * 1000, text: m?.text ?? '', ...(q ? { tap: { id: q.id, data: q.data } } : {}) };
    });
  }

  /** 最近给机器人发过消息的对话，新的在前 */
  async chats(token: string): Promise<TelegramChat[]> {
    const updates = Updates.parse(await this.call(token, 'getUpdates', {}));
    const found = new Map<string, TelegramChat>();
    for (const u of updates.reverse()) {
      const c = (u.message ?? u.channel_post)?.chat;
      if (c && !found.has(String(c.id))) found.set(String(c.id), chatOf(c));
    }
    return [...found.values()];
  }

  private async call(token: string, method: string, body: object, waitS = 0, signal?: AbortSignal): Promise<unknown> {
    if (!token) throw new TelegramError(t('还没填机器人 token', 'No bot token yet'), false);
    if (!TOKEN.test(token)) throw new TelegramError(explain(401, ''), false);
    let status: number;
    let raw: unknown;
    try {
      const res = await this.fetcher(`${this.base}/bot${token}/${method}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.any([AbortSignal.timeout(TIMEOUT_MS + waitS * 1000), ...(signal ? [signal] : [])]) });
      status = res.status;
      raw = await res.json();
    } catch {
      throw new TelegramError(t('连不上 Telegram，检查网络或代理', "Can't reach Telegram; check the network or proxy"), true);
    }
    const reply = Reply.safeParse(raw);
    if (reply.success && reply.data.ok) return reply.data.result;
    throw new TelegramError(explain(status, reply.data?.description ?? ''), status === 409 || status === 429 || status >= 500);
  }
}
