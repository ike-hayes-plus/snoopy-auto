/**
 * 中央视口：内置浏览器的页面由主进程以原生视图叠放在 #view-slot 区域内；这里负责上报区域、显示 Canvas 信息与采集提示。
 */
import { AppWindow, Globe, X } from 'lucide-react';
import { useEffect, useRef } from 'react';
import { api } from '../lib/api';
import { useStore } from '../store';
import { Button } from './ui';

const PICK_HINT = {
  newDom: '取色器：在页面中点击要采集的元素',
  dom: '取色器：点击元素以重新采集选择器',
  newRegion: '画框采集：在 canvas 上按住拖拽画出区域',
  canvasHost: '点选：点击作为宿主的 canvas',
};

export function Viewport() {
  const { config, browser, statuses, pick, cancelPick, run, flush } = useStore();
  const slot = useRef<HTMLDivElement>(null);

  // 上报中央区域位置，主进程据此等比缩放放置页面
  useEffect(() => {
    const el = slot.current;
    if (!el) return;
    const report = () => {
      const r = el.getBoundingClientRect();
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

  const readyRegion = config.canvasRegions.find((r) => statuses[r.id] === 'ready');
  const hasVisibleMarker = config.showMarkers && Object.values(statuses).includes('ready');
  const embedded = browser.open && browser.kind === 'builtin';

  return (
    <main className="relative flex min-w-0 flex-1 flex-col bg-[#0a0d14]">
      <div className="flex h-12 shrink-0 items-center justify-center px-4">
        {pick ? (
          <div className="flex items-center gap-3 rounded-md border border-amber-500/50 bg-amber-500/10 px-3 py-1.5 text-[13px] text-amber-200">
            {PICK_HINT[pick.kind]}，Esc 取消
            <Button className="h-6 px-2" tone="ghost" onClick={() => void cancelPick()}>
              <X size={13} />
              取消
            </Button>
          </div>
        ) : (
          <div className="flex items-center gap-3 rounded-md border border-line bg-panel px-3 py-1.5 text-[12px] text-slate-400">
            <span>
              当前 Canvas 元素：<b className="font-mono font-medium text-slate-200">{readyRegion?.canvasSelector ?? '—'}</b>
            </span>
            <span className="h-3 w-px bg-line" />
            <span>
              缩放：<b className="font-medium text-slate-200">{browser.scale ? `${Math.round(browser.scale * 100)}%` : '—'}</b>
            </span>
            <span className="h-3 w-px bg-line" />
            <span>
              标记框：
              <b className="font-medium text-slate-200">{!config.showMarkers ? '已关闭' : hasVisibleMarker ? '可见' : '等待就绪'}</b>
            </span>
          </div>
        )}
      </div>

      <div ref={slot} id="view-slot" className="relative mx-4 mb-4 min-h-0 flex-1">
        {!embedded && (
          <div className="absolute inset-0 grid place-items-center rounded-lg border border-dashed border-line">
            <div className="text-center">
              {browser.open ? (
                <>
                  <AppWindow size={36} className="mx-auto mb-3 text-slate-600" />
                  <p className="mb-1 text-slate-300">页面显示在外部 Chrome 窗口中</p>
                  <p className="text-[12px] text-slate-500">采集、画框请在 Chrome 窗口里操作；当前页：{browser.url}</p>
                </>
              ) : (
                <>
                  <Globe size={36} className="mx-auto mb-3 text-slate-600" />
                  <p className="mb-3 text-slate-400">浏览器未打开</p>
                  <Button
                    tone="primary"
                    onClick={() =>
                      void run(async () => {
                        await flush();
                        await api().openBrowser();
                      })
                    }
                  >
                    打开浏览器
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
