/** 把数据集里自己的记录同步进研究库：只处理上次之后新增、改过的 */
import { z } from 'zod';
import { ResearchRecordSchema } from '../../shared/research';
import type { DatasetRow } from '../../shared/ipc';
import type { ResearchStore } from './store';

const BATCH = 200;

export async function syncRecords(store: ResearchStore, key: string, rows: readonly DatasetRow[], read: (rows: unknown[]) => Promise<unknown>): Promise<number> {
  const since = store.syncedTo(key);
  // 同一毫秒里可能还有没处理的，所以含等于；重复处理结果不变
  const todo = rows.filter((r) => r.up >= since).sort((a, b) => a.up - b.up);
  let added = 0;
  for (let i = 0; i < todo.length; i += BATCH) {
    const batch = todo.slice(i, i + BATCH);
    added += store.record(z.array(ResearchRecordSchema).parse(await read(batch.map((r) => r.row))));
    store.setSynced(key, batch.at(-1)!.up);
  }
  return added;
}
