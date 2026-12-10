/**
 * 中央视口：内置浏览器的页面由主进程以原生视图叠放在 #view-slot 区域内；这里负责上报区域（Canvas 信息、缩放与采集提示在顶栏）。
 */
import { AppWindow, Globe } from 'lucide-react';
import { useEffect, useRef } from 'react';
import { api } from '../lib/api';
import { useStore } from '../store';
import { Button } from './ui';

export function Viewport() {
  const { browser, run, flush } = useStore();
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

  const embedded = browser.open && browser.kind === 'builtin';

  return (
    <main className="relative flex min-w-0 flex-1 flex-col bg-[#0a0d14]">
      <div ref={slot} id="view-slot" className="relative m-4 min-h-0 flex-1">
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
