/**
 * 命令行用的计算脚本宿主：在 worker 线程里用 vm 执行与应用相同的运行时（RUNTIME_JS），
 * 宿主调用（日志、运行数据、数据集）经消息回到主线程。超时或停止时结束线程，下次使用时重建。
 *
 * 这不是安全沙箱（vm 挡不住有意逃逸的代码，worker 线程有完整的 Node 能力），只防死循环拖住主线程；
 * 应用里的宿主是隔离的渲染进程。命令行只应运行信任的方案。
 */
import { duration } from '../runner/context';
import { Worker } from 'node:worker_threads';
import { lang, t } from '../../shared/i18n';
import { handleHostCall, type HostCallDeps } from './host-calls';
import { RUNTIME_JS, type ComputeJob, type ComputeOutcome } from './runtime';

type FromWorker =
  | { type: 'call'; seq: number; jobId: string; op: string; args: unknown }
  | { type: 'done'; jobId: string; outcome: ComputeOutcome };

/* 在 worker 线程里执行（eval: true，CommonJS）；不能引用外部变量 */
const WORKER_JS = `
const { parentPort, workerData } = require('node:worker_threads');
const vm = require('node:vm');
const pending = new Map();
let seq = 0;
const context = vm.createContext({
  __computeHost: (jobId, op, args) => new Promise((resolve, reject) => {
    const id = seq++;
    pending.set(id, { resolve, reject });
    parentPort.postMessage({ type: 'call', seq: id, jobId, op, args });
  }),
  setTimeout, clearTimeout, TextEncoder, TextDecoder, URL, URLSearchParams, structuredClone, atob, btoa,
});
vm.runInContext(workerData.runtime, context);
parentPort.on('message', async (m) => {
  if (m.type === 'run') {
    const outcome = await context.__computeRun(m.job);
    parentPort.postMessage({ type: 'done', jobId: m.job.id, outcome });
  } else if (m.type === 'reply') {
    const p = pending.get(m.seq);
    pending.delete(m.seq);
    if (!p) return;
    if (m.ok) p.resolve(m.value);
    else p.reject(new Error(m.error));
  }
});
`;

export class NodeComputeHost {
  private worker: Worker | null = null;
  /** 进行中的任务：id → 结果回调 */
  private jobs = new Map<string, { script: string; settle(o: ComputeOutcome): void }>();
  private seq = 0;

  constructor(private readonly deps: HostCallDeps) {}

  /** 执行计算脚本；timeoutMs = 0 不限时；signal 中止时结束线程 */
  async run(job: Omit<ComputeJob, 'id'>, timeoutMs: number, signal?: AbortSignal): Promise<unknown> {
    const worker = this.ensure();
    const id = `${this.seq++}`;
    const outcome = await new Promise<ComputeOutcome>((resolve, reject) => {
      const fail = (reason: string) => {
        reject(new Error(reason));
        this.kill();
      };
      const timer = timeoutMs > 0 ? setTimeout(() => fail(t(`计算超时（${duration(timeoutMs)}），已结束计算线程`, `Compute timed out (${duration(timeoutMs)}); the compute thread was ended`)), timeoutMs) : null;
      const onAbort = () => fail(t('已停止', 'Stopped'));
      signal?.addEventListener('abort', onAbort, { once: true });
      this.jobs.set(id, {
        script: job.script,
        settle: (o) => {
          if (timer) clearTimeout(timer);
          signal?.removeEventListener('abort', onAbort);
          this.jobs.delete(id);
          resolve(o);
        },
      });
      worker.postMessage({ type: 'run', job: { ...job, id, lang: lang() } });
    });
    if (!outcome.ok) throw new Error(t(`计算脚本「${job.script}」出错：${outcome.error}`, `Compute script "${job.script}" failed: ${outcome.error}`));
    return outcome.value;
  }

  dispose(): void {
    this.kill();
  }

  private ensure(): Worker {
    if (this.worker) return this.worker;
    const worker = new Worker(WORKER_JS, { eval: true, workerData: { runtime: RUNTIME_JS } });
    worker.on('message', (m: FromWorker) => {
      if (m.type === 'done') return this.jobs.get(m.jobId)?.settle(m.outcome);
      const job = this.jobs.get(m.jobId);
      try {
        if (!job) throw new Error(t('计算任务已结束', 'The compute job has ended'));
        const value = handleHostCall(this.deps, job.script, m.op, m.args);
        worker.postMessage({ type: 'reply', seq: m.seq, ok: true, value });
      } catch (e) {
        worker.postMessage({ type: 'reply', seq: m.seq, ok: false, error: (e as Error).message });
      }
    });
    const lost = () => {
      if (this.worker !== worker) return;
      this.worker = null;
      for (const j of [...this.jobs.values()]) j.settle({ ok: false, error: t('计算线程意外结束', 'The compute thread ended unexpectedly') });
    };
    worker.on('error', lost);
    worker.on('exit', lost);
    this.worker = worker;
    return worker;
  }

  /** 结束线程；还没完成的任务一并结束 */
  private kill(): void {
    const worker = this.worker;
    this.worker = null;
    for (const j of [...this.jobs.values()]) j.settle({ ok: false, error: t('计算线程已结束', 'The compute thread was ended') });
    void worker?.terminate();
  }
}
