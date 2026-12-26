import type { BrowserSettings } from '../../shared/types';
import { useStore } from '../store';
import { api } from './api';

/** 改浏览器设置、打开网址：先存盘再生效 */
export function useBrowserSettings() {
  const { config, update, flush, browser, runner, run } = useStore();
  const settings = config.browser;
  const idle = runner.status === 'idle';

  /** 需要重开的情况（换浏览器、开关反检测、外部 Chrome 改视口）自动重开 */
  const setBrowser = async (patch: Partial<BrowserSettings>) => {
    update((d) => void Object.assign(d.browser, patch));
    await flush();
    const reopen = browser.open && idle && ('kind' in patch || 'antiDetect' in patch || settings.kind === 'chrome');
    if (reopen) await run(() => api().openBrowser());
  };

  /** 切换代理或直连：空闲且浏览器开着时按新设置重开（会先检查出口），运行中则下次打开时生效 */
  const switchNetwork = async (id: string) => {
    update((d) => void (d.browser.network.activeProxyId = id));
    await flush();
    if (browser.open && idle) await run(() => api().openBrowser());
  };

  const openOrNavigate = async () => {
    await flush();
    if (browser.open) await run(() => api().navigate(settings.url));
    else await run(() => api().openBrowser());
  };

  return { settings, idle, setBrowser, switchNetwork, openOrNavigate };
}
