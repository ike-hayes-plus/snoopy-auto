/**
 * 执行日志：单独存放，不进界面的总状态。日志来得很密，放进总状态的话每来一批整个界面都要跟着重画，长时间运行会越来越卡；
 * 这样只有正在显示日志的那一块更新。只留最近 MAX_LOGS 条，完整的在日志文件里。
 */
import { useSyncExternalStore } from 'react';
import type { LogEntry } from '../../shared/ipc';

/** id 作为列表 key，保留旧条目时不必重渲染 */
export type UiLog = LogEntry & { id: number };

export const MAX_LOGS = 1000;

let seq = 0;
let logs: UiLog[] = [];
const listeners = new Set<() => void>();

function set(next: UiLog[]): void {
  logs = next;
  for (const l of listeners) l();
}

export function addLogs(entries: LogEntry[]): void {
  if (!entries.length) return;
  // 一批就超过上限时，只处理留得下的
  set([...logs, ...entries.slice(-MAX_LOGS).map((e) => ({ ...e, id: ++seq }))].slice(-MAX_LOGS));
}

export const clearLogs = (): void => set([]);

export const currentLogs = (): UiLog[] => logs;

export const useLogs = (): UiLog[] =>
  useSyncExternalStore((l) => {
    listeners.add(l);
    return () => listeners.delete(l);
  }, currentLogs);
