/** 配置页底部：执行日志、运行数据、数据集，可以收起 */
import { ChevronDown, Trash2 } from 'lucide-react';
import { useEffect, useState } from 'react';
import { t } from '../../../shared/i18n';
import { api } from '../../lib/api';
import { locale, time } from '../../lib/time';
import { useStore } from '../../store';
import { LogActions, LogView } from '../LogView';
import { PackBadge } from '../packs-ui';
import { Badge, Button, cx, IconButton } from '../ui';

function remaining(expiresAt: number | null, now: number): string {
  if (expiresAt === null) return t('不失效', 'No expiry');
  const s = Math.max(0, Math.ceil((expiresAt - now) / 1000));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const m2 = Math.floor(s / 60);
  return s >= 3600 ? t(`${h} 时 ${m} 分`, `${h}h ${m}m`) : s >= 60 ? t(`${m2} 分 ${s % 60} 秒`, `${m2}m ${s % 60}s`) : t(`${s} 秒`, `${s}s`);
}

function DataList() {
  const { runtimeData, browser, run } = useStore();
  const [now, setNow] = useState(Date.now());
  const ticking = runtimeData.some((d) => d.expiresAt !== null);
  useEffect(() => {
    if (!ticking) return;
    const timer = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(timer);
  }, [ticking]);
  if (!browser.open) return <p className="px-4 text-[12px] text-slate-600">{t('运行数据随浏览器存在，打开浏览器后脚本可用 auto.set 写入。', 'Runtime data lives with the browser; once it is open, scripts can write it with auto.set.')}</p>;
  if (!runtimeData.length) return <p className="px-4 text-[12px] text-slate-600">{t("暂无数据。在脚本中用 auto.set('round', 值, { ttl: 毫秒 }) 写入。", "No data yet. Write it from a script with auto.set('round', value, { ttl: ms }).")}</p>;
  return (
    <div className="space-y-1 px-3 pb-3">
      {runtimeData.map((d) => (
        <div key={d.key} className="group rounded-md border border-line/60 bg-black/15 px-2.5 py-1.5">
          <div className="flex items-center gap-2 text-[12px]">
            <span className="truncate font-mono font-medium text-slate-100">{d.key}</span>
            <span className="text-slate-500">{time(d.updatedAt)}</span>
            <span className={cx('ml-auto shrink-0', d.expiresAt === null ? 'text-slate-500' : d.expiresAt - now < 3000 ? 'text-amber-300' : 'text-emerald-300')}>
              {remaining(d.expiresAt, now)}
            </span>
            <IconButton title={t('删除', 'Delete')} className="size-6 opacity-0 group-hover:opacity-100" onClick={() => void run(() => api().deleteRuntimeData(d.key))}>
              <Trash2 size={12} />
            </IconButton>
          </div>
          <div className="mt-0.5 line-clamp-6 font-mono text-[11.5px] break-all text-slate-300 select-text" title={d.preview}>
            {d.preview}
          </div>
        </div>
      ))}
    </div>
  );
}

function DatasetList() {
  const { datasets, setDatasetDialog } = useStore();
  if (!datasets.length)
    return <p className="px-4 text-[12px] text-slate-600">{t("暂无数据集。在脚本中用 auto.dataset('bets').add({ ... }) 写入，按方案保存到磁盘，重启后仍在。", "No datasets yet. Write one from a script with auto.dataset('bets').add({ ... }); it is saved to disk per scheme and survives restarts.")}</p>;
  return (
    <div className="space-y-1 px-3 pb-3">
      {datasets.map((d) => (
        <button
          key={`${d.name}:${d.shadowedBy ?? d.pack?.id ?? ''}`}
          type="button"
          disabled={!!d.shadowedBy}
          title={
            d.shadowedBy
              ? t(`方案里的这份数据集已由包「${d.shadowedBy}」接管，读写都去包里；文件仍保留在方案目录`, `Pack "${d.shadowedBy}" has taken over this scheme dataset, so reads and writes go to the pack; the file stays in the scheme folder`)
              : d.pack
                ? t('所有引用这个包的方案共用这份数据', 'Every scheme that uses this pack shares this data')
                : undefined
          }
          onClick={() => setDatasetDialog(d.name)}
          className="flex w-full items-center gap-2 rounded-md border border-line/60 bg-black/15 px-2.5 py-1.5 text-left text-[12px] hover:border-blue-500/50 disabled:opacity-50 disabled:hover:border-line/60"
        >
          <span className="truncate font-mono font-medium text-slate-100">{d.name}</span>
          {d.pack && <PackBadge label={d.pack.name} />}
          {d.shadowedBy && <Badge tone="amber">{t('已由包接管', 'Taken over by pack')}</Badge>}
          <span className="text-slate-400">{t(`${d.rows} 条`, `${d.rows} record${d.rows === 1 ? '' : 's'}`)}</span>
          <span className="ml-auto text-slate-500">{new Date(d.updatedAt).toLocaleString(locale(), { hour12: false })}</span>
        </button>
      ))}
    </div>
  );
}

const OPEN_KEY = 'dataPaneOpen';

export function DataPane() {
  const { runtimeData, datasets, run } = useStore();
  const [tab, setTab] = useState<'logs' | 'data' | 'datasets'>('logs');
  const [open, setOpen] = useState(() => localStorage.getItem(OPEN_KEY) !== '0');
  useEffect(() => localStorage.setItem(OPEN_KEY, open ? '1' : '0'), [open]);
  return (
    <section className={cx('flex shrink-0 flex-col', open && 'h-[34%] min-h-[120px]')}>
      <div className="flex items-center justify-between px-4 pt-3 pb-2">
        <div className="flex gap-3" role="tablist">
          {(
            [
              ['logs', t('执行日志', 'Run log')],
              ['data', t(`运行数据${runtimeData.length ? `（${runtimeData.length}）` : ''}`, `Runtime data${runtimeData.length ? ` (${runtimeData.length})` : ''}`)],
              ['datasets', t(`数据集${datasets.length ? `（${datasets.length}）` : ''}`, `Datasets${datasets.length ? ` (${datasets.length})` : ''}`)],
            ] as const
          ).map(([k, label]) => (
            <button
              key={k}
              type="button"
              role="tab"
              aria-selected={tab === k}
              onClick={() => {
                setTab(k);
                setOpen(true);
              }}
              className={cx('text-[14px] font-semibold', tab === k ? 'text-slate-100' : 'text-slate-500 hover:text-slate-300')}
            >
              {label}
            </button>
          ))}
        </div>
        <div className="flex items-center">
          {open && tab === 'logs' && <LogActions />}
          {open && tab === 'data' && (
            <Button className="h-6 px-2 text-[12px]" tone="ghost" onClick={() => void run(() => api().clearRuntimeData())}>
              {t('清空', 'Clear')}
            </Button>
          )}
          <IconButton title={open ? t('收起日志与数据', 'Collapse log and data') : t('展开日志与数据', 'Expand log and data')} aria-expanded={open} onClick={() => setOpen(!open)}>
            <ChevronDown size={15} className={cx(!open && 'rotate-180')} />
          </IconButton>
        </div>
      </div>
      {open && (tab === 'logs' ? <LogView /> : <div className="min-h-0 flex-1 overflow-y-auto">{tab === 'data' ? <DataList /> : <DatasetList />}</div>)}
    </section>
  );
}
