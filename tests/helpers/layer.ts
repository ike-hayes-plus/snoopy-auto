import type { ElectronApplication, Page } from 'playwright-core';

/** 菜单和弹窗所在的浮层（electron/layer.ts）。界面重新载入后是新的一页，用之前再取 */
export async function layerPage(app: ElectronApplication): Promise<Page> {
  for (const deadline = Date.now() + 10_000; Date.now() < deadline; await new Promise((r) => setTimeout(r, 50))) {
    for (const w of app.windows()) if (w.url() === 'about:blank' && (await w.evaluate(() => window.name).catch(() => '')).startsWith('layer')) return w;
  }
  throw new Error('没有找到浮层');
}
