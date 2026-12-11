/**
 * 计算脚本的宿主调用（主进程侧）：日志、写运行数据、读写数据集。参数来自隔离环境，逐项校验。
 */
import { z } from 'zod';
import type { LogLevel } from '../../shared/ipc';
import { t } from '../../shared/i18n';
import { MAX_LIST, type Datasets } from '../datasets';
import type { RuntimeData } from '../runtime-data';

export interface HostCallDeps {
  getData(): RuntimeData | null;
  getDatasets(): Datasets | null;
  log(level: LogLevel, message: string): void;
}

const CallSchema = z.discriminatedUnion('op', [
  z.object({ op: z.literal('log'), level: z.enum(['info', 'warn']), text: z.string().max(4000) }),
  z.object({ op: z.literal('set'), key: z.string().max(200), value: z.unknown(), ttl: z.number().optional() }),
  z.object({ op: z.literal('list'), name: z.string().max(200), limit: z.number().int().min(1).max(MAX_LIST).optional() }),
  z.object({ op: z.literal('get'), name: z.string().max(200), id: z.unknown() }),
  z.object({ op: z.literal('add'), name: z.string().max(200), row: z.unknown() }),
  z.object({ op: z.literal('update'), name: z.string().max(200), id: z.unknown(), patch: z.unknown() }),
]);

export function handleHostCall(deps: HostCallDeps, script: string, op: unknown, args: unknown): unknown {
  const p = CallSchema.safeParse({ ...(typeof args === 'object' && args ? args : {}), op });
  if (!p.success) throw new Error(t('计算脚本调用参数不正确', 'Invalid compute script call arguments'));
  const call = p.data;
  const tag = t(`[计算「${script || '未命名'}」]`, `[Compute "${script || 'unnamed'}"]`);
  try {
    if (call.op === 'log') {
      deps.log(call.level, `${tag} ${call.text}`);
      return undefined;
    }
    if (call.op === 'set') {
      const data = deps.getData();
      if (!data) throw new Error(t('运行数据不可用（请先打开浏览器）', 'Runtime data is unavailable (open the browser first)'));
      data.set(call.key, call.value, call.ttl);
      return undefined;
    }
    const store = deps.getDatasets();
    if (!store) throw new Error(t('数据集不可用', 'Datasets are unavailable'));
    switch (call.op) {
      case 'list':
        return store.rows(call.name, call.limit ?? 100).map((r) => r.row);
      case 'get':
        return store.get(call.name, call.id)?.row;
      case 'add':
        return store.add(call.name, call.row).row;
      case 'update':
        return store.update(call.name, call.id, call.patch).row;
    }
  } catch (e) {
    deps.log('warn', `${tag} ${(e as Error).message}`);
    throw e;
  }
}
