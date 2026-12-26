/** 看板窗口：独立的系统窗口，可以拖动、缩放，不挡内嵌页面 */
import { DASHBOARD_WINDOW } from '../../shared/ipc';
import { openChildWindow } from './child-window';

export function openDashboardWindow(title: string, onClosed: (win: Window) => void): Window | null {
  const win = openChildWindow(DASHBOARD_WINDOW);
  if (!win) return null;
  win.document.title = title;
  const close = () => win.close();
  window.addEventListener('pagehide', close); // 界面重新载入后没人再管它
  win.addEventListener('keydown', (e) => e.key === 'Escape' && close());
  win.addEventListener('pagehide', () => {
    window.removeEventListener('pagehide', close);
    onClosed(win);
  });
  return win;
}
