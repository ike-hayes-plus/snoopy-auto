import type { AppApi } from '../../shared/ipc';

declare global {
  interface Window {
    api: AppApi;
  }
}

export const api = (): AppApi => window.api;

/** 去掉 IPC 包装前缀，只留可读原因 */
export function errorText(e: unknown): string {
  const msg = e instanceof Error ? e.message : String(e);
  return msg.replace(/^Error invoking remote method '[^']+': (\w*Error: )?/, '');
}
