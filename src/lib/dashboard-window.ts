/**
 * 看板窗口：独立的系统窗口，可以拖动、缩放，不挡内嵌页面。里面是空白页，内容由界面用 portal 画进去，
 * 所以和主界面共用同一份状态，不需要另外的预加载脚本和 IPC。
 */
import { DASHBOARD_WINDOW } from '../../shared/ipc';

export function openDashboardWindow(title: string, onClosed: (win: Window) => void): Window | null {
  const win = window.open('about:blank', DASHBOARD_WINDOW);
  if (!win) return null;
  const doc = win.document;
  doc.title = title;
  doc.documentElement.className = document.documentElement.className;
  doc.documentElement.lang = document.documentElement.lang;
  for (const el of document.head.querySelectorAll<HTMLElement>('style, link[rel="stylesheet"]')) {
    const copy = doc.importNode(el, true);
    if (el instanceof HTMLLinkElement) copy.setAttribute('href', el.href); // 空白页没有自己的地址，相对路径要换成完整的
    doc.head.append(copy);
  }
  const close = () => win.close();
  window.addEventListener('pagehide', close); // 界面重新载入后没人再管它
  win.addEventListener('keydown', (e) => e.key === 'Escape' && close());
  win.addEventListener('pagehide', () => {
    window.removeEventListener('pagehide', close);
    onClosed(win);
  });
  return win;
}
