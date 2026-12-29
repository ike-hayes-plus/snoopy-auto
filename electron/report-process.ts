/** 看板「分析」统计用的单独进程（由 report-host.ts 启动）：自己打开研究库来读，算多久都不影响主进程 */
import { ResearchStore } from '../core/research/store';
import { setLang } from '../shared/i18n';
import type { ReportReply, ReportRequest } from './report-host';

let open: { key: string; store: ResearchStore } | null = null;

process.parentPort.on('message', ({ data }) => {
  const { id, lang, file, fields, kinds, query } = data as ReportRequest;
  let reply: ReportReply;
  try {
    setLang(lang);
    const key = JSON.stringify([file, fields, kinds]);
    if (open?.key !== key) {
      open?.store.close();
      open = null;
      open = { key, store: new ResearchStore(file, fields, kinds) };
    }
    reply = { id, ok: true, view: open.store.view(query) };
  } catch (e) {
    reply = { id, ok: false, error: (e as Error).message };
  }
  process.parentPort.postMessage(reply);
});
