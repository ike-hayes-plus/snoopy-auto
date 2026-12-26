/** 界面打开的空白页（看板窗口、浮层）：内容由界面用 portal 画进去，和主界面共用同一份状态，不需要另外的预加载脚本和 IPC */
export function openChildWindow(name: string): Window | null {
  const win = window.open('about:blank', name);
  if (!win) return null;
  const doc = win.document;
  doc.documentElement.className = document.documentElement.className;
  doc.documentElement.lang = document.documentElement.lang;
  for (const el of document.head.querySelectorAll<HTMLElement>('style, link[rel="stylesheet"]')) {
    const copy = doc.importNode(el, true);
    if (el instanceof HTMLLinkElement) copy.setAttribute('href', el.href); // 空白页没有自己的地址，相对路径要换成完整的
    doc.head.append(copy);
  }
  return win;
}
