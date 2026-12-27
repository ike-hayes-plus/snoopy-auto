/**
 * 计算脚本宿主：隐藏的沙箱渲染进程（sandbox、无 Node、上下文隔离、独立分区、禁止联网与跳转），
 * 首次使用时创建。脚本在其中执行，只能经预加载暴露的 __computeHost 调回主进程（日志、运行数据、数据集）。
 * 超时或停止时强制结束该进程，下次使用时重建，死循环不会拖住主进程或被测页面。
 */
import { duration } from '../core/runner/context';
import { fileURLToPath } from 'node:url';
import { BrowserWindow, ipcMain, session } from 'electron';
import { handleHostCall, type HostCallDeps } from '../core/compute/host-calls';
import { lang, t } from '../shared/i18n';
import { RUNTIME_JS, type ComputeJob, type ComputeOutcome } from '../core/compute/runtime';

const PARTITION = 'compute';
const CHANNEL = 'compute:call';

/** 所有宿主共用一个 IPC 处理：按发送方找到对应的宿主 */
const hosts = new Set<ComputeHost>();
let handling = false;
function listen(): void {
  if (handling) return;
  handling = true;
  ipcMain.handle(CHANNEL, (e, jobId: unknown, op: unknown, args: unknown) => {
    for (const h of hosts) if (h.owns(e.sender)) return h.call(jobId, op, args);
    throw new Error(t('拒绝', 'Rejected'));
  });
}

export class ComputeHost {
  private win: BrowserWindow | null = null;
  private ready: Promise<BrowserWindow> | null = null;
  /** 进行中的任务：id → 脚本名（宿主调用记日志用） */
  private jobs = new Map<string, string>();
  private seq = 0;
  private disposed = false;

  /** 同一时间可有多个宿主（流程用一个、手动试运行用一个），各自一个进程，互不拖累 */
  constructor(private readonly deps: HostCallDeps) {
    hosts.add(this);
    listen();
  }

  owns(sender: Electron.WebContents): boolean {
    return !!this.win && sender === this.win.webContents;
  }

  call(jobId: unknown, op: unknown, args: unknown): unknown {
    const script = typeof jobId === 'string' ? this.jobs.get(jobId) : undefined;
    if (script === undefined) throw new Error(t('计算任务已结束', 'The compute job has ended'));
    return handleHostCall(this.deps, script, op, args);
  }

  /** 执行计算脚本；timeoutMs = 0 不限时；signal 中止时结束进程 */
  async run(job: Omit<ComputeJob, 'id'>, timeoutMs: number, signal?: AbortSignal): Promise<unknown> {
    // 用完之后不能再建：留下一个隐藏窗口，应用就退不出去
    if (this.disposed) throw new Error(t('已停止', 'Stopped'));
    const win = await this.window();
    const id = `${Date.now().toString(36)}-${this.seq++}`;
    this.jobs.set(id, job.script);
    try {
      const outcome = await new Promise<ComputeOutcome>((resolve, reject) => {
        const fail = (reason: string) => {
          this.kill();
          reject(new Error(reason));
        };
        const timer = timeoutMs > 0 ? setTimeout(() => fail(t(`计算超时（${duration(timeoutMs)}），已结束计算进程`, `Compute timed out (${duration(timeoutMs)}); the compute process was ended`)), timeoutMs) : null;
        const onAbort = () => fail(t('已停止', 'Stopped'));
        signal?.addEventListener('abort', onAbort, { once: true });
        win.webContents
          .executeJavaScript(`__computeRun(${JSON.stringify({ ...job, id, lang: lang() })})`, true)
          .then((r: ComputeOutcome) => resolve(r), () => reject(new Error(t('计算进程意外结束', 'The compute process ended unexpectedly'))))
          .finally(() => {
            if (timer) clearTimeout(timer);
            signal?.removeEventListener('abort', onAbort);
          });
      });
      if (!outcome.ok) throw new Error(t(`计算脚本「${job.script}」出错：${outcome.error}`, `Compute script "${job.script}" failed: ${outcome.error}`));
      return outcome.value;
    } finally {
      this.jobs.delete(id);
    }
  }

  dispose(): void {
    this.disposed = true;
    this.kill();
    hosts.delete(this);
  }

  private kill(): void {
    const win = this.win;
    this.win = null;
    this.ready = null;
    if (win && !win.isDestroyed()) {
      win.webContents.forcefullyCrashRenderer();
      win.destroy();
    }
  }

  private window(): Promise<BrowserWindow> {
    this.ready ??= (async () => {
      const ses = session.fromPartition(PARTITION);
      // 只允许 about:blank，禁止一切网络请求与权限
      ses.webRequest.onBeforeRequest((d, cb) => cb({ cancel: !d.url.startsWith('about:') }));
      ses.setPermissionRequestHandler((_wc, _p, cb) => cb(false));
      const win = new BrowserWindow({
        show: false,
        webPreferences: {
          sandbox: true,
          contextIsolation: true,
          nodeIntegration: false,
          partition: PARTITION,
          backgroundThrottling: false,
          spellcheck: false,
          preload: fileURLToPath(new URL('../preload/compute.cjs', import.meta.url)),
        },
      });
      win.webContents.on('will-navigate', (e) => e.preventDefault());
      win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
      win.webContents.on('render-process-gone', () => {
        if (this.win === win) {
          this.win = null;
          this.ready = null;
        }
      });
      await win.loadURL('about:blank');
      await win.webContents.executeJavaScript(RUNTIME_JS, true);
      if (this.disposed) {
        win.destroy();
        throw new Error(t('已停止', 'Stopped'));
      }
      this.win = win;
      return win;
    })().catch((e) => {
      this.ready = null;
      throw e;
    });
    return this.ready;
  }
}
