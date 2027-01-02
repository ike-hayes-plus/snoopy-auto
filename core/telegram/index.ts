/**
 * Telegram 的全部功能，应用只用这一个类：停止投注时和定时发消息，在手机上操作。
 * api 收发消息；notifier 什么时候发什么；remote 收操作、画按钮、问「确定」；actions 每件事怎么做；
 * settings 能改的设置；results 成绩；host 要应用提供什么。
 */
import { reportOf } from '../../shared/dashboard';
import { t } from '../../shared/i18n';
import type { TelegramChat } from '../../shared/notify';
import { Actions } from './actions';
import { Telegram, TelegramError } from './api';
import { accountNow, type TelegramHost } from './host';
import { Notifier } from './notifier';
import { choiceKeyboard, nextChoice, remoteKeyboard, TelegramRemote, type Choice } from './remote';
import { Results } from './results';
import { editable } from './settings';

export type { TelegramHost } from './host';

export class TelegramLink {
  private readonly notifier: Notifier;
  private readonly remote: TelegramRemote;

  constructor(
    private readonly host: TelegramHost,
    fetcher: (url: string, init: RequestInit) => Promise<Response>,
    base?: string,
  ) {
    const api = new Telegram(fetcher, base);
    const results = new Results(host);
    const { settings, log } = host;
    this.notifier = new Notifier({
      settings,
      live: () => ['running', 'paused'].includes(host.state().status) && !host.config().observeMode,
      account: () => accountNow(host),
      score: (minutes) => results.recent(minutes),
      send: (s, text, halt) => {
        const choices = halt ? [...(halt.next ? [nextChoice(halt.next)] : []), ...this.limit(halt.why)] : [];
        return api.send(s.token, s.chatId, text, !s.remote ? undefined : choices.length ? choiceKeyboard([choices]) : remoteKeyboard());
      },
      retryable: (e) => e instanceof TelegramError && e.retry,
      log,
    });
    const actions = new Actions(host, this.notifier, results);
    this.remote = new TelegramRemote({ settings, telegram: api, act: (a) => actions.run(a), log });
  }

  /** 打开数据目录以后 */
  start(): void {
    this.notifier.start();
    this.remote.sync();
  }

  /** 设置变了 */
  sync(): void {
    this.remote.sync();
  }

  stop(): void {
    this.notifier.stop();
    this.remote.stop();
  }

  halted(...e: Parameters<Notifier['halted']>): void {
    this.notifier.halted(...e);
  }

  /** 马上发一条测试消息，发不出去抛错 */
  async test(): Promise<void> {
    const s = this.host.settings();
    if (s) await this.notifier.test(s);
  }

  chats(token: string): Promise<TelegramChat[]> {
    return this.remote.chats(token);
  }

  /** 因为哪个上限停的，就给改它的按钮 */
  private limit(why: string): Choice[] {
    const { config, packs } = this.host.composition();
    const list = editable(config, reportOf(packs)?.report.settings ?? []).filter((g) => g.score).flatMap((g) => g.list);
    const v = list.find((x) => why.includes(x.name.trim()));
    return v ? [{ label: t(`改「${v.name}」`, `Change "${v.name}"`), data: `edit:${v.id}` }] : [];
  }
}
