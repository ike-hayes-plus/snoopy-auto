/**
 * 画面区域（最左边）：内置浏览器的页面由主进程以原生视图叠放在 #view-slot 区域内；这里负责上报区域（显示比例、采集提示在顶栏）。
 * 加载时的进度条画在区域上方的边距里（原生视图盖在区域上，界面元素画不到它上面），文字在顶栏的状态里。
 * 视口大小固定时只占页面显示出来的宽度，其余都给右边的内容；切换运行页、配置页，调整两列宽度，都不影响它。
 * 用外部 Chrome 时页面在它自己的窗口里，这里不显示（hidden）。
 * 收起（folded）时把地方让给右边两列：页面照常运行，这里保持原来的大小、只是不占地方，免得页面重新排版后点错位置。
 */
import { Globe, LoaderCircle } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { api } from '../lib/api';
import { useStore } from '../store';
import { Button, cx } from './ui';
import { t } from '../../shared/i18n';
import type { ViewZoom } from '../../shared/ipc';
import { fitPage } from '../../shared/page-fit';

/** 页面四周的边距（#view-slot 的 m-1）：窗口的大小都给页面 */
const MARGIN = 4;

export function Viewport({ zoom, hidden, folded }: { zoom: ViewZoom; hidden: boolean; folded: boolean }) {
  const { config, browser, runner, run, flush } = useStore();
  const slot = useRef<HTMLDivElement>(null);
  const [height, setHeight] = useState(0);
  /** 自适应时展开着有多宽，收起后照它留着 */
  const [wide, setWide] = useState(0);

  // 上报画面区域位置，主进程据此等比缩放放置页面
  useEffect(() => {
    const el = slot.current;
    if (!el) return;
    const report = () => {
      const r = el.getBoundingClientRect();
      setHeight(r.height);
      if (r.width > 0 && r.height > 0) api().setViewArea({ x: r.left, y: r.top, width: r.width, height: r.height, folded });
      if (r.width > 0 && !folded) setWide(r.width + MARGIN * 2);
    };
    report();
    const ro = new ResizeObserver(report);
    ro.observe(el);
    window.addEventListener('resize', report);
    return () => {
      ro.disconnect();
      window.removeEventListener('resize', report);
    };
  }, [folded]);

  const embedded = browser.open && browser.kind === 'builtin';

  const { responsive, viewport } = config.browser;
  // 按页面显示出来的宽度留位置：高度放不下时会等比缩小
  const pageWidth = responsive ? null : Math.ceil(viewport.width * fitPage(config.browser, { width: Infinity, height: height || Infinity }, zoom, runner.status === 'idle' ? undefined : browser.viewport).scale);

  const flex = pageWidth === null ? '1 1 0' : `0 1 ${pageWidth + MARGIN * 2}px`;
  // 启动时就是收起的，还不知道自适应有多宽：先按窗口的一半
  const width = pageWidth === null ? wide || '50%' : pageWidth + MARGIN * 2;

  return (
    <main className={cx('min-w-0 flex-col bg-[#0a0d14]', hidden ? 'hidden' : 'flex', folded ? 'invisible absolute inset-y-0 right-full' : 'relative')} style={folded ? { width } : { flex }}>
      {browser.loading && (
        <div className="pointer-events-none absolute inset-x-1 top-px h-[2px] overflow-hidden rounded-full bg-blue-500/15">
          <div className="h-full w-1/4 animate-loading-bar rounded-full bg-blue-400" />
        </div>
      )}
      <div ref={slot} id="view-slot" className="relative m-1 min-h-0 flex-1">
        {!embedded && (
          <div className="absolute inset-0 grid place-items-center rounded-lg border border-dashed border-line">
            <div className="text-center">
              {browser.loading ? (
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
