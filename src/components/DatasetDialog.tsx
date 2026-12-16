/**
 * 数据集查看：最近的记录表格（新的在上）、统计，导出 CSV、清空。
 */
import { Database, Download, Trash2, X } from 'lucide-react';
import { useEffect, useState } from 'react';
import type { DatasetRow } from '../../shared/ipc';
import { api } from '../lib/api';
import { useHidePage } from '../lib/hide-page';
import { useStore } from '../store';
import { DatasetStatsView } from './DatasetStatsView';
import { Button, IconButton, Segmented } from './ui';
import { lang, t } from '../../shared/i18n';

const SHOW_ROWS = 500;
const MAX_COLUMNS = 30;

const stamp = (ms: number) => new Date(ms).toLocaleString(lang() === 'en' ? 'en-US' : 'zh-CN', { hour12: false });
const cell = (v: unknown) => (v === undefined || v === null ? '' : typeof v === 'object' ? JSON.stringify(v) : String(v));

export function DatasetDialog({ name }: { name: string }) {
  useHidePage();
  const { datasets, setDatasetDialog, run } = useStore();
  // 方案里被包接管的同名数据集也在列表里，读写都去包里，这里取包的那一份
  const info = datasets.find((d) => d.name === name && !d.shadowedBy);
  const [rows, setRows] = useState<DatasetRow[]>([]);
  const [tab, setTab] = useState<'rows' | 'stats'>('rows');
  const close = () => setDatasetDialog(null);

  // 数据集有更新时重新读取
  useEffect(() => {
    void api()
      .datasetRows(name, SHOW_ROWS)
      .then((r) => setRows(r.reverse()))
      .catch(() => setRows([]));
  }, [name, info?.updatedAt, info?.rows]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setDatasetDialog(null);
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [setDatasetDialog]);

  const columns: string[] = [];
  for (const r of rows) for (const k of Object.keys(r.row)) if (k !== 'id' && !columns.includes(k) && columns.length < MAX_COLUMNS) columns.push(k);

  return (
    <div className="fixed inset-0 z-50 grid place-items-center bg-black/60 p-8" onMouseDown={(e) => e.target === e.currentTarget && close()}>
      <div className="flex h-full max-h-[720px] w-full max-w-[1100px] flex-col overflow-hidden rounded-lg border border-line bg-panel shadow-2xl">
        <div className="flex items-center gap-2 border-b border-line px-4 py-3">
          <Database size={16} className="text-blue-400" />
          <h2 className="text-[15px] font-semibold text-slate-100">{t(`数据集「${name}」`, `Dataset "${name}"`)}</h2>
          <span className="text-[12px] text-slate-500">
            {t(`共 ${info?.rows ?? 0} 条`, `${info?.rows ?? 0} record${info?.rows === 1 ? '' : 's'}`)}
            {(info?.rows ?? 0) > SHOW_ROWS && t(`，显示最近 ${SHOW_ROWS} 条`, `, showing the latest ${SHOW_ROWS}`)}
          </span>
          <div className="ml-3">
            <Segmented
              value={tab}
              onChange={(v: 'rows' | 'stats') => setTab(v)}
              options={[
                { value: 'rows', label: t('记录', 'Records') },
                { value: 'stats', label: t('统计', 'Stats') },
              ]}
            />
          </div>
          <Button className="ml-auto h-7 px-2.5" disabled={!info?.rows} onClick={() => void run(() => api().exportDataset(name))}>
            <Download size={14} />
            {t('导出 CSV', 'Export CSV')}
          </Button>
          <Button
            className="h-7 px-2.5"
            tone="danger"
            disabled={!info?.rows}
            onClick={() =>
              confirm(t(`清空数据集「${name}」的全部 ${info?.rows ?? 0} 条记录？不可恢复。`, `Clear all ${info?.rows ?? 0} records in dataset "${name}"? This cannot be undone.`)) &&
              (!info?.pack || confirm(t(`「${name}」属于包「${info.pack.name}」，所有引用这个包的方案共用这份数据，都会被清空。确定？`, `"${name}" belongs to pack "${info.pack.name}". Every scheme that uses this pack shares this data, and it will be cleared for all of them. Continue?`))) &&
              void run(() => api().clearDataset(name)).then(close)
            }
          >
            <Trash2 size={14} />
            {t('清空', 'Clear')}
          </Button>
          <IconButton title={t('关闭（Esc）', 'Close (Esc)')} onClick={close}>
            <X size={16} />
          </IconButton>
        </div>
        {tab === 'stats' ? (
          <DatasetStatsView name={name} version={`${info?.updatedAt}-${info?.rows}`} />
        ) : (
        <div className="min-h-0 flex-1 overflow-auto">
          {rows.length === 0 ? (
            <p className="p-4 text-[12px] text-slate-500">{t('暂无记录。', 'No records yet.')}</p>
          ) : (
            <table className="w-max min-w-full border-collapse text-[12px]">
              <thead className="sticky top-0 bg-panel-2 text-left text-slate-400">
                <tr>
                  {['id', t('时间', 'Time'), ...columns].map((c) => (
                    <th key={c} className="border-b border-line px-2.5 py-1.5 font-medium whitespace-nowrap">
                      {c}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody className="font-mono text-slate-200">
                {rows.map((r) => (
                  <tr key={r.id} className="hover:bg-white/5">
                    <td className="border-b border-line/50 px-2.5 py-1 whitespace-nowrap text-slate-400">{r.id}</td>
                    <td className="border-b border-line/50 px-2.5 py-1 whitespace-nowrap text-slate-400" title={r.up !== r.at ? t(`更新于 ${stamp(r.up)}`, `Updated ${stamp(r.up)}`) : undefined}>
                      {stamp(r.at)}
                    </td>
                    {columns.map((c) => {
                      const text = cell(r.row[c]);
                      return (
                        <td key={c} className="max-w-[280px] truncate border-b border-line/50 px-2.5 py-1 select-text" title={text}>
                          {text}
                        </td>
                      );
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
        )}
      </div>
    </div>
  );
}
