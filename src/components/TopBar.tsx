/**
 * 顶部栏：浏览器 / H5 / 分辨率 / 网址 / 开关 / 运行控制与状态。
 */
import { ArrowLeft, BookOpen, ChartLine, Eraser, Eye, Fingerprint, UserRound, FileCode2, FolderOpen, Globe, Languages, Layers, Monitor, Pause, Play, Power, ScanSearch, ShieldCheck, Square, StepForward, X, ZoomIn } from 'lucide-react';
import { useEffect, useState } from 'react';
import { lang, t } from '../../shared/i18n';
import { DEVICE_PRESETS } from '../../shared/devices';
import { VIEW_ZOOMS, type ViewZoom } from '../../shared/ipc';
import type { BrowserSettings } from '../../shared/types';
import { researchOf } from '../../shared/packs';
import { proxyLabel } from '../../shared/network';
import { resolveAccount } from '../../shared/variables';
import { api } from '../lib/api';
import { IssuesButton, PackBadge } from './packs-ui';
import { useStore, type PickTarget } from '../store';
import { GlossaryDialog } from './GlossaryDialog';
import { NetworkDialog } from './NetworkDialog';
import { MoreMenu } from './MoreMenu';
import { UpdateNotice, updateMenuItems, useUpdateState } from './Update';
import { Button, cx, IconButton, Input, NumberInput, Segmented, Select, Toggle } from './ui';

function pickHint(): Record<Exclude<PickTarget['kind'], 'record'>, string> {
  return {
    newDom: t('取色器：在页面中点击要采集的元素', 'Picker: click the element to pick on the page'),
    dom: t('取色器：点击元素以重新采集选择器', 'Picker: click an element to re-pick its selector'),
    newRegion: t('画框采集：在 canvas 上按住拖拽画出区域', 'Draw to pick: drag on the canvas to draw a region'),
    canvasHost: t('点选：点击作为宿主的 canvas', 'Select: click the host canvas'),
  };
}

const autoCloseHint = () =>
  t(
    '识别到“弹窗关闭”规则中的弹窗即自动关闭；测试目标本身是弹窗时请关闭，或在步骤中单独设置',
    'Popups matching the popup rules are closed automatically. Turn this off when the test target itself is a popup, or set it per step',
  );
const isResponsive = (s: BrowserSettings) => s.responsive && s.kind === 'builtin';

export function TopBar({ zoom, setZoom }: { zoom: ViewZoom; setZoom(zoom: ViewZoom): void }) {
  const store = useStore();
  const { config, update, flush, setObserve, browser, runner, run, saveError, statuses, pick, cancelPick } = store;
  const updateState = useUpdateState();
  const hasVisibleMarker = Object.values(statuses).includes('ready');
  const markerNote = config.showMarkers ? (hasVisibleMarker ? t('可见', 'visible') : t('等待就绪', 'waiting until ready')) : undefined;
  const embedded = browser.open && browser.kind === 'builtin';
  // 选了固定比例但中央区域放不下，实际被缩小
  const shrunk = embedded && !isResponsive(config.browser) && typeof zoom === 'number' && (browser.scale ?? 1) < zoom - 0.005;
  const settings = config.browser;
  /** 内置浏览器实际的显示比例 */
  const actual = embedded && browser.scale ? `${Math.round(browser.scale * 100)}%` : '';
  const activeFlow = store.view.flows.find((f) => f.id === config.activeFlowId) ?? store.view.flows[0];
  const idle = runner.status === 'idle';
  const presetKey = `${settings.viewport.width}x${settings.viewport.height}`;
  const isPreset = DEVICE_PRESETS.some((p) => `${p.w}x${p.h}` === presetKey);
  const [custom, setCustom] = useState(!isPreset);
  const [networkOpen, setNetworkOpen] = useState(false);
  const [glossaryOpen, setGlossaryOpen] = useState(false);
  const exit = browser.network?.exit;
  const net = settings.network;
  // 选中的代理已被删除时也显示为直连之外的一项，打开浏览器时会报错
  const activeMissing = !!net.activeProxyId && !net.proxies.some((p) => p.id === net.activeProxyId);

  /** 切换代理或直连：空闲且浏览器开着时按新设置重开（会先检查出口），运行中则下次打开时生效 */
  const switchNetwork = async (id: string) => {
    update((d) => void (d.browser.network.activeProxyId = id));
    await flush();
    if (browser.open && idle) await run(() => api().openBrowser());
  };
  // 浏览器开着时显示会话实际所属的账号（打开时还没有账号则为空）
  const currentAccountId = browser.open ? (browser.accountId ?? '') : (resolveAccount(config.accounts, config.activeAccountId)?.id ?? '');

  /** 修改浏览器设置；需要重开的情况（换浏览器、开关反检测、外部 Chrome 改视口）自动重开 */
  const setBrowser = async (patch: Partial<BrowserSettings>) => {
    update((d) => void Object.assign(d.browser, patch));
    await flush();
    const reopen = browser.open && idle && ('kind' in patch || 'antiDetect' in patch || settings.kind === 'chrome');
    if (reopen) await run(() => api().openBrowser());
  };

  const openOrNavigate = async () => {
    await flush();
    if (browser.open) await run(() => api().navigate(settings.url));
    else await run(() => api().openBrowser());
  };

  const runFlow = async () => {
    if (!activeFlow) return store.log('warn', t('请先在右侧新建流程', 'Create a flow on the right first'));
    await flush();
    if (!browser.open) await run(() => api().openBrowser());
    await run(() => api().runFlow(store.runtimeId(activeFlow.id)));
  };

  const step = async () => {
    if (!activeFlow) return;
    await flush();
    await run(() => api().step(store.runtimeId(activeFlow.id)));
  };

  const statusText = {
    idle: t('就绪', 'Ready'),
    running: t('运行中', 'Running'),
    // 失败暂停策略会带上失败原因
    paused: runner.error ? t('等待人工处理', 'Waiting for manual action') : t('已暂停', 'Paused'),
    stopping: t('正在停止', 'Stopping'),
  }[runner.status];
  // 各层流程的轮次（只跑一轮的层不显示）：（第 3 轮 › 子流程第 12 轮）
  const rounds = runner.status === 'idle' ? [] : runner.stack.filter((f) => f.iteration > 0 && f.totalIterations !== 1);
  const roundOf = (f: (typeof rounds)[number]) => {
    const n = `${f.iteration}${f.totalIterations ? `/${f.totalIterations}` : ''}`;
    return runner.stack.indexOf(f) > 0 ? t(`子流程第 ${n} 轮`, `sub-flow round ${n}`) : t(`第 ${n} 轮`, `round ${n}`);
  };
  const roundList = rounds.map(roundOf).join(' › ');
  const round = rounds.length ? t(`（${roundList}）`, ` (${roundList})`) : '';
  // 网络按钮的提示：浏览器开着时带上当前代理与出口
  const exitWhere = exit ? `${exit.country || t('未知地区', 'unknown region')}${exit.timezone ? t(`，${exit.timezone}`, `, ${exit.timezone}`) : ''}` : '';
  const currentNet = browser.network?.proxy
    ? t(`代理「${browser.network.name ?? ''}」${browser.network.proxy}`, `proxy "${browser.network.name ?? ''}" ${browser.network.proxy}`)
    : t('直连', 'direct');
  const packUpdates = store.packs.some((p) => p.updates);
  const networkNow = browser.open
    ? t(`\n当前浏览器：${currentNet}`, `\nCurrent browser: ${currentNet}`) + (exit ? t(`，出口 ${exit.ip}（${exitWhere}）`, `, exit IP ${exit.ip} (${exitWhere})`) : '')
    : '';

  return (
    <header className="shrink-0 border-b border-line bg-panel px-4 pt-3 pb-2.5">
      {/* 窗口较窄时运行按钮换到下一行，网址框保留可用宽度 */}
      <div className="flex flex-wrap items-center gap-x-2 gap-y-2">
        <Segmented
          value={settings.kind}
          disabled={!idle}
          onChange={(kind) => void setBrowser({ kind })}
          options={[
            { value: 'builtin', label: t('内置浏览器', 'Built-in browser') },
            { value: 'chrome', label: t('外部 Chrome', 'External Chrome') },
          ]}
        />
        <Segmented
          value={settings.pageMode}
          disabled={!idle}
          onChange={(pageMode) => void setBrowser({ pageMode })}
          options={[
            { value: 'h5', label: t('H5 模式', 'H5 mode') },
            { value: 'web', label: t('标准 Web', 'Standard web') },
          ]}
        />
        <div className="flex items-center gap-1.5">
          <div className="relative">
            <Monitor size={14} className="pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2 text-slate-400" />
            <Select
              aria-label={t('视口尺寸', 'Viewport size')}
              className="w-[224px] pl-8"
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
                {t('自适应（填满中央区域）', 'Responsive (fill the center area)')}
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
          {!isResponsive(settings) && (
            <div className="relative" title={
                t(
                  '显示比例只影响中央区域里页面的显示大小，不影响页面本身（本机偏好，不存入方案）',
                  'Zoom only changes how large the page appears in the center area, not the page itself (a local preference, not saved in the scheme)',
                ) + (shrunk ? t('\n中央区域放不下所选比例，实际已缩小', '\nThe center area is too small for this zoom, so it is scaled down') : '')
              }>
              <ZoomIn size={14} className="pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2 text-slate-400" />
              <Select
                aria-label={t('显示比例', 'Zoom')}
                className={cx('w-[128px] pl-8', shrunk && 'text-amber-300')}
                disabled={settings.kind !== 'builtin'}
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
          )}
        </div>
        <div className="relative min-w-[200px] flex-1">
          {embedded && (
            <IconButton className="absolute top-0.5 left-0.5" title={t('返回上一页', 'Go back')} disabled={!idle || !browser.canGoBack} onClick={() => void run(() => api().goBack())}>
              <ArrowLeft size={15} />
            </IconButton>
          )}
          <Input
            className={cx('font-mono text-[12px]', embedded && 'pl-8')}
            value={settings.url}
            placeholder={t('目标网址，回车打开；支持 {{变量}}', 'Target URL, press Enter to open; supports {{variable}}')}
            onChange={(e) => update((d) => void (d.browser.url = e.target.value))}
            onKeyDown={(e) => e.key === 'Enter' && void openOrNavigate()}
          />
        </div>
        <Button
          title={browser.open ? t('关闭浏览器', 'Close browser') : t('打开浏览器', 'Open browser')}
          disabled={!idle}
          onClick={() => void run(() => (browser.open ? api().closeBrowser() : openOrNavigate()))}
        >
          <Power size={14} className={browser.open ? 'text-green-400' : ''} />
          {browser.open ? t('关闭', 'Close') : t('打开', 'Open')}
        </Button>
        <Button tone="success" disabled={!idle || !activeFlow} onClick={() => void runFlow()}>
          <Play size={14} fill="currentColor" />
          {t('运行流程', 'Run flow')}
        </Button>
        {runner.status === 'paused' ? (
          <Button tone="primary" onClick={() => void run(() => api().resume())}>
            <Play size={14} />
            {t('继续', 'Resume')}
          </Button>
        ) : (
          <Button disabled={runner.status !== 'running'} onClick={() => void run(() => api().pause())}>
            <Pause size={14} />
            {t('暂停', 'Pause')}
          </Button>
        )}
        <Button disabled={!activeFlow || !browser.open || !(idle || runner.status === 'paused')} onClick={() => void step()}>
          <StepForward size={14} />
          {t('单步', 'Step')}
        </Button>
        <Button tone="danger" disabled={idle} onClick={() => void run(() => api().stop())}>
          <Square size={12} fill="currentColor" />
          {t('停止', 'Stop')}
        </Button>
      </div>

      <div className="mt-2.5 flex flex-wrap items-center gap-x-4 gap-y-2 text-[13px] whitespace-nowrap">
        <div className="flex items-center gap-1.5">
          <FolderOpen size={14} className="text-slate-400" />
          <Select
            aria-label={t('当前方案', 'Current scheme')}
            className="h-7 w-[168px] py-0"
            value={store.workspace.activeId}
            disabled={!idle || !!store.editingPack}
            title={idle ? t('切换方案', 'Switch scheme') : t('流程运行中，不能切换方案', "A flow is running; can't switch schemes")}
            onChange={(e) => {
              const id = e.target.value;
              void store.applyScheme(() => api().switchScheme(id));
            }}
          >
            {store.workspace.schemes.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </Select>
          <Button className="h-7 px-2" title={packUpdates ? t('有包可以更新', 'Pack updates available') : undefined} onClick={() => store.setSchemeDialog(true)}>
            {t('管理', 'Manage')}
            {packUpdates && <span className="h-1.5 w-1.5 rounded-full bg-amber-400" />}
          </Button>
          <IssuesButton issues={store.composition.issues} />
          {store.editingPack && (
            <span className="flex items-center gap-1.5 rounded border border-blue-500/50 bg-blue-500/10 px-2 py-0.5 text-[12px] text-blue-200">
              <PackBadge label={store.editingPack.pack.name || store.editingPack.pack.id} />
              {t('正在编辑包', 'Editing pack')}
              <Button className="h-6 px-2" onClick={() => void store.editPack(null)}>
                {t('返回方案', 'Back to scheme')}
              </Button>
            </span>
          )}
          <Button
            className="h-7 px-2"
            aria-label={t('网络', 'Network')}
            title={t('管理代理、出口检查、时区与语言', 'Manage proxies, exit check, time zone and language') + networkNow}
            onClick={() => setNetworkOpen(true)}
          >
            <Globe size={14} className={browser.open && browser.network?.proxy ? 'text-green-400' : 'text-slate-400'} />
            {browser.open && exit && <span className="max-w-[140px] truncate">{`${exit.country || '?'} ${exit.ip}`}</span>}
          </Button>
          <Select
            aria-label={t('代理或直连', 'Proxy or direct')}
            className="h-7 w-[130px]"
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
          {networkOpen && <NetworkDialog onClose={() => setNetworkOpen(false)} />}
          {config.accounts.length > 0 && (
            <>
              <UserRound size={14} className="ml-2 text-slate-400" />
              <Select
                aria-label={t('当前账号', 'Current account')}
                className="h-7 w-[120px] py-0"
                value={currentAccountId}
                disabled={!idle}
                title={
                  idle
                    ? t('切换账号（浏览器开着时换成该账号的登录状态）', "Switch account (if the browser is open, switches to that account's login state)")
                    : t('流程运行中，不能切换账号', "A flow is running; can't switch accounts")
                }
                onChange={async (e) => {
                  const id = e.target.value;
                  update((d) => void (d.activeAccountId = id));
                  await flush();
                  await run(() => api().switchAccount(id));
                }}
              >
                {!currentAccountId && (
                  <option value="" disabled>
                    {t('（未选择）', '(none selected)')}
                  </option>
                )}
                {config.accounts.map((a) => (
                  <option key={a.id} value={a.id} disabled={!a.enabled}>
                    {a.name || t('未命名账号', 'Unnamed account')}
                    {a.enabled ? '' : t('（已停用）', ' (disabled)')}
                  </option>
                ))}
              </Select>
            </>
          )}
        </div>
        <label className="flex items-center gap-2 whitespace-nowrap text-slate-300" title={t(
            '开启后，勾选了“受观察模式控制”的步骤只记日志、不执行（如真实下单、提交）；运行中切换立即生效',
            'When on, steps marked "Controlled by observe mode" are only logged, not run (e.g. real orders or submissions). Switching takes effect immediately, even mid-run',
          )}
        >
          <Eye size={14} className={config.observeMode ? 'text-amber-300' : 'text-slate-400'} />
          {t('观察模式', 'Observe mode')}
          <Toggle color="blue" checked={config.observeMode} label={t('观察模式', 'Observe mode')} onChange={setObserve} />
        </label>
        {(store.research.on || researchOf(store.composition.packs)) && (
          <label
            className="flex items-center gap-2 whitespace-nowrap text-slate-300"
            title={
              t(
                '开启后在后台的隐藏页面里收集数据，用来比较各个方案；只看不操作，可以同时运行流程。还没登录进去时，会先用当前流程进去一次（这一段不会真的执行观察步骤）。结果在面板的看板里看',
                "When on, a hidden background page collects data for comparing plans; it only watches, and you can run flows at the same time. If you are not signed in yet, it first uses the current flow to get in (observed steps are never carried out then). See the results in the panel's dashboard",
              ) + (store.research.on ? t(`\n现在：${store.research.message}`, `\nNow: ${store.research.message}`) : '')
            }
          >
            <ChartLine size={14} className={store.research.on ? 'text-green-400' : 'text-slate-400'} />
            {t('分析模式', 'Analysis mode')}
            <Toggle color="blue" checked={store.research.on} label={t('分析模式', 'Analysis mode')} onChange={(v) => void run(() => api().setResearch(v))} />
          </label>
        )}
        <span className="h-4 w-px bg-line" />
        <Button className="h-7 px-2.5" onClick={() => store.openScripts()}>
          <FileCode2 size={14} className="text-blue-400" />
          {t('脚本', 'Scripts')}
          {store.view.scripts.length > 0 && <span className="text-slate-500">{t(`（${store.view.scripts.length}）`, ` (${store.view.scripts.length})`)}</span>}
        </Button>
        {/* 窗口够宽时放外面；窄时收进「更多」（同一时间只出现在一处） */}
        <label className="hidden items-center gap-1.5 text-slate-300 min-[1360px]:flex" title={
            t('在页面上显示已采集的组件（进入绑定页面、目标加载完成后才显示）', 'Show picked components on the page (only after entering the bound page and the target has loaded)') +
            (markerNote ? t(`\n现在：${markerNote}`, `\nNow: ${markerNote}`) : '')
          }
        >
          <Layers size={14} className="text-slate-400" />
          {t('标记框', 'Markers')}
          <Toggle checked={config.showMarkers} label={t('标记框显示', 'Show markers')} onChange={(v) => update((d) => void (d.showMarkers = v))} />
        </label>
        <label className="hidden items-center gap-1.5 text-slate-300 min-[1360px]:flex" title={autoCloseHint()}>
          <ShieldCheck size={14} className="text-slate-400" />
          {t('自动关弹窗', 'Auto-close popups')}
          <Toggle color="blue" checked={config.popup.autoClose} label={t('遮挡自动关弹窗', 'Auto-close blocking popups')} onChange={(v) => update((d) => void (d.popup.autoClose = v))} />
        </label>
        <MoreMenu
          sections={[
            {
              title: t('浏览器', 'Browser'),
              items: [
                {
                  icon: <Fingerprint size={14} />,
                  label: t('反检测', 'Anti-detection'),
                  title: t(
                    '模拟真实用户环境，用于测试网站的风控与机器人识别：隐藏自动化痕迹（navigator.webdriver、注入留下的全局变量与元素）、核数 / 内存 / 屏幕 / 显卡按机型报、Canvas / Audio 读数加按账号固定的噪声；流程的点击、输入、滚动按真人的方式发出（会慢一些）。\n只对当前方案生效；浏览器开着时切换会重开浏览器',
                    'Simulates a real user environment for testing site risk control and bot detection: hides automation traces (navigator.webdriver, globals and elements left by injection), reports cores / memory / screen / GPU by device model, and adds per-account fixed noise to Canvas / Audio readings. Flow clicks, typing and scrolling are sent the way a person would (a bit slower).\nApplies to the current scheme only; switching while the browser is open reopens it',
                  ),
                  toggle: { checked: settings.antiDetect, onChange: (v) => void setBrowser({ antiDetect: v }) },
                },
                {
                  icon: <ScanSearch size={14} />,
                  label: t('反检测自检', 'Anti-detection self-check'),
                  title: t(
                    '在当前浏览器打开本机检测页，按网站常用的手法检查自动化痕迹与身份是否自洽；结果显示在页面上并写入执行日志。会离开当前页面',
                    'Opens a local detection page in the current browser and checks, the way sites commonly do, for automation traces and whether the identity is consistent. Results show on the page and in the run log. Leaves the current page',
                  ),
                  disabled: !browser.open || !idle,
                  onClick: () => void run(() => api().selfCheck()),
                },
                {
                  icon: <Eraser size={14} />,
                  label: t('清除网站数据…', 'Clear site data…'),
                  title: t(
                    '清除内置浏览器里当前方案（和账号）的 Cookie、本地存储与缓存。网站页面空白、加载异常时可尝试；登录状态会丢失',
                    'Clears cookies, local storage and cache of the current scheme (and account) in the built-in browser. Try this if pages are blank or fail to load; login state will be lost',
                  ),
                  disabled: !idle,
                  onClick: () =>
                    confirm(
                      t(
                        '清除当前方案（和账号）在内置浏览器里的网站数据？\nCookie、本地存储与缓存都会删除，需要重新登录，不可恢复。',
                        "Clear site data of the current scheme (and account) in the built-in browser?\nCookies, local storage and cache will be deleted and you'll need to log in again. This can't be undone.",
                      ),
                    ) && void run(() => api().clearBrowserData()),
                },
              ],
            },
            {
              title: t('显示', 'Display'),
              className: 'min-[1360px]:hidden',
              items: [
                {
                  icon: <Layers size={14} />,
                  label: t('标记框显示', 'Show markers'),
                  note: markerNote,
                  toggle: { checked: config.showMarkers, onChange: (v) => update((d) => void (d.showMarkers = v)) },
                },
                {
                  icon: <ShieldCheck size={14} />,
                  label: t('遮挡自动关弹窗', 'Auto-close blocking popups'),
                  title: autoCloseHint(),
                  toggle: { checked: config.popup.autoClose, onChange: (v) => update((d) => void (d.popup.autoClose = v)) },
                },
              ],
            },
            {
              title: t('帮助与关于', 'Help and about'),
              items: [
                {
                  icon: <BookOpen size={14} />,
                  label: t('术语解释', 'Glossary'),
                  title: t('界面、变量、选项和包里用到的词是什么意思，可以搜索', 'What the words in the UI, variables, options and packs mean; searchable'),
                  onClick: () => setGlossaryOpen(true),
                },
                ...updateMenuItems(updateState, run),
                {
                  icon: <Languages size={14} />,
                  // 两种语言都写上，切错了也找得到
                  label: '语言 / Language',
                  note: lang() === 'en' ? 'English' : '中文',
                  title: lang() === 'en' ? '切换到中文' : 'Switch to English',
                  onClick: async () => {
                    await flush();
                    if (await run(() => api().setLanguage(lang() === 'en' ? 'zh' : 'en').then(() => true))) location.reload();
                  },
                },
              ],
            },
          ]}
        />
        {glossaryOpen && <GlossaryDialog onClose={() => setGlossaryOpen(false)} />}
        {saveError && (
          <span className="truncate text-[12px] text-red-400" title={saveError}>
            {t('配置未保存：', 'Config not saved: ')}
            {saveError.split('\n')[0]}
          </span>
        )}
        <div className="ml-auto flex min-w-0 items-center gap-3 text-[12px] text-slate-400">
          {pick?.kind === 'record' ? (
            <span className="flex min-w-0 items-center gap-2 rounded-md border border-red-500/50 bg-red-500/10 py-0.5 pr-1 pl-2.5 text-red-200">
              <span className="size-2 shrink-0 animate-pulse rounded-full bg-red-500" />
              <span className="truncate">{t('录制中：页面上的点击、输入、回车会记成流程的步骤', 'Recording: clicks, typing and Enter on the page become flow steps')}</span>
              <Button className="h-6 shrink-0 px-2" tone="ghost" onClick={() => void cancelPick()}>
                <Square size={12} />
                {t('停止录制', 'Stop recording')}
              </Button>
            </span>
          ) : pick ? (
            <span className="flex min-w-0 items-center gap-2 rounded-md border border-amber-500/50 bg-amber-500/10 py-0.5 pr-1 pl-2.5 text-amber-200">
              <span className="truncate">
                {pickHint()[pick.kind]}
                {t('，Esc 取消', '. Esc to cancel')}
              </span>
              <Button className="h-6 shrink-0 px-2" tone="ghost" onClick={() => void cancelPick()}>
                <X size={13} />
                {t('取消', 'Cancel')}
              </Button>
            </span>
          ) : null}
        </div>
        <UpdateNotice state={updateState} />
        {/* 起始宽度固定：换不换行不随轮数变，运行中网页区域不会忽大忽小 */}
        <span className="flex min-w-0 grow basis-[160px] items-center justify-end gap-2 text-slate-400" title={`${statusText}${round}${runner.status === 'paused' && runner.error ? `\n${runner.error}` : ''}`}>
          {t('状态：', 'Status: ')}
          <span className={cx('truncate font-medium', { idle: 'text-slate-200', running: 'text-green-400', paused: 'text-amber-400', stopping: 'text-red-400' }[runner.status])}>
            {statusText}
            {round}
            {runner.status === 'paused' && runner.error && ` · ${runner.error}`}
          </span>
        </span>
      </div>
    </header>
  );
}
