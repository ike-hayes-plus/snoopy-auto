/**
 * 启动本机安装的 Chrome（外部 Chrome 模式）。
 *
 * 不用 Playwright 的 launch：它经管道直连 Chrome，收到 Worker 就放行，WorkerMask 来不及在 Worker 启动前改写身份。
 * 这里自己启动 Chrome、开调试端口，Playwright 经 WorkerMask 的转发连接（见 worker-mask.ts）。
 * 启动参数沿用 Playwright 对 Chrome 的默认参数（关闭后台节流、首次运行向导、后台联网等）。
 *
 * 调试端口只监听 127.0.0.1、没有认证，本机其他程序可以连上；浏览器关闭即释放。
 */
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { APP_NAME } from '../../shared/brand';
import { t } from '../../shared/i18n';

export interface ChromeProcess {
  /** 浏览器级调试地址（ws://127.0.0.1:端口/devtools/browser/…） */
  wsEndpoint: string;
  /** 结束进程并删掉临时用户目录 */
  close(): Promise<void>;
}

const DISABLED_FEATURES = [
  'AvoidUnnecessaryBeforeUnloadCheckSync',
  'DestroyProfileOnBrowserClose',
  'HttpsUpgrades',
  'HttpsFirstBalancedModeAutoEnable',
  'LensOverlay',
  'MediaRouter',
  'PaintHolding',
  'ThirdPartyStoragePartitioning',
  'AvoidCorsURLLoaderRestartOnRedirect',
  'TcpPortRandomizationWin',
  'OptimizationHints',
  'NetworkTimeServiceQuerying',
  'AimEnabled',
  'PreconnectToSearch',
];

const BASE_ARGS = [
  '--disable-field-trial-config',
  '--disable-background-networking',
  '--disable-background-timer-throttling',
  '--disable-backgrounding-occluded-windows',
  '--disable-back-forward-cache',
  '--disable-breakpad',
  '--disable-component-extensions-with-background-pages',
  '--disable-component-update',
  '--no-default-browser-check',
  '--disable-default-apps',
  '--disable-dev-shm-usage',
  '--disable-extensions',
  `--disable-features=${DISABLED_FEATURES.join(',')}`,
  '--enable-features=CDPScreenshotNewSurface,SkipListAccountsWithoutGaiaCookies',
  '--allow-pre-commit-input',
  '--disable-hang-monitor',
  '--disable-ipc-flooding-protection',
  '--disable-popup-blocking',
  '--disable-prompt-on-repost',
  '--disable-renderer-backgrounding',
  '--force-color-profile=srgb',
  '--metrics-recording-only',
  '--no-first-run',
  '--password-store=basic',
  '--use-mock-keychain',
  '--no-service-autorun',
  '--disable-search-engine-choice-screen',
  '--unsafely-disable-devtools-self-xss-warnings',
  '--disable-stack-profiler',
  '--disable-sync',
  '--do-not-de-elevate',
  '--no-sandbox',
  // 不开默认窗口：页面由新建的浏览器上下文打开
  '--no-startup-window',
];

const HEADLESS_ARGS = [
  '--headless',
  '--hide-scrollbars',
  '--mute-audio',
  '--blink-settings=primaryHoverType=2,availableHoverTypes=2,primaryPointerType=4,availablePointerTypes=4',
];

/** Chrome 稳定版的安装位置（与 Playwright 的 channel 'chrome' 一致） */
function chromePath(): string {
  const candidates =
    process.platform === 'darwin'
      ? ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome']
      : process.platform === 'win32'
        ? [process.env.LOCALAPPDATA, process.env.PROGRAMFILES, process.env['PROGRAMFILES(X86)']]
            .filter((d): d is string => !!d)
            .map((d) => join(d, 'Google', 'Chrome', 'Application', 'chrome.exe'))
        : ['/opt/google/chrome/chrome'];
  const found = candidates.find((p) => existsSync(p));
  if (!found) throw new Error(t(`没有找到 Chrome，请先安装 Google Chrome（查找位置：${candidates.join('、')}）`, `Chrome not found; install Google Chrome first (looked in: ${candidates.join(', ')})`));
  return found;
}

const START_TIMEOUT_MS = 30_000;

export async function startChrome(opts: { headless: boolean; args: string[] }): Promise<ChromeProcess> {
  const exe = chromePath();
  const userDataDir = await mkdtemp(join(tmpdir(), `${APP_NAME}-chrome-`));
  const args = [
    ...BASE_ARGS,
    ...(opts.headless ? HEADLESS_ARGS : []),
    ...opts.args,
    `--user-data-dir=${userDataDir}`,
    // 端口由 Chrome 自选，地址从启动输出里读，不会与别的程序抢端口
    '--remote-debugging-port=0',
  ];
  const proc = spawn(exe, args, { stdio: ['ignore', 'ignore', 'pipe'] });
  const exited = new Promise<void>((r) => proc.once('exit', () => r()));
  // 本进程退出时（含命令行被中断）一并结束 Chrome
  const killOnExit = () => proc.kill();
  process.once('exit', killOnExit);

  const close = async () => {
    process.off('exit', killOnExit);
    if (proc.exitCode === null && proc.signalCode === null) {
      proc.kill();
      const timer = setTimeout(() => proc.kill('SIGKILL'), 5000);
      await exited;
      clearTimeout(timer);
    }
    await rm(userDataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch(() => undefined);
  };

  try {
    const wsEndpoint = await new Promise<string>((resolve, reject) => {
      let output = '';
      const timer = setTimeout(() => reject(new Error(t(`Chrome 启动超时：${output.slice(-500)}`, `Chrome timed out starting: ${output.slice(-500)}`))), START_TIMEOUT_MS);
      proc.stderr.setEncoding('utf8');
      proc.stderr.on('data', (chunk: string) => {
        output += chunk;
        const m = /DevTools listening on (ws:\/\/\S+)/.exec(output);
        if (m) {
          clearTimeout(timer);
          resolve(m[1]!);
        }
      });
      proc.once('error', (e) => {
        clearTimeout(timer);
        reject(new Error(t(`无法启动 Chrome：${e.message}`, `Couldn't start Chrome: ${e.message}`)));
      });
      proc.once('exit', (code) => {
        clearTimeout(timer);
        reject(new Error(t(`Chrome 启动后退出（${code}）：${output.slice(-500)}`, `Chrome exited after starting (${code}): ${output.slice(-500)}`)));
      });
    });
    // 之后的输出照常读走丢弃，避免管道写满卡住 Chrome
    proc.stderr.removeAllListeners('data');
    proc.stderr.resume();
    return { wsEndpoint, close };
  } catch (e) {
    await close();
    throw e;
  }
}
