/**
 * IPC 注册：校验渲染进程传入的参数后转发给 AppController。
 */
import { ipcMain, type BrowserWindow, type IpcMainInvokeEvent } from 'electron';
import { z } from 'zod';
import { IPC } from '../shared/ipc';
import type { AppController } from './app-controller';

const FlowId = z.string().min(1);
const PickMode = z.enum(['idle', 'pickDom', 'pickCanvas', 'drawRegion']);
const Url = z.string().min(1);
const Area = z.object({
  x: z.number().finite(),
  y: z.number().finite(),
  width: z.number().finite().positive(),
  height: z.number().finite().positive(),
});

const SchemeId = z.string().regex(/^[a-z0-9]{6,32}$/, '方案 id 不合法');
const SchemeName = z.string().max(100);

export function registerIpc(win: BrowserWindow, ctl: AppController): void {
  /** 只接受主界面的调用 */
  const fromUi = (e: { sender: Electron.WebContents }) => e.sender === win.webContents;
  const handle = <A extends unknown[], R>(channel: string, fn: (...args: A) => R | Promise<R>) =>
    ipcMain.handle(channel, (e: IpcMainInvokeEvent, ...args: unknown[]) => {
      if (!fromUi(e)) throw new Error('拒绝来自非主界面的调用');
      return fn(...(args as A));
    });

  handle(IPC.loadConfig, () => ctl.loadConfig());
  handle(IPC.saveConfig, (config: unknown, schemeId: unknown) => ctl.saveConfig(config, SchemeId.optional().parse(schemeId)));
  handle(IPC.switchScheme, (id: unknown) => ctl.switchScheme(SchemeId.parse(id)));
  handle(IPC.createScheme, (name: unknown, copyFrom: unknown) => ctl.createScheme(SchemeName.parse(name), SchemeId.optional().parse(copyFrom)));
  handle(IPC.renameScheme, (id: unknown, name: unknown) => ctl.renameScheme(SchemeId.parse(id), SchemeName.parse(name)));
  handle(IPC.deleteScheme, (id: unknown) => ctl.deleteScheme(SchemeId.parse(id)));
  handle(IPC.importScheme, () => ctl.importScheme());
  handle(IPC.exportScheme, (id: unknown) => ctl.exportScheme(SchemeId.parse(id)));

  handle(IPC.openBrowser, () => ctl.openBrowser());
  handle(IPC.closeBrowser, () => ctl.closeBrowser());
  handle(IPC.navigate, (url: unknown) => ctl.navigate(Url.parse(url)));
  handle(IPC.getBrowserState, () => ctl.browserState());
  handle(IPC.runScript, (id: unknown) => ctl.runScript(z.string().min(1).parse(id)));
  handle(IPC.sampleRegionColor, (id: unknown) => ctl.sampleRegionColor(z.string().min(1).parse(id)));
  handle(IPC.getRuntimeData, () => ctl.runtimeData?.view() ?? []);
  handle(IPC.deleteRuntimeData, (key: unknown) => void ctl.runtimeData?.delete(z.string().parse(key)));
  handle(IPC.clearRuntimeData, () => ctl.runtimeData?.clear());
  handle(IPC.showFile, (path: unknown) => ctl.showFile(z.string().min(1).parse(path)));
  ipcMain.on(IPC.setViewHidden, (e, hidden: unknown) => {
    if (fromUi(e)) ctl.setViewHidden(z.boolean().parse(hidden));
  });
  ipcMain.on(IPC.setViewArea, (e, area: unknown) => {
    if (fromUi(e)) ctl.setViewArea(Area.parse(area));
  });

  // 运行在后台进行，结果通过状态/日志事件推送，这里只等待启动校验
  handle(IPC.runFlow, (flowId: unknown) => {
    void ctl.runner.start(FlowId.parse(flowId)).catch(() => undefined);
  });
  handle(IPC.step, (flowId: unknown) => ctl.runner.step(FlowId.parse(flowId)));
  handle(IPC.pause, () => ctl.runner.pause());
  handle(IPC.resume, () => ctl.runner.resume());
  handle(IPC.stop, () => ctl.runner.stop());
  handle(IPC.getRunnerState, () => ctl.runner.getState());
  handle(IPC.setPickMode, (mode: unknown) => ctl.setPickMode(PickMode.parse(mode)));
  handle(IPC.setEditingRegion, (id: unknown) => ctl.setEditingRegion(z.string().min(1).nullable().parse(id)));
}
