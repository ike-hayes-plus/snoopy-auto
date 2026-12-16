/**
 * 界面浮层（弹窗、下拉面板）打开期间隐藏内嵌页面：原生视图总画在界面之上，会挡住它们。每个浮层自己调用，全部关掉后页面才重新显示。
 * 隐藏前先截下画面，由 Viewport 垫在原位置，看起来页面一直都在。
 */
import { useEffect, useSyncExternalStore } from 'react';
import type { ViewSnapshot } from '../../shared/ipc';
import { api } from './api';

let layers = 0;
/** 每次从没有浮层到有浮层加一：截图回来时浮层可能已经关了又开 */
let session = 0;
let snapshot: ViewSnapshot | null = null;
const listeners = new Set<() => void>();

function setSnapshot(v: ViewSnapshot | null): void {
  snapshot = v;
  for (const l of listeners) l();
}

async function hide(): Promise<void> {
  const mine = ++session;
  const shot = await api().captureView().catch(() => null);
  if (layers === 0 || mine !== session) return;
  setSnapshot(shot);
  api().setViewHidden(true);
}

function show(): void {
  api().setViewHidden(false);
  setSnapshot(null);
}

export function useHidePage(open = true): void {
  useEffect(() => {
    if (!open) return;
    if (++layers === 1) void hide();
    return () => {
      if (--layers === 0) show();
    };
  }, [open]);
}

/** 内嵌页面隐藏期间垫在原位置的画面 */
export const usePageSnapshot = (): ViewSnapshot | null =>
  useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => snapshot,
  );
