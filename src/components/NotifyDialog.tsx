/** 手机通知的设置：接上 Telegram 机器人，选哪些要发。改了马上存；总开关关掉时各项选择都留着 */
import { Send, X } from 'lucide-react';
import { useEffect, useState, type ReactNode } from 'react';
import { t } from '../../shared/i18n';
import { HALTS, haltLabel, type NotifySettings } from '../../shared/notify';
import { api } from '../lib/api';
import { Modal } from './Layer';
import { Button, Check, cx, Field, IconButton, Input, NumberInput, Toggle } from './ui';

function Group({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="space-y-2 border-t border-line pt-3">
      <h3 className="text-[13px] font-medium text-slate-200">{title}</h3>
      {children}
    </section>
  );
}

export function NotifyDialog({ onClose }: { onClose(): void }) {
  const [s, setS] = useState<NotifySettings | null>(null);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);

  const attempt = async (fn: () => Promise<string | void>) => {
    setBusy(true);
    try {
      const text = await fn();
      if (text) setNote({ ok: true, text });
    } catch (e) {
      setNote({ ok: false, text: (e as Error).message.replace(/^Error invoking remote method '[^']*': (\w*Error: )?/, '') });
    }
    setBusy(false);
  };
  useEffect(() => void attempt(async () => setS(await api().getNotify())), []);

  const change = (patch: Partial<NotifySettings>) => {
    if (!s) return;
    const next = { ...s, ...patch };
    setS(next);
    setNote(null);
    void api().setNotify(next).catch((e: Error) => setNote({ ok: false, text: e.message }));
  };
  const detect = () =>
    attempt(async () => {
      const [chat] = await api().telegramChats(s!.token.trim());
      if (!chat) throw new Error(t('没找到：先在 Telegram 里给机器人发一句话，再点一次', 'Nothing found: send the bot a message in Telegram first, then try again'));
      change({ chatId: chat.id });
      return t(`发给「${chat.name}」`, `Will send to "${chat.name}"`);
    });
  const test = () => attempt(async () => (await api().testNotify(), t('已发出，去 Telegram 看看', 'Sent; check Telegram')));

  return (
    <Modal label={t('手机通知', 'Phone notifications')} onClose={onClose} draggable className="max-h-full max-w-[460px]">
      <div data-drag className="flex cursor-move select-none items-center gap-2 border-b border-line px-4 py-3">
        <h2 className="min-w-0 flex-1 text-[15px] font-semibold text-slate-100">{t('手机通知（Telegram）', 'Phone notifications (Telegram)')}</h2>
        {s && <Toggle color="blue" label={t('手机通知总开关', 'All notifications')} checked={s.on} onChange={(on) => change({ on })} />}
        <IconButton title={t('关闭', 'Close')} onClick={onClose}>
          <X size={16} />
        </IconButton>
      </div>
      {s && (
        <div className="min-h-0 space-y-3 overflow-y-auto p-4">
          <ol className="list-decimal space-y-0.5 pl-4 text-[12px] text-slate-400">
            <li>{t('在 Telegram 里找 @BotFather，发 /newbot，照着做完会给你一串 token', 'In Telegram, message @BotFather, send /newbot and follow along to get a token')}</li>
            <li>{t('把 token 填在下面，再打开你的机器人，给它发一句话', 'Paste the token below, then open your bot and send it a message')}</li>
            <li>{t('点「自动获取」，再点「发测试消息」', 'Click "Detect", then "Send a test"')}</li>
          </ol>
          <Field label={t('机器人 token', 'Bot token')}>
            <Input type="password" autoComplete="off" value={s.token} onChange={(e) => change({ token: e.target.value })} />
          </Field>
          <div className="flex items-end gap-2">
            <div className="flex-1">
              <Field label={t('发给谁（Chat ID）', 'Send to (chat ID)')}>
                <Input value={s.chatId} onChange={(e) => change({ chatId: e.target.value })} />
              </Field>
            </div>
            <Button disabled={busy || !s.token.trim()} onClick={() => void detect()}>{t('自动获取', 'Detect')}</Button>
          </div>
          <div className="flex items-center gap-2">
            <Button disabled={busy || !s.token.trim() || !s.chatId.trim()} onClick={() => void test()}>
              <Send size={13} />
              {t('发测试消息', 'Send a test')}
            </Button>
            {note && <span role="status" className={cx('min-w-0 text-[12px]', note.ok ? 'text-emerald-400' : 'text-red-400')}>{note.text}</span>}
          </div>
          <div className={cx('space-y-3', !s.on && 'opacity-50')}>
            <Group title={t('停止投注时通知', 'When betting stops')}>
              <div className="flex flex-wrap gap-x-4 gap-y-2">
                {HALTS.map((k) => (
                  <Check key={k} label={haltLabel(k)} checked={s.halts[k]} onChange={(v) => change({ halts: { ...s.halts, [k]: v } })} />
                ))}
              </div>
            </Group>
            <Group title={t('定时发成绩', 'Scheduled results')}>
              <div className="flex items-center gap-2 text-[12px] text-slate-300">
                <Check label={t('每', 'Every')} checked={s.report} onChange={(report) => change({ report })} />
                <div className="w-20">
                  <NumberInput aria-label={t('隔多少分钟', 'Interval in minutes')} min={1} max={1440} value={s.everyMinutes} onValue={(v) => change({ everyMinutes: Math.min(1440, Math.max(1, Math.round(v))) })} />
                </div>
                {t('分钟发一次胜率、流水、余额', 'minutes: win rate, turnover, balance')}
              </div>
            </Group>
            <Group title={t('在 Telegram 里操作', 'Control from Telegram')}>
              <Check label={t('能启动、停止、查成绩、改上限，停了能继续', 'Start, stop, see results, change limits, and continue after a stop')} checked={s.remote} onChange={(remote) => change({ remote })} />
              <p className="text-[12px] text-slate-500">{t('只认上面这个 Chat ID 本人。应用要开着、连得上网；「启动」按当时的观察开关跑，没开观察就是实盘。改上限和继续都会先问一次。', 'Only this chat ID is obeyed. The app must be open and online. Start follows the observe switch: if observe is off, it runs for real.')}</p>
            </Group>
          </div>
          <p className="text-[12px] text-slate-500">{t('通知只在实盘时发，每条都带账号。观察模式、自己点停止都不发。', 'Notifications are sent only for real runs, always with the account. Nothing is sent in observe mode or when you click Stop.')}</p>
        </div>
      )}
    </Modal>
  );
}
