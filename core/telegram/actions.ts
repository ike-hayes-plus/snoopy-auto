/** 在手机上点的每一件事怎么做、回什么话：和界面上的按钮一样。怎么收、怎么问「确定」见 remote.ts。 */
import { randomBytes } from 'node:crypto';
import { accountLabel } from '../../shared/accounts';
import { reportOf } from '../../shared/dashboard';
import { t } from '../../shared/i18n';
import type { Next } from '../../shared/notify';
import type { Variable } from '../../shared/types';
import type { TelegramHost } from './host';
import type { Notifier } from './notifier';
import { nextChoice, type RemoteAction, type RemoteReply } from './remote';
import type { Results } from './results';
import { checkNumber, editable, jump, noticeChoices, optionChoices, optionsOf, settingChoices, settingLines, shownValue, toggled } from './settings';

/** 点了停止，最多等这么久再回话 */
const STOP_MS = 20_000;
/** 切换账号前等已下的注开奖，最多等多久 */
const OPEN_BET_WAIT_MS = 60_000;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export class Actions {
  constructor(
    private readonly host: TelegramHost,
    private readonly notifier: Notifier,
    private readonly results: Results,
  ) {}

  /** 做不了就抛错 */
  async run(a: RemoteAction): Promise<RemoteReply> {
    const { host } = this;
    const idle = host.state().status === 'idle';
    switch (a.do) {
      case 'status':
        return this.say(t('实盘成绩', 'Real results'), [this.now(), ...(this.results.lines([this.results.span(a.range)]) ?? [t('当前方案没有成绩可看', 'The current scheme has no results')])]);
      case 'start':
        return idle ? this.say(t('已启动', 'Started'), [await host.start(), this.mode()]) : this.say(this.now());
      case 'stop':
        return idle ? this.say(this.now()) : this.stop();
      case 'next':
        return this.next(a.next);
      case 'accounts':
      case 'account':
        if (!idle) return this.say(this.now(), [t('要先点「停止」，停了才能切换账号', 'Tap Stop first; accounts can only be switched while stopped')]);
        return a.do === 'account' ? this.account(a.id) : this.accounts();
      case 'settings':
        return this.settings();
      case 'observe':
        if (host.config().observeMode) return this.say(t('观察已经开着', 'Observe is already on'));
        await host.patch({ observeMode: true });
        return this.say(t('已打开观察', 'Observe is on'), [t('从下一次决策起不再真的下注，已经下的注照常开奖', 'No real bets from the next decision on; bets already placed still settle')]);
      case 'edit':
        return this.edit(this.setting(a.id).v);
      case 'fill': {
        const { v } = this.setting(a.id);
        return { ...this.say(this.current(v), [t('要改成多少？只填数字', 'Change it to what? Number only')]), number: { id: v.id, name: v.name }, back: `edit:${v.id}` };
      }
      case 'pick': {
        const { v, score } = this.setting(a.id);
        const value = this.options(v)[a.index];
        if (value === undefined) throw new Error(t('选项变了，重新点「设置」', 'The options have changed; tap Settings again'));
        return v.kind === 'number' ? this.changeNumber(v, Number(value), score) : this.change(v, value);
      }
      case 'set': {
        const { v, score } = this.setting(a.id);
        return this.changeNumber(v, a.value, score);
      }
      case 'notices':
        return this.notices(a.change);
    }
  }

  private say(title: string, lines: string[] = []): { text: string } {
    return { text: this.notifier.message(title, lines) };
  }

  private mode(): string {
    return this.host.config().observeMode ? t('观察模式，不真的下注', 'observe mode, no real bets') : t('实盘', 'real run');
  }

  private now(): string {
    const { status, error } = this.host.state();
    return {
      idle: t('没有在运行', 'Not running'),
      running: t(`运行中，${this.mode()}`, `Running, ${this.mode()}`),
      paused: t(`暂停中${error ? `：${error}` : ''}`, `Paused${error ? `: ${error}` : ''}`),
      stopping: t('正在停止', 'Stopping'),
    }[status];
  }

  private async stop(): Promise<RemoteReply> {
    await Promise.race([this.host.stop(), sleep(STOP_MS)]);
    if (this.host.state().status === 'idle') return this.say(t('已停止', 'Stopped'), this.notifier.score());
    return this.say(t('正在停止', 'Stopping'), [t('手头这一步还没做完，过一会儿点「查成绩」看停了没有', 'The current step is still finishing; tap "Results" in a moment to check')]);
  }

  /** 停了以后继续：现在用不着的直接说明，用得着的先问 */
  private next(next: Next): RemoteReply {
    const { host } = this;
    const { status } = host.state();
    const ask = (title: string, lines: string[], run: () => Promise<string[]>): RemoteReply => ({ ...this.say(title, lines), confirm: async () => this.say(t('好了', 'Done'), await run()).text });
    const start = status === 'idle' ? [t('流程没有在运行，还要点「启动」', 'The flow is not running; tap Start as well')] : [];
    switch (next) {
      case 'start':
        if (status !== 'idle') return this.say(this.now());
        return ask(t('启动流程？', 'Start the flow?'), [this.mode()], async () => [await host.start(), this.mode()]);
      case 'live':
        if (!host.config().observeMode) return this.say(t('现在就是实盘', 'Already running for real'));
        return ask(t('关掉观察，继续实盘？', 'Turn observe off and bet for real?'), this.notifier.score(), async () => {
          await host.patch({ observeMode: false });
          return [t('从下一局起真的下注', 'Real bets start with the next decision'), ...start];
        });
      case 'resume':
        if (status !== 'paused') return this.say(this.now());
        return ask(t('解除暂停？', 'Resume?'), [this.now(), this.mode()], async () => (host.resume(), [t('已解除，接着执行', 'Resumed')]));
      case 'board':
        return ask(t('计分板清零，重开一场？', 'Reset the scoreboard and start a new session?'), [t('记录不删，本场的亏损和净输从现在重新算', 'Nothing is deleted; session limits count from now')], async () => {
          await host.resetBoard();
          return [t('已清零，从现在重新算', 'Reset; counting from now'), ...start];
        });
    }
  }

  private accounts(): RemoteReply {
    const { accounts, variables } = this.host.config();
    if (accounts.length < 2) return this.say(t('没有别的账号可换', 'No other account to switch to'), [t('在应用的配置页添加', 'Add one on the config page of the app')]);
    const used = this.host.account()?.id;
    return { ...this.say(t('换成哪个账号？', 'Switch to which account?')), choices: accounts.map((a) => [{ label: `${a.id === used ? '✓ ' : ''}${accountLabel(a, variables)}`, data: `account:${a.id}` }]) };
  }

  /** 换账号要关掉现在的页面，所以先等已经下的注开完奖。换好不会自己启动 */
  private account(id: string): RemoteReply {
    const { host, results } = this;
    const { accounts, variables } = host.config();
    const account = accounts.find((a) => a.id === id);
    if (!account) throw new Error(t('账号不存在', 'Account not found'));
    if (id === host.account()?.id) return this.say(t('现在用的就是这个账号', 'This account is already in use'));
    const name = accountLabel(account, variables);
    const waiting = results.undecided() ? [t('还有一注没开奖，会等它开完再换', 'One bet is still open; the switch waits for its result')] : [];
    return {
      ...this.say(t(`切换到「${name}」？`, `Switch to "${name}"?`), [...waiting, t('它的成绩：', 'Its results:'), ...results.overall(name)]),
      back: 'accounts',
      confirm: async () => {
        for (const end = Date.now() + OPEN_BET_WAIT_MS; results.undecided(); await sleep(500)) {
          if (Date.now() > end) throw new Error(t('还没等到上一注开奖，没有切换。过一会儿再点一次', 'The last bet has no result yet, so nothing was switched. Try again in a moment'));
        }
        await host.switchAccount(id);
        return this.say(t('已切换账号', 'Account switched'), [t(`现在是${this.mode()}，还没有启动，点「启动」开始`, `${this.mode()}; not started yet, tap Start to begin`)]).text;
      },
    };
  }

  private editable() {
    const { config, packs } = this.host.composition();
    return editable(config, reportOf(packs)?.report.settings ?? []);
  }

  private setting(id: string): { v: Variable; score: boolean } {
    for (const { list, score } of this.editable()) {
      const v = list.find((x) => x.id === id);
      if (v) return { v, score };
    }
    throw new Error(t('这一项现在不能在手机上改，点「设置」看能改哪些', 'This cannot be changed from the phone now; tap Settings to see what can'));
  }

  private settings(): RemoteReply {
    const groups = this.editable();
    const observe = this.host.config().observeMode ? nextChoice('live') : { label: t('打开观察', 'Turn observe on'), data: 'observe' };
    const board = reportOf(this.host.composition().packs) ? [nextChoice('board')] : [];
    return { ...this.say(t('设置', 'Settings'), [this.now(), t('点下面要改的那一项', 'Tap the one to change'), ...settingLines(groups)]), choices: [...settingChoices(groups), [observe, ...board], [{ label: t('通知开关', 'Notifications'), data: 'notices' }]] };
  }

  private edit(v: Variable): RemoteReply {
    return { ...this.say(this.current(v), [t('改成哪个？', 'Change it to which?')]), choices: optionChoices(v, this.options(v)), back: 'settings' };
  }

  private current(v: Variable): string {
    return t(`「${v.name}」现在是 ${shownValue(v)}`, `"${v.name}" is ${shownValue(v)}`);
  }

  private options(v: Variable): string[] {
    const { config, packs } = this.host.composition();
    return optionsOf(config, v, reportOf(packs)?.report.presets);
  }

  /** 改动马上生效，再把现在的列出来 */
  private async notices(change: string): Promise<RemoteReply> {
    const before = this.host.settings();
    if (!before) throw new Error(t('还没有通知设置', 'No notification settings yet'));
    const s = toggled(before, change);
    if (s !== before) await this.host.saveSettings(s);
    return { ...this.say(t('通知开关', 'Notifications'), [t('点一下就开或关，✓ 是开着的', 'Tap to turn on or off; ✓ means on')]), choices: noticeChoices(s), back: 'settings' };
  }

  private changeNumber(v: Variable, value: number, score: boolean): RemoteReply {
    checkNumber(v, value);
    return this.change(v, String(value), [...jump(v, value), ...(score ? this.results.overall() : [])]);
  }

  /** 先说从什么改到什么；notes 为另外要给看的 */
  private change(v: Variable, value: string, notes: string[] = []): RemoteReply {
    const { host } = this;
    const [from, to] = [shownValue(v), shownValue(v, value)];
    if (value === v.value) return this.say(t(`「${v.name}」已经是 ${to}`, `"${v.name}" is already ${to}`));
    return {
      ...this.say(t(`「${v.name}」从 ${from} 改成 ${to}？`, `Change "${v.name}" from ${from} to ${to}?`), notes),
      back: 'settings',
      confirm: async () => {
        const own = host.config().variables.find((x) => x.name.trim() === v.name.trim());
        await host.patch({ variable: { ...(own ?? { ...v, id: randomBytes(6).toString('hex'), perAccount: false }), value } });
        host.log('info', t(`在 Telegram 里把「${v.name}」从 ${from} 改成 ${to}`, `"${v.name}" changed from ${from} to ${to} in Telegram`));
        return this.say(t('改好了', 'Changed'), [t(`「${v.name}」现在是 ${to}，从下一次决策起生效`, `"${v.name}" is now ${to}, effective from the next decision`)]).text;
      },
    };
  }
}
