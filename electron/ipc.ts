/**
 * IPC 注册：校验渲染进程传入的参数后转发给 AppController。
 */
import { ipcMain, type BrowserWindow, type IpcMainEvent, type IpcMainInvokeEvent } from 'electron';
import { z } from 'zod';
import { IPC } from '../shared/ipc';
import { lang, t } from '../shared/i18n';
import type { Layer } from './layer';
import type { AppController } from './app-controller';
import type { Updater } from './updater';
import { GoInputSchema } from '../shared/compare';
import { DashboardQuerySchema, DashboardSchema } from '../shared/dashboard';
import { ResearchQuerySchema } from '../shared/research';
import { StatsQuerySchema } from '../shared/dataset-stats';
import { NotifySettingsSchema } from '../shared/notify';
import { PACK_ID } from '../shared/types';
import { MAX_LIST } from '../core/datasets';

const FlowId = z.string().min(1);
const PickMode = z.enum(['idle', 'pickDom', 'pickCanvas', 'drawRegion', 'record']);
const Url = z.string().min(1);
const Area = z.object({
  x: z.number().finite(),
  y: z.number().finite(),
  width: z.number().finite().positive(),
  height: z.number().finite().positive(),
  folded: z.boolean().optional(),
});

const SchemeId = z.string().regex(/^[a-z0-9]{6,32}$/, { error: () => t('方案 id 不合法', 'Invalid scheme ID') });
const SchemeName = z.string().max(100);

/** 只接受主界面（主窗口顶层、且是应用自己的页面）的调用 */
export function isFromUi(win: BrowserWindow, isAppUrl: (url: string) => boolean, e: IpcMainEvent | IpcMainInvokeEvent): boolean {
  const frame = e.senderFrame;
  return e.sender === win.webContents && !!frame && frame === win.webContents.mainFrame && isAppUrl(frame.url);
}

export function registerIpc(win: BrowserWindow, layer: Layer, ctl: AppController, updater: Updater, isAppUrl: (url: string) => boolean): void {
  const fromUi = (e: IpcMainEvent | IpcMainInvokeEvent) => isFromUi(win, isAppUrl, e);
  const handle = <A extends unknown[], R>(channel: string, fn: (...args: A) => R | Promise<R>) =>
    ipcMain.handle(channel, (e: IpcMainInvokeEvent, ...args: unknown[]) => {
      if (!fromUi(e)) throw new Error(t('拒绝来自非主界面的调用', 'Rejected a call not from the main window'));
      return fn(...(args as A));
    });

  handle(IPC.loadConfig, () => ctl.loadConfig());
  handle(IPC.pickFiles, () => ctl.pickFiles());
  handle(IPC.openLogDir, () => ctl.openLogDir());
  handle(IPC.openPackFolder, (id: unknown) => ctl.openPackFolder(id === undefined ? undefined : PackId.parse(id)));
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
  handle(IPC.goBack, () => ctl.goBack());
  handle(IPC.getBrowserState, () => ctl.browserState());
  handle(IPC.runScript, (id: unknown, timeoutMs: unknown) => ctl.runScript(z.string().min(1).parse(id), z.number().int().min(1000).max(3_600_000).optional().parse(timeoutMs)));
  handle(IPC.stopScript, () => ctl.stopScript());
  handle(IPC.sampleRegionColor, (id: unknown) => ctl.sampleRegionColor(z.string().min(1).parse(id)));
  handle(IPC.captureRegionTemplate, (id: unknown) => ctl.captureRegionTemplate(z.string().min(1).parse(id)));
  handle(IPC.getRuntimeData, () => ctl.runtimeData?.view() ?? []);
  handle(IPC.deleteRuntimeData, (key: unknown) => void ctl.runtimeData?.delete(z.string().parse(key)));
  handle(IPC.clearRuntimeData, () => ctl.runtimeData?.clear());
  handle(IPC.switchAccount, (id: unknown) => ctl.switchAccount(z.string().parse(id)));
  handle(IPC.clearBrowserData, () => ctl.clearBrowserData());
  handle(IPC.selfCheck, () => ctl.selfCheck());
  handle(IPC.listDatasets, () => ctl.datasets.list());
  handle(IPC.datasetRows, (name: unknown, limit: unknown) => ctl.datasets.rows(z.string().parse(name), z.number().int().min(1).max(MAX_LIST).parse(limit)));
  handle(IPC.datasetStats, (name: unknown, query: unknown) =>
    ctl.datasetStats(z.string().parse(name), StatsQuerySchema.parse(query)),
  );
  handle(IPC.dashboardStats, (spec: unknown, query: unknown) => ctl.dashboardStats(DashboardSchema.parse(spec), DashboardQuerySchema.parse(query)));
  handle(IPC.compare, (packId: unknown) => ctl.compare(String(packId)));
  handle(IPC.compareHere, (packId: unknown) => ctl.compareHere(String(packId)));
  handle(IPC.compareGo, (packId: unknown, input: unknown) => ctl.compareGo(String(packId), GoInputSchema.parse(input)));
  handle(IPC.setResearch, (on: unknown) => ctl.setResearch(z.boolean().parse(on)));
  handle(IPC.getResearchState, () => ctl.analysis.view());
  handle(IPC.researchView, (query: unknown) => ctl.researchView(ResearchQuerySchema.parse(query)));
  handle(IPC.splitResearch, (on: unknown) => ctl.splitResearch(on === true));
  handle(IPC.exportResearch, () => ctl.exportResearch());
  handle(IPC.exportDataset, (name: unknown) => ctl.exportDataset(z.string().parse(name)));
  handle(IPC.clearDataset, (name: unknown) => ctl.datasets.clear(z.string().parse(name)));
  const PackId = z.string().regex(PACK_ID);
  handle(IPC.savePack, (pack: unknown) => ctl.savePack(pack));
  handle(IPC.createPack, (id: unknown, name: unknown) => ctl.createPack(PackId.parse(id), z.string().max(40).parse(name)));
  handle(IPC.deletePack, (id: unknown) => ctl.deletePack(PackId.parse(id)));
  handle(IPC.installPackFromGit, (spec: unknown) => ctl.installPackFromGit(z.string().min(1).max(2000).parse(spec)));
  handle(IPC.updatePack, (id: unknown) => ctl.updatePack(PackId.parse(id)));
  handle(IPC.checkPackUpdates, () => ctl.checkPackUpdates(true));
  handle(IPC.importPacksFromZip, () => ctl.importPacksFromZip());
  handle(IPC.exportPack, (id: unknown) => ctl.exportPack(PackId.parse(id)));
  handle(IPC.copyPack, (from: unknown, id: unknown, name: unknown) => ctl.copyPack(PackId.parse(from), PackId.parse(id), z.string().max(40).optional().parse(name)));
  handle(IPC.showFile, (path: unknown) => ctl.showFile(z.string().min(1).parse(path)));
  handle(IPC.getLanguage, () => lang());
  handle(IPC.getNotify, () => ctl.getNotify());
  handle(IPC.setNotify, (s: unknown) => ctl.setNotify(NotifySettingsSchema.parse(s)));
  handle(IPC.testNotify, () => ctl.testNotify());
  handle(IPC.telegramChats, (token: unknown) => ctl.telegramChats(z.string().max(200).parse(token)));
  handle(IPC.setBoardSince, (account: unknown, since: unknown) => ctl.setBoardSince(z.string().max(2000).parse(account), z.number().parse(since)));
  handle(IPC.setLanguage, (l: unknown) => ctl.setLanguage(z.enum(['zh', 'en']).parse(l)));
  handle(IPC.getUpdateState, () => updater.view);
  handle(IPC.checkForUpdates, () => updater.check(true));
  handle(IPC.installUpdate, () => updater.install());
  handle(IPC.openDownloadPage, () => updater.openDownloadPage());
  ipcMain.on(IPC.setLayerVisible, (e, visible: unknown) => {
    if (fromUi(e)) layer.setVisible(z.boolean().parse(visible));
  });
  ipcMain.on(IPC.setViewArea, (e, area: unknown) => {
    if (fromUi(e)) ctl.setViewArea(Area.parse(area));
  });
  ipcMain.on(IPC.setMinSize, (e, size: unknown) => {
    if (!fromUi(e)) return;
    const min = z.object({ width: z.number().int().min(300).max(2000), height: z.number().int().min(300).max(2000) }).parse(size);
    ctl.setMinSize(min);
  });
  ipcMain.on(IPC.setViewZoom, (e, zoom: unknown) => {
    if (fromUi(e)) ctl.setViewZoom(z.union([z.literal('fit'), z.number().min(0.1).max(4)]).parse(zoom));
  });

  // 运行在后台进行，结果通过状态/日志事件推送，这里只等待启动校验
  handle(IPC.runFlow, (flowId: unknown) => ctl.runFlow(FlowId.parse(flowId)));
  handle(IPC.step, (flowId: unknown) => ctl.stepFlow(FlowId.parse(flowId)));
  handle(IPC.pause, () => ctl.runner.pause());
  handle(IPC.resume, () => ctl.runner.resume());
  handle(IPC.stop, () => ctl.runner.stop());
  handle(IPC.getRunnerState, () => ctl.runner.getState());
  handle(IPC.setPickMode, (mode: unknown) => ctl.setPickMode(PickMode.parse(mode)));
  handle(IPC.setEditingRegion, (id: unknown) => ctl.setEditingRegion(z.string().min(1).nullable().parse(id)));
}
