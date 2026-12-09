/**
 * 测试用计算宿主：在 Node vm 中安装与沙箱进程相同的运行时，宿主调用走同一套 handleHostCall。
 */
import vm from 'node:vm';
import { handleHostCall, type HostCallDeps } from '../../electron/compute/host-calls';
import { RUNTIME_JS, type ComputeJob, type ComputeOutcome } from '../../electron/compute/runtime';

export function vmCompute(deps: HostCallDeps, account = '') {
  const jobs = new Map<string, string>();
  const ctx = vm.createContext({
    __snoopyHost: async (id: string, op: string, args: unknown) => handleHostCall(deps, jobs.get(id) ?? '', op, args),
  });
  vm.runInContext(RUNTIME_JS, ctx);
  let seq = 0;
  return async (job: Omit<ComputeJob, 'id' | 'account'>): Promise<unknown> => {
    const id = String(seq++);
    jobs.set(id, job.script);
    const run = (ctx as unknown as { __snoopyRun(j: ComputeJob): Promise<ComputeOutcome> }).__snoopyRun;
    const r = await run({ ...job, id, account });
    if (!r.ok) throw new Error(`计算脚本「${job.script}」出错：${r.error}`);
    return r.value;
  };
}
