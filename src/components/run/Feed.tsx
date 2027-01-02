/** 动态：日志里关键的那些（决策、结果、进出、警告、错误），最新的在最上面；收起后只留最新一条。完整日志在配置页 */
import { ChevronDown } from 'lucide-react';
import { memo, useMemo, useRef, useState } from 'react';
import { t } from '../../../shared/i18n';
import { splitGains } from '../../../shared/panel';
import { api } from '../../lib/api';
import { clearLogs, useLogs, type UiLog } from '../../lib/log-store';
import { time } from '../../lib/time';
import { useOpen } from '../../lib/use-open';
import { useStore } from '../../store';
import { Button, cx, IconButton } from '../ui';
import { Card } from './Card';

/** 只画最近这么多条，更早的看完整日志 */
const MAX_ROWS = 200;

export function Feed() {
  const { setPage } = useStore();
  const logs = useLogs();
  const [open, setOpen] = useOpen('feedOpen');
  const box = useRef<HTMLDivElement>(null);
  /** 往下翻着看旧的：新动态来了也停在原处 */
  const [away, setAway] = useState(false);
  const rows = useMemo(() => logs.filter((l) => l.brief !== null).slice(-MAX_ROWS).reverse(), [logs]);
  return (
    <Card
      title={t('动态', 'Activity')}
      className={cx('m-3 mt-0 flex shrink-0 flex-col', open && 'h-[32%] min-h-40')}
      aside={
        <div className="flex items-center gap-1">
          <button type="button" className="cursor-pointer text-blue-300 hover:underline" onClick={() => setPage('config')}>
            {t('完整日志和数据', 'Full log and data')}
          </button>
          <button type="button" className="cursor-pointer px-1 text-blue-300 hover:underline disabled:cursor-default disabled:text-slate-600 disabled:no-underline" disabled={!logs.length} title={t('清空这里和配置页的日志，日志文件不删', 'Clear the log here and on the configuration page; log files are kept')} onClick={() => (clearLogs(), setAway(false))}>
            {t('清空', 'Clear')}
          </button>
          <IconButton className="size-6" title={open ? t('收起动态', 'Collapse activity') : t('展开动态', 'Expand activity')} aria-expanded={open} onClick={() => (setOpen(!open), setAway(false))}>
            <ChevronDown size={15} className={cx(!open && 'rotate-180')} />
          </IconButton>
        </div>
      }
    >
      {!open && rows[0] && <p className={cx('truncate font-mono text-[12px]', TONE[rows[0].level])}>{rows[0].brief ?? rows[0].message}</p>}
      {open && (
        <div className="relative min-h-0 flex-1">
          <div ref={box} role="log" onScroll={(e) => setAway(e.currentTarget.scrollTop > 24)} className="h-full overflow-y-auto font-mono text-[12px] leading-[1.75] select-text">
            {rows.length ? rows.map((l) => <Row key={l.id} log={l} />) : <p className="text-slate-600">{t('还没有动态', 'Nothing yet')}</p>}
          </div>
          {away && (
            <Button className="absolute top-0 right-3 h-6 px-2 text-[12px] shadow-lg" onClick={() => box.current?.scrollTo({ top: 0 })}>
              {t('回到最新 ↑', 'Jump to latest ↑')}
            </Button>
          )}
        </div>
      )}
    </Card>
  );
}

const TONE = { debug: 'text-slate-500', info: 'text-slate-200', warn: 'text-amber-300', error: 'text-red-400' };

const Row = memo(function Row({ log: l }: { log: UiLog }) {
  const text = l.brief ?? l.message;
  return (
    <div className={cx('flex gap-2', TONE[l.level])}>
      <span className="shrink-0 text-slate-500">{time(l.time)}</span>
      <span className="min-w-0 break-words whitespace-pre-wrap">
        {l.level === 'info' ? splitGains(text).map((p, i) => <span key={i} className={cx(p.gain > 0 && 'text-green-400', p.gain < 0 && 'text-red-400')}>{p.text}</span>) : text}
        {l.file && (
          <button type="button" className="ml-1.5 text-blue-400 hover:underline" onClick={() => void api().showFile(l.file!).catch(() => undefined)}>
            {t('查看', 'View')}
          </button>
        )}
      </span>
    </div>
  );
});
