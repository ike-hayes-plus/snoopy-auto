/**
 * 看板「分析」的统计：数据多时一次要算一两秒，放在单独的进程里，免得卡住主进程（流程、点击、界面都靠它）。
 * 用到时启动，一段时间没人看就结束。
 */
import { fileURLToPath } from 'node:url';
import { utilityProcess, type UtilityProcess } from 'electron';
import type { StoredView } from '../core/research/store';
import { lang, t, type Lang } from '../shared/i18n';
import type { Research, ResearchQuery } from '../shared/research';

export interface ReportRequest {
  id: number;
  lang: Lang;
  file: string;
  fields: readonly string[];
  kinds: Research['kinds'];
  query: ResearchQuery;
}
export type ReportReply = { id: number; ok: true; view: StoredView } | { id: number; ok: false; error: string };

const IDLE_MS = 60_000;

export class ReportHost {
  private child: UtilityProcess | null = null;
  private readonly jobs = new Map<number, { resolve(v: StoredView): void; reject(e: Error): void }>();
  private seq = 0;
  private idle: ReturnType<typeof setTimeout> | null = null;
  private disposed = false;
  private running: Promise<unknown> = Promise.resolve();
  /** 还在排队的：同样的查询只算一次 */
  private readonly queued = new Map<string, Promise<StoredView>>();

  view(req: Omit<ReportRequest, 'id' | 'lang'>): Promise<StoredView> {
    const key = JSON.stringify(req);
    const same = this.queued.get(key);
    if (same) return same;
    const job = this.running.then(() => {
      this.queued.delete(key);
      return this.ask(req);
    });
    this.queued.set(key, job);
    this.running = job.catch(() => undefined);
    return job;
  }

  dispose(): void {
    this.disposed = true;
    this.kill();
  }

  private ask(req: Omit<ReportRequest, 'id' | 'lang'>): Promise<StoredView> {
    if (this.disposed) return Promise.reject(new Error(t('已停止', 'Stopped')));
    if (this.idle) clearTimeout(this.idle);
    const id = this.seq++;
    return new Promise<StoredView>((resolve, reject) => {
      this.jobs.set(id, { resolve, reject });
      this.ensure().postMessage({ ...req, id, lang: lang() } satisfies ReportRequest);
    }).finally(() => {
      if (this.disposed) return;
      this.idle = setTimeout(() => this.kill(), IDLE_MS);
      this.idle.unref();
    });
  }

  private ensure(): UtilityProcess {
    if (this.child) return this.child;
    const child = utilityProcess.fork(fileURLToPath(new URL('./report.js', import.meta.url)), [], { serviceName: 'research-report' });
    child.on('message', (m: ReportReply) => {
      const job = this.jobs.get(m.id);
      this.jobs.delete(m.id);
      if (m.ok) job?.resolve(m.view);
      else job?.reject(new Error(m.error));
    });
    child.on('exit', () => {
      if (this.child === child) this.lost();
    });
    this.child = child;
    return child;
  }

  private kill(): void {
    const { child } = this;
    this.lost();
    child?.kill();
  }

  private lost(): void {
    this.child = null;
    if (this.idle) clearTimeout(this.idle);
    this.idle = null;
    for (const job of this.jobs.values()) job.reject(new Error(t('统计进程已结束', 'The statistics process ended')));
    this.jobs.clear();
  }
}
