import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { app, BrowserWindow, ipcMain } from 'electron';
import { DASHBOARD_WINDOW, IPC, LAYER_WINDOW } from '../shared/ipc';
import { AppController } from './app-controller';
import { resolveDataDir } from '../core/config-store';
import { DISPLAY_NAME, envVar } from '../shared/brand';
import { langOf, parseLang, setLang, t } from '../shared/i18n';
import { savedLanguage } from '../core/workspace';
import { Layer } from './layer';
import { isFromUi, registerIpc } from './ipc';
import { LogSink } from '../core/log-sink';
import { Updater } from './updater';

/** 界面页面地址：开发时为 Vite 开发服务器，打包后为本地 index.html */
const RENDERER_URL = process.env.ELECTRON_RENDERER_URL || new URL('../renderer/index.html', import.meta.url).href;

/** 是否是应用自己的界面页面（主窗口只允许停留在这里） */
function isAppUrl(url: string): boolean {
  try {
    if (process.env.ELECTRON_RENDERER_URL) return new URL(url).origin === new URL(RENDERER_URL).origin;
    // 本地文件按规范化后的路径比较（Windows 盘符大小写、编码差异）
    const norm = (u: string) => {
      const p = resolve(fileURLToPath(new URL(u.split('#')[0]!)));
      return process.platform === 'win32' ? p.toLowerCase() : p;
    };
    return url.startsWith('file:') && norm(url) === norm(RENDERER_URL);
  } catch {
    return false;
  }
}

// 内置浏览器由 Playwright 经本进程调试端口驱动；端口 0 = 随机，只监听本机
app.commandLine.appendSwitch('remote-debugging-port', '0');
// 跨站 iframe 与页面同进程：另一个进程里的 iframe 会露出电脑真实的屏幕与像素比，和外层页面对不上（外部 Chrome 同样，见 launchChrome）
app.commandLine.appendSwitch('disable-site-isolation-trials');

/** 退出时停流程、关浏览器最多等多久 */
const SHUTDOWN_MS = 5000;

if (!app.requestSingleInstanceLock()) app.quit();

async function createWindow(): Promise<void> {
  const win = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 780, // 界面按中间是否收起再调（IPC.setMinSize）
    minHeight: 600,
    backgroundColor: '#0b0f17',
    title: DISPLAY_NAME,
    webPreferences: {
      preload: fileURLToPath(new URL('../preload/preload.cjs', import.meta.url)),
      sandbox: true,
      contextIsolation: true,
    },
  });
  // 只放行看板与浮层：空白页，内容由界面画进去（src/lib/child-window.ts）
  const layer = new Layer(win);
  win.webContents.setWindowOpenHandler(({ url, frameName }) => {
    if (url !== 'about:blank') return { action: 'deny' };
    if (frameName.startsWith(LAYER_WINDOW)) return { action: 'allow', createWindow: (options) => layer.open(options) };
    return frameName === DASHBOARD_WINDOW
      ? {
          action: 'allow',
          overrideBrowserWindowOptions: { parent: win, width: 1000, height: 820, minWidth: 560, minHeight: 360, backgroundColor: '#111826', autoHideMenuBar: true, fullscreenable: false },
        }
      : { action: 'deny' };
  });
  win.webContents.on('did-create-window', (child) => {
    child.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    child.webContents.on('will-navigate', (e) => e.preventDefault());
  });
  // 禁止主窗口跳走：Electron 默认会打开拖进窗口的文件或链接，整个界面会被替换，
  // 而且预加载脚本会对新页面生效（IPC 另有来源校验兜底）
  win.webContents.on('will-navigate', (e) => {
    if (!isAppUrl(e.url)) e.preventDefault();
  });

  const dataDir = resolveDataDir({ env: process.env, homeDir: homedir(), devRoot: app.isPackaged ? undefined : app.getAppPath() });
  // 语言：环境变量 > 设置 > 系统语言
  setLang(parseLang(process.env[envVar('LANG')]) ?? (await savedLanguage(dataDir)) ?? langOf(app.getLocale()));
  const send = (channel: string, payload: unknown) => {
    if (!win.isDestroyed()) win.webContents.send(channel, payload);
  };
  const logs = new LogSink(join(dataDir, 'logs'), (entries) => send(IPC.evLogs, entries));
  app.on('will-quit', () => logs.flush());
  const ctl = new AppController(win, dataDir, {
    log: (e) => logs.write(e),
    runnerState: (s) => send(IPC.evRunnerState, s),
    browserState: (s) => send(IPC.evBrowserState, s),
    overlayEvent: (e) => send(IPC.evOverlay, e),
    componentStatus: (s) => send(IPC.evComponentStatus, s),
    runtimeData: (entries) => send(IPC.evRuntimeData, entries),
    datasets: (list) => send(IPC.evDatasets, list),
    research: (s) => send(IPC.evResearch, s),
    packs: (list) => send(IPC.evPacks, list),
    configPatched: (patch) => send(IPC.evConfigPatched, patch),
    boardReset: (e) => send(IPC.evBoardReset, e),
  });
  const updater = new Updater(dataDir, (s) => send(IPC.evUpdateState, s), (level, message) => logs.write({ time: Date.now(), level, message }));
  registerIpc(win, layer, ctl, updater, isAppUrl);
  updater.start();
  await ctl.loadConfig();

  // 关闭前让界面写完防抖中的修改，界面无响应时等 2 秒；再停流程、关浏览器，最后才关窗口：
  // 内置浏览器画在窗口里，窗口先没了就收不了尾。收尾卡住时最多等 SHUTDOWN_MS
  let closing = false;
  let closeAllowed = false;
  const finish = async () => {
    if (closing) return;
    closing = true;
    const done = ctl.shutdown().catch((e: Error) => logs.write({ time: Date.now(), level: 'error', message: t(`退出时收尾出错：${e.message}`, `Error while shutting down: ${e.message}`) }));
    await Promise.race([done, sleep(SHUTDOWN_MS)]);
    closeAllowed = true;
    if (!win.isDestroyed()) win.close();
  };
  win.on('close', (e) => {
    if (closeAllowed) return;
    e.preventDefault();
    send(IPC.evBeforeClose, null);
    setTimeout(() => void finish(), 2000);
  });
  // 主窗口关了就退出：还有隐藏的窗口（计算、收集）没关掉也不等，否则进程一直留着，应用再也打不开
  win.on('closed', () => app.quit());
  ipcMain.on(IPC.closeReady, (e) => {
    if (isFromUi(win, isAppUrl, e)) void finish();
  });

  await win.loadURL(RENDERER_URL);
  // Electron 默认弹错误框，没人点就卡住整个主进程（流程、采集都停）；改为写日志、继续运行。
  // 界面打开之前的错误仍弹框：那时没有界面可看日志
  process.on('uncaughtException', (e) => {
    const at = { time: Date.now(), message: t('程序内部出错，已继续运行：', 'Internal error, still running: ') + (e instanceof Error ? e.message : String(e)) };
    logs.write({ ...at, level: 'error' });
    if (e instanceof Error && e.stack) logs.write({ ...at, level: 'debug', message: e.stack });
  });
  await ctl.resumeResearch();
}

app.on('second-instance', () => BrowserWindow.getAllWindows()[0]?.focus());
app.on('window-all-closed', () => app.quit());
void app.whenReady().then(createWindow);
