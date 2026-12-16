/**
 * 外部 Chrome 里各窗口的动静写进日志：弹出的新窗口、它跳到哪里、网页卡住。
 * 网页卡住又注册了“离开前确认”时，Chrome 会一直等它答复：挂着调试连接就没有超时，点窗口的 ✕ 永远关不掉，
 * 只能由浏览器进程关（「关闭浏览器」走的就是这条路），所以要提示。
 */
import type { BrowserContext, Page } from 'playwright-core';
import { t } from '../../shared/i18n';
import type { LogLevel } from '../../shared/ipc';

/** 只留主机与路径：参数里常有登录凭据 */
function place(url: string): string {
  try {
    const u = new URL(url);
    return u.host ? `${u.host}${u.pathname}` : url;
  } catch {
    return url;
  }
}

/** 直到浏览器关闭为止 */
export function watchPages(context: BrowserContext, log: (level: LogLevel, message: string) => void, hangMs = 15_000): void {
  /** 还没答复的探问：开始时间；提示过的为 null */
  const asked = new Map<Page, number | null>();

  const onPage = (page: Page) => {
    void page
      .opener()
      .then((opener) => {
        if (!opener) return;
        log('info', t(`页面弹出新窗口：${place(page.url())}`, `The page opened a new window: ${place(page.url())}`));
        page.on('framenavigated', (f) => {
          if (f === page.mainFrame()) log('info', t(`新窗口转到：${place(f.url())}`, `The new window went to: ${place(f.url())}`));
        });
        page.on('close', () => log('info', t('新窗口已关闭', 'The new window closed')));
      })
      .catch(() => undefined);
  };

  const check = () => {
    for (const page of context.pages()) {
      const since = asked.get(page);
      if (since === undefined) {
        asked.set(page, Date.now());
        const done = () => void asked.delete(page);
        page.evaluate('1').then(done, done);
      } else if (since !== null && Date.now() - since > hangMs) {
        asked.set(page, null);
        const where = place(page.url());
        log('warn', t(`网页卡住了，没有响应：${where}。点窗口的 ✕ 可能关不掉，请用本工具的「关闭浏览器」`, `The web page is not responding: ${where}. Its window's close button may not work; use "Close browser" in this app`));
      }
    }
  };

  context.on('page', onPage);
  const timer = setInterval(check, Math.min(hangMs, 5000));
  context.once('close', () => clearInterval(timer));
}
