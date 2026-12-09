/**
 * 顶部栏：浏览器 / H5 / 分辨率 / 网址 / 开关 / 运行控制与状态。
 */
import { Eye, UserRound, FileCode2, FolderOpen, Layers, Monitor, Pause, Play, Power, ShieldCheck, Square, StepForward } from 'lucide-react';
import { useState } from 'react';
import type { BrowserSettings } from '../../shared/types';
import { resolveAccount } from '../../shared/variables';
import { api } from '../lib/api';
import { useStore } from '../store';
import { Button, cx, Input, NumberInput, Segmented, Select, Toggle } from './ui';

const PRESETS = [
  { w: 390, h: 844, label: 'iPhone 15 Pro' },
  { w: 393, h: 852, label: 'iPhone 16' },
  { w: 375, h: 667, label: 'iPhone SE' },
  { w: 414, h: 896, label: 'iPhone 11' },
  { w: 360, h: 800, label: 'Android' },
  { w: 768, h: 1024, label: 'iPad' },
  { w: 1280, h: 800, label: '笔记本' },
  { w: 1440, h: 900, label: '桌面' },
  { w: 1920, h: 1080, label: '全高清' },
];

export function TopBar() {
  const store = useStore();
  const { config, update, flush, browser, runner, run, saveError } = store;
  const settings = config.browser;
  const activeFlow = config.flows.find((f) => f.id === config.activeFlowId) ?? config.flows[0];
  const idle = runner.status === 'idle';
  const presetKey = `${settings.viewport.width}x${settings.viewport.height}`;
  const isPreset = PRESETS.some((p) => `${p.w}x${p.h}` === presetKey);
  const [custom, setCustom] = useState(!isPreset);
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
    await run(() => api().runFlow(activeFlow.id));
  };

  const step = async () => {
    if (!activeFlow) return;
    await flush();
    await run(() => api().step(activeFlow.id));
  };

  const statusText = {
    idle: '就绪',
    running: '运行中',
    paused: '已暂停',
    stopping: '正在停止',
  }[runner.status];
  const round = runner.status !== 'idle' && runner.iteration > 0 && runner.totalIterations !== 1
    ? `（第 ${runner.iteration}${runner.totalIterations ? `/${runner.totalIterations}` : ''} 轮）`
    : '';

  return (
    <header className="shrink-0 border-b border-line bg-panel px-4 pt-3 pb-2.5">
      <div className="flex items-center gap-2.5">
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
              className="w-[236px] pl-8"
              disabled={!idle}
              value={custom ? 'custom' : presetKey}
              onChange={(e) => {
                if (e.target.value === 'custom') return setCustom(true);
                setCustom(false);
                const [width, height] = e.target.value.split('x').map(Number) as [number, number];
                void setBrowser({ viewport: { width, height } });
              }}
            >
              {PRESETS.map((p) => (
                <option key={p.label} value={`${p.w}x${p.h}`}>
                  {p.w} × {p.h}（{p.label}）
                </option>
              ))}
              <option value="custom">自定义分辨率…</option>
            </Select>
          </div>
          {custom && (
            <>
              <NumberInput className="w-16" min={200} value={settings.viewport.width} onValue={(width) => width >= 1 && update((d) => void (d.browser.viewport.width = Math.round(width)))} />
              <span className="text-slate-500">×</span>
              <NumberInput className="w-16" min={200} value={settings.viewport.height} onValue={(height) => height >= 1 && update((d) => void (d.browser.viewport.height = Math.round(height)))} />
            </>
          )}
        </div>
        <Input
          className="flex-1 font-mono text-[12px]"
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
            disabled={!idle}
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
          脚本{config.scripts.length > 0 && <span className="text-slate-500">（{config.scripts.length}）</span>}
        </Button>
        {saveError && (
          <span className="truncate text-[12px] text-red-400" title={saveError}>
            配置未保存：{saveError.split('\n')[0]}
          </span>
        )}
        <span className="ml-auto flex items-center gap-2 text-slate-400">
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
