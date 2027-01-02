/**
 * 计算脚本的宿主调用（主进程侧）：日志、写运行数据、读写数据集。参数来自隔离环境，逐项校验。
 */
import { z } from 'zod';
import type { LogLevel } from '../../shared/ipc';
import { t } from '../../shared/i18n';
import { HALTS, NEXTS, type Halt, type Next } from '../../shared/notify';
import { MAX_DATASET_ROWS, type Datasets } from '../datasets';
import type { RuntimeData } from '../runtime-data';

export interface HighlightItem {
  /** DOM 组件或 Canvas 区域的名称 */
  name: string;
  text: string;
  color: string;
}

export interface HostCallDeps {
  getData(): RuntimeData | null;
  getDatasets(): Datasets | null;
  /** brief 见 LogEntry */
  log(level: LogLevel, message: string, brief?: string | null): void;
  /** 在页面上短暂高亮组件；没有界面的场合（命令行）不提供 */
  highlight?(items: HighlightItem[], ms: number): void;
  /** 打开观察模式；只能打开：脚本不能让流程变成真实执行 */
  observe?(): void | Promise<void>;
  /** 停止正在运行的流程，用户再次运行前程序也不自己启动 */
  stopFlow?(): void | Promise<void>;
  /** 停止投注了，发手机通知；没有界面的场合（命令行）不提供 */
  halted?(kind: Halt, why: string, next?: Next): void;
}

const CallSchema = z.discriminatedUnion('op', [
  z.object({ op: z.literal('log'), level: z.enum(['info', 'warn']), text: z.string().max(4000) }),
  z.object({ op: z.literal('set'), key: z.string().max(200), value: z.unknown(), ttl: z.number().optional() }),
  z.object({
    op: z.literal('highlight'),
    items: z.array(z.object({ name: z.string().min(1).max(200), text: z.string().max(100).default(''), color: z.string().regex(/^#[0-9a-f]{6}$/i).default('#f59e0b') })).max(30),
    ms: z.number().min(500).max(10_000).default(4200),
  }),
  z.object({ op: z.literal('observe') }),
  z.object({ op: z.literal('stopFlow') }),
  z.object({ op: z.literal('notify'), kind: z.enum(HALTS), text: z.string().min(1).max(1000), next: z.enum(NEXTS).optional() }),
  z.object({ op: z.literal('list'), name: z.string().max(200), limit: z.number().int().min(1).max(MAX_DATASET_ROWS).optional(), where: z.record(z.string(), z.union([z.string(), z.number(), z.boolean(), z.null()])).optional(), fields: z.array(z.string().max(200)).max(100).optional() }),
  z.object({ op: z.literal('get'), name: z.string().max(200), id: z.unknown() }),
  z.object({ op: z.literal('add'), name: z.string().max(200), row: z.unknown() }),
  z.object({ op: z.literal('update'), name: z.string().max(200), id: z.unknown(), patch: z.unknown() }),
]);

/** 最近 limit 条，旧在前；where 按字段相等筛选（先筛再取 limit 条），fields 只取这些字段：记录多时不用整份传给脚本 */
function listRows(store: Datasets, name: string, { limit = 100, where, fields }: { limit?: number; where?: Record<string, unknown>; fields?: string[] }): unknown[] {
  let rows = store.rows(name, where ? MAX_DATASET_ROWS : limit).map((r) => r.row);
  if (where) {
    const conds = Object.entries(where);
    rows = rows.filter((r) => conds.every(([k, v]) => (r[k] ?? null) === v)).slice(-limit);
  }
  return fields ? rows.map((r) => Object.fromEntries(fields.filter((f) => r[f] !== undefined).map((f) => [f, r[f]]))) : rows;
}

export function handleHostCall(deps: HostCallDeps, script: string, op: unknown, args: unknown): unknown {
  const p = CallSchema.safeParse({ ...(typeof args === 'object' && args ? args : {}), op });
  if (!p.success) throw new Error(t('计算脚本调用参数不正确', 'Invalid compute script call arguments'));
  const call = p.data;
  const tag = `[${script || t('未命名脚本', 'Unnamed script')}]`;
  try {
    if (call.op === 'log') {
      deps.log(call.level, `${tag} ${call.text}`, call.text);
      return undefined;
    }
    if (call.op === 'set') {
      const data = deps.getData();
      if (!data) throw new Error(t('运行数据不可用（请先打开浏览器）', 'Runtime data is unavailable (open the browser first)'));
      data.set(call.key, call.value, call.ttl);
      return undefined;
    }
    if (call.op === 'highlight') {
      deps.highlight?.(call.items, call.ms);
      return undefined;
    }
    if (call.op === 'observe') {
      if (!deps.observe) throw new Error(t('这里不能打开观察模式', "Observe mode can't be turned on here"));
      return deps.observe();
    }
    if (call.op === 'stopFlow') {
      if (!deps.stopFlow) throw new Error(t('这里不能停止流程', "Flows can't be stopped here"));
      return deps.stopFlow();
    }
    if (call.op === 'notify') {
      deps.halted?.(call.kind, call.text, call.next);
      return undefined;
    }
    const store = deps.getDatasets();
    if (!store) throw new Error(t('数据集不可用', 'Datasets are unavailable'));
    switch (call.op) {
      case 'list':
        return listRows(store, call.name, call);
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
