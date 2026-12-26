/** 正在用的账号，与切换（顶栏的账号选择、配置页的账号开关用）：每次只用一个 */
import { resolveAccount } from '../../shared/variables';
import { useStore } from '../store';
import { api } from './api';

export function useCurrentAccount() {
  const { config, browser, runner, update, flush, run } = useStore();
  const id = browser.open ? (browser.accountId ?? '') : (resolveAccount(config.accounts, config.activeAccountId)?.id ?? '');
  const choose = async (next: string) => {
    update((d) => void (d.activeAccountId = next));
    await flush();
    await run(() => api().switchAccount(next));
  };
  return { id, choose, idle: runner.status === 'idle' };
}
