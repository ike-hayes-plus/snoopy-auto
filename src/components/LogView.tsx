/** 执行日志：停在最新，往上翻时不动 */
import { memo, useLayoutEffect, useRef, useState } from 'react';
import { t } from '../../shared/i18n';
import { api } from '../lib/api';
import { clearLogs, useLogs, type UiLog } from '../lib/log-store';
import { time } from '../lib/time';
import { useStore } from '../store';
import { Button, cx } from './ui';

export function LogView() {
  const logs = useLogs();
  const box = useRef<HTMLDivElement>(null);
  // 停在最新：往上翻时关掉，翻回底部、清空或点「回到最新」再打开
  const [follow, setFollow] = useState(true);
  if (!follow && !logs.length) setFollow(true);
  // 必须在绘制前滚好：晚一步的话，上一次滚动的 scroll 事件会看到新日志已经加上、还没滚到底，误当成用户往上翻
  useLayoutEffect(() => {
    const el = box.current;
    if (!el || !follow) return;
    const toEnd = () => {
      el.scrollTop = el.scrollHeight;
    };
    toEnd();
    const resize = new ResizeObserver(toEnd); // 栏变宽变窄，日志重新折行
    resize.observe(el);
    return () => resize.disconnect();
  }, [logs, follow]);
  return (
    <div className="relative min-h-0 flex-1">
      <div
        ref={box}
        role="log"
        onScroll={(e) => {
          const el = e.currentTarget;
          setFollow(el.scrollHeight - el.scrollTop - el.clientHeight < 24);
        }}
        // 停在最新时不要浏览器的滚动锚定：旧日志到上限被删掉时它会往回滚；往上翻着看时留着，内容不跳
        style={{ overflowAnchor: follow ? 'none' : 'auto' }}
        className="h-full overflow-y-auto px-4 pb-3 font-mono text-[12px] leading-[1.7] select-text"
      >
        {logs.length === 0 && <p className="text-slate-600">{t('暂无日志', 'No logs yet')}</p>}
        {logs.map((l) => (
          <LogRow key={l.id} log={l} />
        ))}
      </div>
      {!follow && (
        <Button className="absolute right-4 bottom-2 h-6 px-2 text-[12px] shadow-lg" onClick={() => setFollow(true)}>
          {t('回到最新 ↓', 'Jump to latest ↓')}
        </Button>
      )}
    </div>
  );
}

/** 日志标题右边的按钮：打开日志目录、清空 */
export function LogActions() {
  const { run } = useStore();
  return (
    <>
      <Button className="h-6 px-2 text-[12px]" tone="ghost" title={t('打开日志目录（按天保存，保留 14 天，总共不超过 200MB）', 'Open the log folder (one file per day, kept for 14 days, 200 MB at most in total)')} onClick={() => void run(() => api().openLogDir())}>
        {t('日志文件', 'Log files')}
      </Button>
      <Button className="h-6 px-2 text-[12px]" tone="ghost" onClick={clearLogs}>
        {t('清空', 'Clear')}
      </Button>
    </>
  );
}

/** 单条日志；memo 后新日志到来时旧条目不重渲染 */
const LogRow = memo(function LogRow({ log: l }: { log: UiLog }) {
  return (
    <div className={cx('break-all whitespace-pre-wrap', { debug: 'text-slate-500', info: 'text-slate-300', warn: 'text-amber-300', error: 'text-red-400' }[l.level])}>
      <span className="text-slate-500">[{time(l.time)}]</span> {l.message}
      {l.file && (
        <button type="button" className="ml-1.5 text-blue-400 hover:underline" onClick={() => void api().showFile(l.file!).catch(() => undefined)}>
          {t('查看', 'View')}
        </button>
      )}
    </div>
  );
});
