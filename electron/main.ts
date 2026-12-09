import { homedir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { app, BrowserWindow } from 'electron';
import { IPC } from '../shared/ipc';
import { AppController } from './app-controller';
import { resolveDataDir } from './config-store';
import { registerIpc } from './ipc';

// 内置浏览器由 Playwright 经本进程调试端口驱动；端口 0 = 随机，只监听本机
app.commandLine.appendSwitch('remote-debugging-port', '0');

if (!app.requestSingleInstanceLock()) app.quit();

async function createWindow(): Promise<void> {
  const win = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 1100,
    minHeight: 700,
    backgroundColor: '#0b0f17',
    title: 'Snoopy Auto',
    webPreferences: {
      preload: fileURLToPath(new URL('../preload/preload.cjs', import.meta.url)),
      sandbox: true,
      contextIsolation: true,
    },
  });
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));

  // SNOOPY_DATA_DIR 可指定数据目录（测试或多套配置）
  const dataDir =
    process.env.SNOOPY_DATA_DIR || resolveDataDir({ isPackaged: app.isPackaged, projectRoot: app.getAppPath(), homeDir: homedir() });
  const send = (channel: string, payload: unknown) => {
    if (!win.isDestroyed()) win.webContents.send(channel, payload);
  };
  const ctl = new AppController(win, dataDir, {
    log: (e) => send(IPC.evLog, e),
    runnerState: (s) => send(IPC.evRunnerState, s),
    browserState: (s) => send(IPC.evBrowserState, s),
    overlayEvent: (e) => send(IPC.evOverlay, e),
    componentStatus: (s) => send(IPC.evComponentStatus, s),
  });
  registerIpc(win, ctl);
  await ctl.loadConfig();
  win.on('closed', () => void ctl.closeBrowser());

  if (process.env.ELECTRON_RENDERER_URL) await win.loadURL(process.env.ELECTRON_RENDERER_URL);
  else await win.loadFile(fileURLToPath(new URL('../renderer/index.html', import.meta.url)));
}

app.on('second-instance', () => BrowserWindow.getAllWindows()[0]?.focus());
app.on('window-all-closed', () => app.quit());
void app.whenReady().then(createWindow);
