/**
 * 顶部栏：浏览器 / H5 / 分辨率 / 网址 / 开关 / 运行控制与状态。
 */
import { Eraser, Eye, Fingerprint, UserRound, FileCode2, FolderOpen, Globe, Languages, Layers, Monitor, Pause, Play, Power, ScanSearch, ShieldCheck, Square, StepForward, X, ZoomIn } from 'lucide-react';
import { useEffect, useState } from 'react';
import { lang } from '../../shared/i18n';
import { DEVICE_PRESETS } from '../../shared/devices';
import { VIEW_ZOOMS, type ViewZoom } from '../../shared/ipc';
import type { BrowserSettings } from '../../shared/types';
import { proxyLabel } from '../../shared/network';
import { resolveAccount } from '../../shared/variables';
import { api } from '../lib/api';
import { IssuesButton, PackBadge } from './packs-ui';
import { useStore, type PickTarget } from '../store';
import { NetworkDialog } from './NetworkDialog';
import { MoreMenu } from './MoreMenu';
import { UpdateNotice, updateMenuItems, useUpdateState } from './Update';
import { Button, cx, Input, NumberInput, Segmented, Select, Toggle } from './ui';

const PICK_HINT: Record<Exclude<PickTarget['kind'], 'record'>, string> = {
  newDom: '取色器：在页面中点击要采集的元素',
  dom: '取色器：点击元素以重新采集选择器',
  newRegion: '画框采集：在 canvas 上按住拖拽画出区域',
  canvasHost: '点选：点击作为宿主的 canvas',
};

const ZOOM_KEY = 'viewZoom';

const AUTO_CLOSE_HINT = '识别到“弹窗关闭”规则中的弹窗即自动关闭；测试目标本身是弹窗时请关闭，或在步骤中单独设置';
const isResponsive = (s: BrowserSettings) => s.responsive && s.kind === 'builtin';

/** 显示比例是本机界面偏好，存在 localStorage，不写入方案 */
function readZoom(): ViewZoom {
  const v = Number(localStorage.getItem(ZOOM_KEY));
  return (VIEW_ZOOMS as readonly number[]).includes(v) ? v : 'fit';
}

export function TopBar() {
  const store = useStore();
  const { config, update, flush, browser, runner, run, saveError, statuses, pick, cancelPick } = store;
  const updateState = useUpdateState();
  const [zoom, setZoom] = useState<ViewZoom>(readZoom);
  useEffect(() => {
    localStorage.setItem(ZOOM_KEY, String(zoom));
    api().setViewZoom(zoom);
  }, [zoom]);
  const hasVisibleMarker = Object.values(statuses).includes('ready');
  const markerNote = config.showMarkers ? (hasVisibleMarker ? '可见' : '等待就绪') : undefined;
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
    if (!activeFlow) return store.log('warn', '请先在右侧新建流程');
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
    idle: '就绪',
    running: '运行中',
    // 失败暂停策略会带上失败原因
    paused: runner.error ? '等待人工处理' : '已暂停',
    stopping: '正在停止',
  }[runner.status];
  // 各层流程的轮次（只跑一轮的层不显示）：（第 3 轮 › 子流程第 12 轮）
  const rounds = runner.status === 'idle' ? [] : runner.stack.filter((f) => f.iteration > 0 && f.totalIterations !== 1);
  const round = rounds.length
    ? `（${rounds.map((f) => `${runner.stack.indexOf(f) > 0 ? '子流程' : ''}第 ${f.iteration}${f.totalIterations ? `/${f.totalIterations}` : ''} 轮`).join(' › ')}）`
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
            { value: 'builtin', label: '内置浏览器' },
            { value: 'chrome', label: '外部 Chrome' },
          ]}
        />
        <Segmented
          value={settings.pageMode}
          disabled={!idle}
          onChange={(pageMode) => void setBrowser({ pageMode })}
          options={[
            { value: 'h5', label: 'H5 模式' },
            { value: 'web', label: '标准 Web' },
          ]}
        />
        <div className="flex items-center gap-1.5">
          <div className="relative">
            <Monitor size={14} className="pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2 text-slate-400" />
            <Select
              aria-label="视口尺寸"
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
                自适应（填满中央区域）{settings.kind !== 'builtin' ? '·仅内置浏览器' : ''}
              </option>
              {DEVICE_PRESETS.map((p) => (
                <option key={p.label} value={`${p.w}x${p.h}`}>
                  {p.label} · {p.w}×{p.h}
                </option>
              ))}
              <option value="custom">自定义分辨率…</option>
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
            <div className="relative" title={`显示比例只影响中央区域里页面的显示大小，不影响页面本身（本机偏好，不存入方案）${shrunk ? '\n中央区域放不下所选比例，实际已缩小' : ''}`}>
              <ZoomIn size={14} className="pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2 text-slate-400" />
              <Select
                aria-label="显示比例"
                className={cx('w-[128px] pl-8', shrunk && 'text-amber-300')}
                disabled={settings.kind !== 'builtin'}
                value={String(zoom)}
                onChange={(e) => setZoom(e.target.value === 'fit' ? 'fit' : Number(e.target.value))}
              >
                <option value="fit">适应{zoom === 'fit' && actual ? actual : ''}</option>
                {VIEW_ZOOMS.map((z) => (
                  <option key={z} value={String(z)}>
                    {Math.round(z * 100)}%{zoom === z && shrunk && actual ? ` → ${actual}` : ''}
                  </option>
                ))}
              </Select>
            </div>
          )}
        </div>
        <Input
          className="min-w-[200px] flex-1 font-mono text-[12px]"
          value={settings.url}
          placeholder="目标网址，回车打开；支持 {{变量}}"
          onChange={(e) => update((d) => void (d.browser.url = e.target.value))}
          onKeyDown={(e) => e.key === 'Enter' && void openOrNavigate()}
        />
        <Button
          title={browser.open ? '关闭浏览器' : '打开浏览器'}
          disabled={!idle}
          onClick={() => void run(() => (browser.open ? api().closeBrowser() : openOrNavigate()))}
        >
          <Power size={14} className={browser.open ? 'text-green-400' : ''} />
          {browser.open ? '关闭' : '打开'}
        </Button>
        <Button tone="success" disabled={!idle || !activeFlow} onClick={() => void runFlow()}>
          <Play size={14} fill="currentColor" />
          运行流程
        </Button>
        {runner.status === 'paused' ? (
          <Button tone="primary" onClick={() => void run(() => api().resume())}>
            <Play size={14} />
            继续
          </Button>
        ) : (
          <Button disabled={runner.status !== 'running'} onClick={() => void run(() => api().pause())}>
            <Pause size={14} />
            暂停
          </Button>
        )}
        <Button disabled={!activeFlow || !browser.open || !(idle || runner.status === 'paused')} onClick={() => void step()}>
          <StepForward size={14} />
          单步
        </Button>
        <Button tone="danger" disabled={idle} onClick={() => void run(() => api().stop())}>
          <Square size={12} fill="currentColor" />
          停止
        </Button>
      </div>

      <div className="mt-2.5 flex items-center gap-4 text-[13px] whitespace-nowrap">
        <div className="flex items-center gap-1.5">
          <FolderOpen size={14} className="text-slate-400" />
          <Select
            aria-label="当前方案"
            className="h-7 w-[168px] py-0"
            value={store.workspace.activeId}
            disabled={!idle || !!store.editingPack}
            title={idle ? '切换方案' : '流程运行中，不能切换方案'}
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
          <Button className="h-7 px-2" onClick={() => store.setSchemeDialog(true)}>
            管理
          </Button>
          <IssuesButton issues={store.composition.issues} />
          {store.editingPack && (
            <span className="flex items-center gap-1.5 rounded border border-blue-500/50 bg-blue-500/10 px-2 py-0.5 text-[12px] text-blue-200">
              <PackBadge label={store.editingPack.pack.name || store.editingPack.pack.id} />
              正在编辑包
              <Button className="h-6 px-2" onClick={() => void store.editPack(null)}>
                返回方案
              </Button>
            </span>
          )}
          <Button
            className="h-7 px-2"
            aria-label="网络"
            title={`管理代理、出口检查、时区与语言${browser.open ? `\n当前浏览器：${browser.network?.proxy ? `代理「${browser.network.name ?? ''}」${browser.network.proxy}` : '直连'}${exit ? `，出口 ${exit.ip}（${exit.country || '未知地区'}${exit.timezone ? `，${exit.timezone}` : ''}）` : ''}` : ''}`}
            onClick={() => setNetworkOpen(true)}
          >
            <Globe size={14} className={browser.open && browser.network?.proxy ? 'text-green-400' : 'text-slate-400'} />
            {browser.open && exit && <span className="max-w-[140px] truncate">{`${exit.country || '?'} ${exit.ip}`}</span>}
          </Button>
          <Select
            aria-label="代理或直连"
            className="h-7 w-[130px]"
            value={net.activeProxyId}
            title={browser.open ? (idle ? '切换后自动重新打开浏览器' : '流程运行中：切换后下次打开浏览器时生效') : '下次打开浏览器时生效'}
            onChange={(e) => void switchNetwork(e.target.value)}
          >
            <option value="">直连</option>
            {net.proxies.map((p) => (
              <option key={p.id} value={p.id}>
                {proxyLabel(p)}
              </option>
            ))}
            {activeMissing && <option value={net.activeProxyId}>（已删除的代理）</option>}
          </Select>
          {networkOpen && <NetworkDialog onClose={() => setNetworkOpen(false)} />}
          {config.accounts.length > 0 && (
            <>
              <UserRound size={14} className="ml-2 text-slate-400" />
              <Select
                aria-label="当前账号"
                className="h-7 w-[120px] py-0"
                value={currentAccountId}
                disabled={!idle}
                title={idle ? '切换账号（浏览器开着时换成该账号的登录状态）' : '流程运行中，不能切换账号'}
                onChange={async (e) => {
                  const id = e.target.value;
                  update((d) => void (d.activeAccountId = id));
                  await flush();
                  await run(() => api().switchAccount(id));
                }}
              >
                {!currentAccountId && (
                  <option value="" disabled>
                    （未选择）
                  </option>
                )}
                {config.accounts.map((a) => (
                  <option key={a.id} value={a.id} disabled={!a.enabled}>
                    {a.name || '未命名账号'}
                    {a.enabled ? '' : '（已停用）'}
                  </option>
                ))}
              </Select>
            </>
          )}
        </div>
        <label className="flex items-center gap-2 whitespace-nowrap text-slate-300" title="开启后，勾选了“受观察模式控制”的步骤只记日志、不执行（如真实下单、提交）；运行中切换立即生效">
          <Eye size={14} className={config.observeMode ? 'text-amber-300' : 'text-slate-400'} />
          观察模式
          <Toggle color="blue" checked={config.observeMode} label="观察模式" onChange={(v) => update((d) => void (d.observeMode = v))} />
        </label>
        <span className="h-4 w-px bg-line" />
        <Button className="h-7 px-2.5" onClick={() => store.openScripts()}>
          <FileCode2 size={14} className="text-blue-400" />
          脚本{store.view.scripts.length > 0 && <span className="text-slate-500">（{store.view.scripts.length}）</span>}
        </Button>
        {/* 窗口够宽时放外面；窄时收进「更多」（同一时间只出现在一处） */}
        <label className="hidden items-center gap-1.5 text-slate-300 min-[1360px]:flex" title={`在页面上显示已采集的组件（进入绑定页面、目标加载完成后才显示）${markerNote ? `\n现在：${markerNote}` : ''}`}>
          <Layers size={14} className="text-slate-400" />
          标记框
          <Toggle checked={config.showMarkers} label="标记框显示" onChange={(v) => update((d) => void (d.showMarkers = v))} />
        </label>
        <label className="hidden items-center gap-1.5 text-slate-300 min-[1360px]:flex" title={AUTO_CLOSE_HINT}>
          <ShieldCheck size={14} className="text-slate-400" />
          自动关弹窗
          <Toggle color="blue" checked={config.popup.autoClose} label="遮挡自动关弹窗" onChange={(v) => update((d) => void (d.popup.autoClose = v))} />
        </label>
        <MoreMenu
          sections={[
            {
              title: '浏览器',
              items: [
                {
                  icon: <Fingerprint size={14} />,
                  label: '反检测',
                  title:
                    '模拟真实用户环境，用于测试网站的风控与机器人识别：隐藏自动化痕迹（navigator.webdriver、注入留下的全局变量与元素）、核数 / 内存 / 屏幕 / 显卡按机型报、Canvas / Audio 读数加按账号固定的噪声；流程的点击、输入、滚动按真人的方式发出（会慢一些）。\n只对当前方案生效；浏览器开着时切换会重开浏览器',
                  toggle: { checked: settings.antiDetect, onChange: (v) => void setBrowser({ antiDetect: v }) },
                },
                {
                  icon: <ScanSearch size={14} />,
                  label: '反检测自检',
                  title: '在当前浏览器打开本机检测页，按网站常用的手法检查自动化痕迹与身份是否自洽；结果显示在页面上并写入执行日志。会离开当前页面',
                  disabled: !browser.open || !idle,
                  onClick: () => void run(() => api().selfCheck()),
                },
                {
                  icon: <Eraser size={14} />,
                  label: '清除网站数据…',
                  title: '清除内置浏览器里当前方案（和账号）的 Cookie、本地存储与缓存。网站页面空白、加载异常时可尝试；登录状态会丢失',
                  disabled: !idle,
                  onClick: () =>
                    confirm('清除当前方案（和账号）在内置浏览器里的网站数据？\nCookie、本地存储与缓存都会删除，需要重新登录，不可恢复。') && void run(() => api().clearBrowserData()),
                },
              ],
            },
            {
              title: '显示',
              className: 'min-[1360px]:hidden',
              items: [
                {
                  icon: <Layers size={14} />,
                  label: '标记框显示',
                  note: markerNote,
                  toggle: { checked: config.showMarkers, onChange: (v) => update((d) => void (d.showMarkers = v)) },
                },
                {
                  icon: <ShieldCheck size={14} />,
                  label: '遮挡自动关弹窗',
                  title: AUTO_CLOSE_HINT,
                  toggle: { checked: config.popup.autoClose, onChange: (v) => update((d) => void (d.popup.autoClose = v)) },
                },
              ],
            },
            {
              title: '关于',
              items: [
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
        {saveError && (
          <span className="truncate text-[12px] text-red-400" title={saveError}>
            配置未保存：{saveError.split('\n')[0]}
          </span>
        )}
        <div className="ml-auto flex min-w-0 items-center gap-3 text-[12px] text-slate-400">
          {pick?.kind === 'record' ? (
            <span className="flex min-w-0 items-center gap-2 rounded-md border border-red-500/50 bg-red-500/10 py-0.5 pr-1 pl-2.5 text-red-200">
              <span className="size-2 shrink-0 animate-pulse rounded-full bg-red-500" />
              <span className="truncate">录制中：页面上的点击、输入、回车会记成流程的步骤</span>
              <Button className="h-6 shrink-0 px-2" tone="ghost" onClick={() => void cancelPick()}>
                <Square size={12} />
                停止录制
              </Button>
            </span>
          ) : pick ? (
            <span className="flex min-w-0 items-center gap-2 rounded-md border border-amber-500/50 bg-amber-500/10 py-0.5 pr-1 pl-2.5 text-amber-200">
              <span className="truncate">{PICK_HINT[pick.kind]}，Esc 取消</span>
              <Button className="h-6 shrink-0 px-2" tone="ghost" onClick={() => void cancelPick()}>
                <X size={13} />
                取消
              </Button>
            </span>
          ) : null}
        </div>
        <UpdateNotice state={updateState} />
        <span className="flex shrink-0 items-center gap-2 text-slate-400" title={runner.status === 'paused' ? runner.error : undefined}>
          状态：
          <span className={cx('font-medium', { idle: 'text-slate-200', running: 'text-green-400', paused: 'text-amber-400', stopping: 'text-red-400' }[runner.status])}>
            {statusText}
            {round}
          </span>
        </span>
      </div>
    </header>
  );
}
