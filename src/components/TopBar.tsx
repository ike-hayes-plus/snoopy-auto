/**
 * 顶部栏：浏览器 / H5 / 分辨率 / 网址 / 开关 / 运行控制与状态。
 */
import { Eye, UserRound, FileCode2, FolderOpen, Globe, Layers, Monitor, Pause, Play, Power, ShieldCheck, Square, StepForward, X, ZoomIn } from 'lucide-react';
import { useEffect, useState } from 'react';
import { DEVICE_PRESETS } from '../../shared/devices';
import { VIEW_ZOOMS, type ViewZoom } from '../../shared/ipc';
import type { BrowserSettings } from '../../shared/types';
import { resolveAccount } from '../../shared/variables';
import { api } from '../lib/api';
import { IssuesButton, PackBadge } from './packs-ui';
import { useStore } from '../store';
import { NetworkDialog } from './NetworkDialog';
import { Button, cx, Input, NumberInput, Segmented, Select, Toggle } from './ui';

const PICK_HINT = {
  newDom: '取色器：在页面中点击要采集的元素',
  dom: '取色器：点击元素以重新采集选择器',
  newRegion: '画框采集：在 canvas 上按住拖拽画出区域',
  canvasHost: '点选：点击作为宿主的 canvas',
};

const ZOOM_KEY = 'snoopy.viewZoom';

const isResponsive = (s: BrowserSettings) => s.responsive && s.kind === 'builtin';

/** 显示比例是本机界面偏好，存在 localStorage，不写入方案 */
function readZoom(): ViewZoom {
  const v = Number(localStorage.getItem(ZOOM_KEY));
  return (VIEW_ZOOMS as readonly number[]).includes(v) ? v : 'fit';
}

export function TopBar() {
  const store = useStore();
  const { config, update, flush, browser, runner, run, saveError, statuses, pick, cancelPick } = store;
  const [zoom, setZoom] = useState<ViewZoom>(readZoom);
  useEffect(() => {
    localStorage.setItem(ZOOM_KEY, String(zoom));
    api().setViewZoom(zoom);
  }, [zoom]);
  const readyRegion = store.view.canvasRegions.find((r) => statuses[store.runtimeId(r.id)] === 'ready');
  const hasVisibleMarker = Object.values(statuses).includes('ready');
  const embedded = browser.open && browser.kind === 'builtin';
  // 选了固定比例但中央区域放不下，实际被缩小
  const shrunk = embedded && !isResponsive(config.browser) && typeof zoom === 'number' && (browser.scale ?? 1) < zoom - 0.005;
  const settings = config.browser;
  const activeFlow = store.view.flows.find((f) => f.id === config.activeFlowId) ?? store.view.flows[0];
  const idle = runner.status === 'idle';
  const presetKey = `${settings.viewport.width}x${settings.viewport.height}`;
  const isPreset = DEVICE_PRESETS.some((p) => `${p.w}x${p.h}` === presetKey);
  const [custom, setCustom] = useState(!isPreset);
  const [networkOpen, setNetworkOpen] = useState(false);
  const exit = browser.network?.exit;
  // 开着时显示实际出口，关着时显示设置
  const networkLabel = browser.open ? (exit ? `${exit.country || '?'} ${exit.ip}` : browser.network?.proxy ? '代理' : '直连') : settings.network.proxy.trim() ? '代理' : '直连';
  // 浏览器开着时显示会话实际所属的账号（打开时还没有账号则为空）
  const currentAccountId = browser.open ? (browser.accountId ?? '') : (resolveAccount(config.accounts, config.activeAccountId)?.id ?? '');

  /** 修改浏览器设置；需要重开的情况（换浏览器、外部 Chrome 改视口）自动重开 */
  const setBrowser = async (patch: Partial<BrowserSettings>) => {
    update((d) => void Object.assign(d.browser, patch));
    await flush();
    const reopen = browser.open && idle && ('kind' in patch || settings.kind === 'chrome');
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
      <div className="flex flex-wrap items-center gap-x-2.5 gap-y-2">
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
              className="w-[240px] pl-8"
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
            <div className="relative" title="显示比例只影响中央区域里页面的显示大小，不影响页面本身（本机偏好，不存入方案）">
              <ZoomIn size={14} className="pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2 text-slate-400" />
              <Select
                aria-label="显示比例"
                className="w-[100px] pl-8"
                disabled={settings.kind !== 'builtin'}
                value={String(zoom)}
                onChange={(e) => setZoom(e.target.value === 'fit' ? 'fit' : Number(e.target.value))}
              >
                <option value="fit">适应</option>
                {VIEW_ZOOMS.map((z) => (
                  <option key={z} value={String(z)}>
                    {Math.round(z * 100)}%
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

      <div className="mt-2.5 flex items-center gap-5 text-[13px]">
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
            disabled={!idle}
            title="清除内置浏览器里当前方案（和账号）的 Cookie、本地存储与缓存。网站页面空白、加载异常时可尝试；登录状态会丢失"
            onClick={() =>
              confirm('清除当前方案（和账号）在内置浏览器里的网站数据？\nCookie、本地存储与缓存都会删除，需要重新登录，不可恢复。') && void run(() => api().clearBrowserData())
            }
          >
            清除网站数据
          </Button>
          <Button
            className="h-7 px-2"
            title={browser.open ? `当前浏览器：${browser.network?.proxy ? `代理 ${browser.network.proxy}` : '直连'}${exit ? `，出口 ${exit.ip}（${exit.country || '未知地区'}${exit.timezone ? `，${exit.timezone}` : ''}）` : ''}` : '代理、出口检查、时区与语言'}
            onClick={() => setNetworkOpen(true)}
          >
            <Globe size={14} className={browser.open && browser.network?.proxy ? 'text-green-400' : 'text-slate-400'} />
            <span className="max-w-[160px] truncate">{networkLabel}</span>
          </Button>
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
        <label className="flex items-center gap-2 text-slate-300">
          <Layers size={14} className="text-slate-400" />
          标记框显示
          <Toggle checked={config.showMarkers} label="标记框显示" onChange={(v) => update((d) => void (d.showMarkers = v))} />
          {config.showMarkers && <span className="text-[12px] text-slate-500">{hasVisibleMarker ? '可见' : '等待就绪'}</span>}
        </label>
        <span className="h-4 w-px bg-line" />
        <label className="flex items-center gap-2 text-slate-300" title="识别到“弹窗关闭”规则中的弹窗即自动关闭；测试目标本身是弹窗时请关闭，或在步骤中单独设置">
          <ShieldCheck size={14} className="text-slate-400" />
          遮挡自动关弹窗
          <Toggle color="blue" checked={config.popup.autoClose} label="遮挡自动关弹窗" onChange={(v) => update((d) => void (d.popup.autoClose = v))} />
        </label>
        <span className="h-4 w-px bg-line" />
        <label className="flex items-center gap-2 text-slate-300" title="开启后，勾选了“受观察模式控制”的步骤只记日志、不执行（如真实下单、提交）；运行中切换立即生效">
          <Eye size={14} className={config.observeMode ? 'text-amber-300' : 'text-slate-400'} />
          观察模式
          <Toggle color="blue" checked={config.observeMode} label="观察模式" onChange={(v) => update((d) => void (d.observeMode = v))} />
        </label>
        <span className="h-4 w-px bg-line" />
        <Button className="h-7 px-2.5" onClick={() => store.openScripts()}>
          <FileCode2 size={14} className="text-blue-400" />
          脚本{store.view.scripts.length > 0 && <span className="text-slate-500">（{store.view.scripts.length}）</span>}
        </Button>
        {saveError && (
          <span className="truncate text-[12px] text-red-400" title={saveError}>
            配置未保存：{saveError.split('\n')[0]}
          </span>
        )}
        <div className="ml-auto flex min-w-0 items-center gap-3 text-[12px] text-slate-400">
          {pick ? (
            <span className="flex min-w-0 items-center gap-2 rounded-md border border-amber-500/50 bg-amber-500/10 py-0.5 pr-1 pl-2.5 text-amber-200">
              <span className="truncate">{PICK_HINT[pick.kind]}，Esc 取消</span>
              <Button className="h-6 shrink-0 px-2" tone="ghost" onClick={() => void cancelPick()}>
                <X size={13} />
                取消
              </Button>
            </span>
          ) : (
            <>
              <span className="flex min-w-0 items-center" title={readyRegion?.canvasSelector}>
                Canvas：<b className="truncate font-mono font-medium text-slate-200">{readyRegion?.canvasSelector ?? '—'}</b>
              </span>
              <span className="shrink-0 whitespace-nowrap">
                缩放：<b className="font-medium text-slate-200">{browser.scale ? `${Math.round(browser.scale * 100)}%` : '—'}</b>
                {shrunk && <span className="text-amber-300">（窗口放不下）</span>}
              </span>
            </>
          )}
        </div>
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
