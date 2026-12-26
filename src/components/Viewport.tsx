/**
 * 中央视口：内置浏览器的页面由主进程以原生视图叠放在 #view-slot 区域内；这里负责上报区域（缩放与采集提示在顶栏）。
 * 加载提示（启动浏览器、检查出口、加载页面）画在区域上方的边距里：原生视图盖在区域上，界面元素画不到它上面。
 * 视口大小固定时中间只占页面显示出来的宽度，窗口多出来的宽度先给两侧面板，面板到了最大宽度才留在页面两边。
 * 两侧面板的宽度可以拖分隔条调整（见 lib/side-widths），页面显示的宽度不受影响。
 */
import { AppWindow, Globe, LoaderCircle } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { api } from '../lib/api';
import { usePageSnapshot } from '../lib/hide-page';
import { useStore } from '../store';
import type { Widths } from '../lib/side-widths';
import { Divider } from './Divider';
import { Button } from './ui';
import { t } from '../../shared/i18n';
import type { ViewZoom } from '../../shared/ipc';

/** 页面四周的边距（#view-slot 的 m-4） */
const MARGIN = 16;

export function Viewport({ zoom, widths, onWidths }: { zoom: ViewZoom; widths: Widths | null; onWidths(w: Widths | null): void }) {
  const { config, browser, run, flush } = useStore();
  const snapshot = usePageSnapshot();
  const slot = useRef<HTMLDivElement>(null);
  const [height, setHeight] = useState(0);

  // 上报中央区域位置，主进程据此等比缩放放置页面
  useEffect(() => {
    const el = slot.current;
    if (!el) return;
    const report = () => {
      const r = el.getBoundingClientRect();
      setHeight(r.height);
      if (r.width > 0 && r.height > 0) api().setViewArea({ x: r.left, y: r.top, width: r.width, height: r.height });
    };
    report();
    const ro = new ResizeObserver(report);
    ro.observe(el);
    window.addEventListener('resize', report);
    return () => {
      ro.disconnect();
      window.removeEventListener('resize', report);
    };
  }, []);

  // 拖分隔条时中间区域只挪位置、大小不变，ResizeObserver 不会触发
  useEffect(() => {
    const r = slot.current?.getBoundingClientRect();
    if (r && r.width > 0 && r.height > 0) api().setViewArea({ x: r.left, y: r.top, width: r.width, height: r.height });
  }, [widths]);

  const embedded = browser.open && browser.kind === 'builtin';

  const { responsive, kind, viewport } = config.browser;
  // 高度放不下时主进程会把页面等比缩小，这里按缩小后的宽度留位置
  const pageWidth = kind === 'builtin' && !responsive ? Math.ceil(viewport.width * Math.min(zoom === 'fit' ? 1 : zoom, height ? height / viewport.height : 1)) : null;

  return (
    <main className="relative flex min-w-0 flex-col bg-[#0a0d14]" style={{ flex: pageWidth === null ? '100000 1 0' : `1 1 ${pageWidth + MARGIN * 2}px` }}>
      <Divider side="left" fixed={pageWidth !== null} onChange={onWidths} />
      <Divider side="right" fixed={pageWidth !== null} onChange={onWidths} />
      {browser.loading && (
        <div role="status" aria-label={t('加载中', 'Loading')} className="pointer-events-none absolute inset-x-4 top-0 h-4">
          <div className="absolute inset-x-0 top-0 h-[2px] overflow-hidden rounded-full bg-blue-500/15">
            <div className="h-full w-1/4 animate-loading-bar rounded-full bg-blue-400" />
          </div>
          <span className="absolute top-[3px] left-0 max-w-full truncate text-[11px] leading-[12px] text-slate-400">{browser.loading}</span>
        </div>
      )}
      <div ref={slot} id="view-slot" className="relative m-4 min-h-0 flex-1">
        {embedded && snapshot && (
          <img alt={t('页面画面（暂停显示）', 'Page snapshot')} src={snapshot.image} className="pointer-events-none fixed" style={{ left: snapshot.x, top: snapshot.y, width: snapshot.width, height: snapshot.height }} />
        )}
        {!embedded && (
          <div className="absolute inset-0 grid place-items-center rounded-lg border border-dashed border-line">
            <div className="text-center">
              {browser.open ? (
                <>
                  <AppWindow size={36} className="mx-auto mb-3 text-slate-600" />
                  <p className="mb-1 text-slate-300">{t('页面显示在外部 Chrome 窗口中', 'The page is shown in the external Chrome window')}</p>
                  <p className="text-[12px] text-slate-500">{t(`采集、画框请在 Chrome 窗口里操作；当前页：${browser.url}`, `Pick and draw regions in the Chrome window. Current page: ${browser.url}`)}</p>
                </>
              ) : browser.loading ? (
                <>
                  <LoaderCircle size={36} className="mx-auto mb-3 animate-spin text-blue-400" />
                  <p className="text-slate-300">{browser.loading}</p>
                </>
              ) : (
                <>
                  <Globe size={36} className="mx-auto mb-3 text-slate-600" />
                  <p className="mb-3 text-slate-400">{t('浏览器未打开', 'Browser is not open')}</p>
                  <Button
                    tone="primary"
                    onClick={() =>
                      void run(async () => {
                        await flush();
                        await api().openBrowser();
                      })
                    }
                  >
                    {t('打开浏览器', 'Open browser')}
                  </Button>
                </>
              )}
            </div>
          </div>
        )}
      </div>
    </main>
  );
}
