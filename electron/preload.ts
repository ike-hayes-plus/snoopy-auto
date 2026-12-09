import { contextBridge, ipcRenderer } from 'electron';
import { IPC, type SnoopyApi } from '../shared/ipc';

const subscribe = <T>(channel: string, cb: (payload: T) => void) => {
  const listener = (_: unknown, payload: T) => cb(payload);
  ipcRenderer.on(channel, listener);
  return () => void ipcRenderer.removeListener(channel, listener);
};

const api: SnoopyApi = {
  loadConfig: () => ipcRenderer.invoke(IPC.loadConfig),
  saveConfig: (config) => ipcRenderer.invoke(IPC.saveConfig, config),
  openBrowser: () => ipcRenderer.invoke(IPC.openBrowser),
  closeBrowser: () => ipcRenderer.invoke(IPC.closeBrowser),
  navigate: (url) => ipcRenderer.invoke(IPC.navigate, url),
  setViewArea: (area) => ipcRenderer.send(IPC.setViewArea, area),
  getBrowserState: () => ipcRenderer.invoke(IPC.getBrowserState),
  runFlow: (flowId) => ipcRenderer.invoke(IPC.runFlow, flowId),
  step: (flowId) => ipcRenderer.invoke(IPC.step, flowId),
  pause: () => ipcRenderer.invoke(IPC.pause),
  resume: () => ipcRenderer.invoke(IPC.resume),
  stop: () => ipcRenderer.invoke(IPC.stop),
  getRunnerState: () => ipcRenderer.invoke(IPC.getRunnerState),
  onLog: (cb) => subscribe(IPC.evLog, cb),
  onRunnerState: (cb) => subscribe(IPC.evRunnerState, cb),
  onBrowserState: (cb) => subscribe(IPC.evBrowserState, cb),
};

contextBridge.exposeInMainWorld('snoopy', api);
