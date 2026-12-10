import { contextBridge, ipcRenderer } from 'electron';
import { IPC, type SnoopyApi } from '../shared/ipc';

const subscribe = <T>(channel: string, cb: (payload: T) => void) => {
  const listener = (_: unknown, payload: T) => cb(payload);
  ipcRenderer.on(channel, listener);
  return () => void ipcRenderer.removeListener(channel, listener);
};

const api: SnoopyApi = {
  loadConfig: () => ipcRenderer.invoke(IPC.loadConfig),
  saveConfig: (config, schemeId) => ipcRenderer.invoke(IPC.saveConfig, config, schemeId),
  switchScheme: (id) => ipcRenderer.invoke(IPC.switchScheme, id),
  createScheme: (name, copyFrom) => ipcRenderer.invoke(IPC.createScheme, name, copyFrom),
  renameScheme: (id, name) => ipcRenderer.invoke(IPC.renameScheme, id, name),
  deleteScheme: (id) => ipcRenderer.invoke(IPC.deleteScheme, id),
  importScheme: () => ipcRenderer.invoke(IPC.importScheme),
  exportScheme: (id) => ipcRenderer.invoke(IPC.exportScheme, id),
  openBrowser: () => ipcRenderer.invoke(IPC.openBrowser),
  closeBrowser: () => ipcRenderer.invoke(IPC.closeBrowser),
  navigate: (url) => ipcRenderer.invoke(IPC.navigate, url),
  setViewArea: (area) => ipcRenderer.send(IPC.setViewArea, area),
  setViewZoom: (zoom) => ipcRenderer.send(IPC.setViewZoom, zoom),
  getBrowserState: () => ipcRenderer.invoke(IPC.getBrowserState),
  runFlow: (flowId) => ipcRenderer.invoke(IPC.runFlow, flowId),
  step: (flowId) => ipcRenderer.invoke(IPC.step, flowId),
  pause: () => ipcRenderer.invoke(IPC.pause),
  resume: () => ipcRenderer.invoke(IPC.resume),
  stop: () => ipcRenderer.invoke(IPC.stop),
  getRunnerState: () => ipcRenderer.invoke(IPC.getRunnerState),
  setPickMode: (mode) => ipcRenderer.invoke(IPC.setPickMode, mode),
  setEditingRegion: (id) => ipcRenderer.invoke(IPC.setEditingRegion, id),
  runScript: (id, timeoutMs) => ipcRenderer.invoke(IPC.runScript, id, timeoutMs),
  stopScript: () => ipcRenderer.invoke(IPC.stopScript),
  sampleRegionColor: (id) => ipcRenderer.invoke(IPC.sampleRegionColor, id),
  showFile: (path) => ipcRenderer.invoke(IPC.showFile, path),
  setViewHidden: (hidden) => ipcRenderer.send(IPC.setViewHidden, hidden),
  onLogs: (cb) => subscribe(IPC.evLogs, cb),
  openLogDir: () => ipcRenderer.invoke(IPC.openLogDir),
  onBeforeClose: (cb) => subscribe(IPC.evBeforeClose, cb),
  getRuntimeData: () => ipcRenderer.invoke(IPC.getRuntimeData),
  deleteRuntimeData: (key) => ipcRenderer.invoke(IPC.deleteRuntimeData, key),
  clearRuntimeData: () => ipcRenderer.invoke(IPC.clearRuntimeData),
  onRuntimeData: (cb) => subscribe(IPC.evRuntimeData, cb),
  switchAccount: (id) => ipcRenderer.invoke(IPC.switchAccount, id),
  clearBrowserData: () => ipcRenderer.invoke(IPC.clearBrowserData),
  listDatasets: () => ipcRenderer.invoke(IPC.listDatasets),
  datasetRows: (name, limit) => ipcRenderer.invoke(IPC.datasetRows, name, limit),
  datasetStats: (name, query) => ipcRenderer.invoke(IPC.datasetStats, name, query),
  exportDataset: (name) => ipcRenderer.invoke(IPC.exportDataset, name),
  clearDataset: (name) => ipcRenderer.invoke(IPC.clearDataset, name),
  onDatasets: (cb) => subscribe(IPC.evDatasets, cb),
  savePack: (pack) => ipcRenderer.invoke(IPC.savePack, pack),
  createPack: (id, name) => ipcRenderer.invoke(IPC.createPack, id, name),
  deletePack: (id) => ipcRenderer.invoke(IPC.deletePack, id),
  copyPack: (fromId, id, name) => ipcRenderer.invoke(IPC.copyPack, fromId, id, name),
  onPacks: (cb) => subscribe(IPC.evPacks, cb),
  closeReady: () => ipcRenderer.send(IPC.closeReady),
  onRunnerState: (cb) => subscribe(IPC.evRunnerState, cb),
  onBrowserState: (cb) => subscribe(IPC.evBrowserState, cb),
  onOverlayEvent: (cb) => subscribe(IPC.evOverlay, cb),
  onComponentStatus: (cb) => subscribe(IPC.evComponentStatus, cb),
};

contextBridge.exposeInMainWorld('snoopy', api);
