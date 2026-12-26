/**
 * 顶栏的「浏览器」面板：用哪个浏览器、网址、网络、页面大小与显示比例。平时用不着改，收在这里，顶栏只占一行。
 */
import { ChevronDown, Globe, Monitor, ZoomIn } from 'lucide-react';
import { useRef, useState, type ReactNode } from 'react';
import { DEVICE_PRESETS } from '../../shared/devices';
import { t } from '../../shared/i18n';
import { VIEW_ZOOMS, type ViewZoom } from '../../shared/ipc';
import { proxyLabel } from '../../shared/network';
import { followsHeight } from '../../shared/page-fit';
import type { BrowserSettings } from '../../shared/types';
import { useBrowserSettings } from '../lib/use-browser-settings';
import { useStore } from '../store';
import { Popover } from './Layer';
import { NetworkDialog } from './NetworkDialog';
import { Button, cx, Input, NumberInput, Segmented, Select, Toggle } from './ui';

const isResponsive = (s: BrowserSettings) => s.responsive && s.kind === 'builtin';

const Row = ({ label, children }: { label: string; children: ReactNode }) => (
  <div className="flex items-center gap-2">
    <span className="w-16 shrink-0 text-[12.5px] text-slate-400">{label}</span>
    <div className="flex min-w-0 flex-1 items-center gap-1.5">{children}</div>
  </div>
);

export function BrowserMenu({ zoom, setZoom, labelClass }: { zoom: ViewZoom; setZoom(zoom: ViewZoom): void; labelClass: string }) {
  const { update, browser } = useStore();
  const { settings, idle, setBrowser, switchNetwork, openOrNavigate } = useBrowserSettings();
  const [open, setOpen] = useState(false);
  const [networkOpen, setNetworkOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const close = () => setOpen(false);

  const embedded = browser.open && browser.kind === 'builtin';
  /** 内置浏览器实际的显示比例 */
  const actual = embedded && browser.scale ? `${Math.round(browser.scale * 100)}%` : '';
  // 选了固定比例但画面区域放不下，实际被缩小
  const shrunk = embedded && !isResponsive(settings) && typeof zoom === 'number' && (browser.scale ?? 1) < zoom - 0.005;
  const presetKey = `${settings.viewport.width}x${settings.viewport.height}`;
  const [custom, setCustom] = useState(!DEVICE_PRESETS.some((p) => `${p.w}x${p.h}` === presetKey));

  const net = settings.network;
  // 选中的代理已被删除时也显示为直连之外的一项，打开浏览器时会报错
  const activeMissing = !!net.activeProxyId && !net.proxies.some((p) => p.id === net.activeProxyId);
  const exit = browser.network?.exit;
  const exitWhere = exit ? `${exit.country || t('未知地区', 'unknown region')}${exit.timezone ? t(`，${exit.timezone}`, `, ${exit.timezone}`) : ''}` : '';
  const currentNet = browser.network?.proxy
    ? t(`代理「${browser.network.name ?? ''}」${browser.network.proxy}`, `proxy "${browser.network.name ?? ''}" ${browser.network.proxy}`)
    : t('直连', 'direct');
  const networkNow = browser.open
    ? t(`当前浏览器：${currentNet}`, `Current browser: ${currentNet}`) + (exit ? t(`，出口 ${exit.ip}（${exitWhere}）`, `, exit IP ${exit.ip} (${exitWhere})`) : '')
    : '';

  return (
    <div ref={ref}>
      <Button className="px-2" aria-label={t('浏览器设置', 'Browser settings')} aria-expanded={open} title={networkNow || t('用哪个浏览器、网址、网络、页面大小', 'Which browser, URL, network and page size')} onClick={() => setOpen((v) => !v)}>
        <Globe size={14} className={browser.open && browser.network?.proxy ? 'text-green-400' : 'text-slate-400'} />
        <span className={labelClass}>{t('浏览器', 'Browser')}</span>
        <ChevronDown size={12} className="text-slate-500" />
      </Button>
      {open && (
        <Popover anchor={ref} width={440} label={t('浏览器设置', 'Browser settings')} onClose={close} className="space-y-2.5 p-3">
          <Row label={t('浏览器', 'Browser')}>
            <Segmented
              value={settings.kind}
              disabled={!idle}
              onChange={(kind) => void setBrowser({ kind })}
              options={[
                { value: 'builtin', label: t('内置浏览器', 'Built-in browser') },
                { value: 'chrome', label: t('外部 Chrome', 'External Chrome') },
              ]}
            />
          </Row>
          <Row label={t('网址', 'URL')}>
            <Input
              className="font-mono text-[12px]"
              value={settings.url}
              placeholder={t('目标网址，回车打开；支持 {{变量}}', 'Target URL, press Enter to open; supports {{variable}}')}
              onChange={(e) => update((d) => void (d.browser.url = e.target.value))}
              onKeyDown={(e) => {
                if (e.key !== 'Enter') return;
                close();
                void openOrNavigate();
              }}
            />
          </Row>
          <Row label={t('网络', 'Network')}>
            <Select
              aria-label={t('代理或直连', 'Proxy or direct')}
              className="min-w-0 flex-1"
              value={net.activeProxyId}
              title={
                browser.open
                  ? idle
                    ? t('切换后自动重新打开浏览器', 'Reopens the browser automatically after switching')
                    : t('流程运行中：切换后下次打开浏览器时生效', 'A flow is running: takes effect the next time the browser opens')
                  : t('下次打开浏览器时生效', 'Takes effect the next time the browser opens')
              }
              onChange={(e) => void switchNetwork(e.target.value)}
            >
              <option value="">{t('直连', 'Direct')}</option>
              {net.proxies.map((p) => (
                <option key={p.id} value={p.id}>
                  {proxyLabel(p)}
                </option>
              ))}
              {activeMissing && <option value={net.activeProxyId}>{t('（已删除的代理）', '(deleted proxy)')}</option>}
            </Select>
            <Button
              className="px-2.5"
              title={t('管理代理、出口检查、时区与语言', 'Manage proxies, exit check, time zone and language')}
              onClick={() => {
                close();
                setNetworkOpen(true);
              }}
            >
              {t('网络设置', 'Network settings')}
            </Button>
          </Row>
          {networkNow && <p className="pl-[72px] text-[12px] text-slate-500 select-text">{networkNow}</p>}
          <Row label={t('页面', 'Page')}>
            <Segmented
              value={settings.pageMode}
              disabled={!idle}
              onChange={(pageMode) => void setBrowser({ pageMode })}
              options={[
                { value: 'h5', label: t('H5 模式', 'H5 mode') },
                { value: 'web', label: t('标准 Web', 'Standard web') },
              ]}
            />
          </Row>
          <Row label={t('机型', 'Device')}>
            <div className="relative min-w-0 flex-1">
              <Monitor size={14} className="pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2 text-slate-400" />
              <Select
                aria-label={t('视口尺寸', 'Viewport size')}
                className="pl-8"
                disabled={!idle}
                value={isResponsive(settings) ? 'responsive' : custom ? 'custom' : presetKey}
                onChange={(e) => {
                  const v = e.target.value;
                  if (v === 'responsive') return void setBrowser({ responsive: true });
                  if (v === 'custom') {
                    setCustom(true);
                    return void setBrowser({ responsive: false });
                  }
                  setCustom(false);
                  const [width, height] = v.split('x').map(Number) as [number, number];
                  void setBrowser({ responsive: false, viewport: { width, height } });
                }}
              >
                <option value="responsive" disabled={settings.kind !== 'builtin'}>
                  {t('自适应（填满画面区域）', 'Responsive (fill the page area)')}
                  {settings.kind !== 'builtin' ? t('·仅内置浏览器', ' · built-in browser only') : ''}
                </option>
                {DEVICE_PRESETS.map((p) => (
                  <option key={`${p.w}x${p.h}`} value={`${p.w}x${p.h}`}>
                    {p.label()} · {p.w}×{p.h}
                  </option>
                ))}
                <option value="custom">{t('自定义分辨率…', 'Custom size…')}</option>
              </Select>
            </div>
            {isResponsive(settings) && browser.viewport && embedded && (
              <span className="font-mono text-[12px] whitespace-nowrap text-slate-500">
                {browser.viewport.width} × {browser.viewport.height}
              </span>
            )}
            {custom && !isResponsive(settings) && (
              <>
                <NumberInput className="w-16" min={200} value={settings.viewport.width} onValue={(width) => width >= 1 && update((d) => void (d.browser.viewport.width = Math.round(width)))} />
                <span className="text-slate-500">×</span>
                <NumberInput className="w-16" min={200} value={settings.viewport.height} onValue={(height) => height >= 1 && update((d) => void (d.browser.viewport.height = Math.round(height)))} />
              </>
            )}
          </Row>
          {settings.kind === 'builtin' && !isResponsive(settings) && (
            <Row label={t('显示比例', 'Zoom')}>
              <div
                className="relative w-[140px]"
                title={
                  t(
                    '显示比例只影响画面区域里页面的显示大小，不影响页面本身（本机偏好，不存入方案）',
                    'Zoom only changes how large the page appears in the page area, not the page itself (a local preference, not saved in the scheme)',
                  ) + (shrunk ? t('\n画面区域放不下所选比例，实际已缩小', '\nThe page area is too small for this zoom, so it is scaled down') : '')
                }
              >
                <ZoomIn size={14} className="pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2 text-slate-400" />
                <Select
                  aria-label={t('显示比例', 'Zoom')}
                  className={cx('pl-8', shrunk && 'text-amber-300')}
                  value={String(zoom)}
                  onChange={(e) => setZoom(e.target.value === 'fit' ? 'fit' : Number(e.target.value))}
                >
                  <option value="fit">{zoom === 'fit' && actual ? t(`适应${actual}`, `Fit ${actual}`) : t('适应', 'Fit')}</option>
                  {VIEW_ZOOMS.map((z) => (
                    <option key={z} value={String(z)}>
                      {Math.round(z * 100)}%{zoom === z && shrunk && actual ? ` → ${actual}` : ''}
                    </option>
                  ))}
                </Select>
              </div>
            </Row>
          )}
          {settings.pageMode === 'h5' && settings.kind === 'builtin' && !isResponsive(settings) && (
            <label
              className="flex items-center gap-2 text-[12.5px] text-slate-300"
              title={t(
                '开着：页面高度跟着窗口走，按 100% 显示，最高到机型的高度；流程运行中高度不变。关掉：页面按机型的完整高度，窗口放不下时整体缩小显示',
                'On: the page height follows the window and shows at 100%, up to the device height; it stays fixed while a flow runs. Off: the page keeps the full device height and is scaled down when the window is too short',
              )}
            >
              <span className="flex-1">
                {t('页面高度跟着窗口走，不缩小', 'Page height follows the window, no shrinking')}
                {embedded && browser.viewport && followsHeight(settings) && <span className="ml-2 font-mono text-slate-500">{`${browser.viewport.width}×${browser.viewport.height}`}</span>}
              </span>
              <Toggle color="blue" checked={settings.fitHeight} disabled={!idle} label={t('页面高度跟着窗口走', 'Page height follows the window')} onChange={(fitHeight) => void setBrowser({ fitHeight })} />
            </label>
          )}
        </Popover>
      )}
      {networkOpen && <NetworkDialog onClose={() => setNetworkOpen(false)} />}
    </div>
  );
}
