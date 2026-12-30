/**
 * 顶栏：运行 / 配置两页的切换、方案、账号、浏览器、运行控制、开关与状态，固定一行。
 * 单步、脚本只在配置页（在运行页时，脚本放「更多」里）。
 */
import { ArrowLeft, Eye, FileCode2, FolderOpen, Pause, Play, Power, Square, StepForward } from 'lucide-react';
import { accountLabel } from '../../shared/accounts';
import { t } from '../../shared/i18n';
import type { ViewZoom } from '../../shared/ipc';
import { api } from '../lib/api';
import { useCurrentAccount } from '../lib/use-account';
import { useBrowserSettings } from '../lib/use-browser-settings';
import { IssuesButton, PackBadge } from './packs-ui';
import { useStore } from '../store';
import { BrowserMenu } from './BrowserMenu';
import { PickNotice, RunStatus } from './RunStatus';
import { TopMenu } from './TopMenu';
import { UpdateNotice, useUpdateState } from './Update';
import { Button, cx, IconButton, Select, Toggle } from './ui';

/** 按钮上的文字：窗口窄时只留图标 */
const LABEL = 'max-[1240px]:hidden';
/** 最窄时（外部 Chrome）只留用得上的 */
const ROOMY = 'max-[960px]:hidden';
/** 放在顶栏上还是「更多」里（同一时间只出现在一处） */
const WIDE_ONLY = 'max-[1400px]:hidden';
const NARROW_ONLY = 'min-[1401px]:hidden';

export function TopBar({ zoom, setZoom }: { zoom: ViewZoom; setZoom(zoom: ViewZoom): void }) {
  const store = useStore();
  const { config, flush, setObserve, browser, runner, run, pick } = store;
  const updateState = useUpdateState();
  const activeFlow = store.view.flows.find((f) => f.id === config.activeFlowId) ?? store.view.flows[0];
  const { idle, openOrNavigate } = useBrowserSettings();

  const runFlow = async () => {
    if (!activeFlow) return;
    await flush();
    if (!browser.open) await run(() => api().openBrowser());
    await run(() => api().runFlow(store.runtimeId(activeFlow.id)));
  };

  const step = async () => {
    if (!activeFlow) return;
    await flush();
    await run(() => api().step(store.runtimeId(activeFlow.id)));
  };

  const packUpdates = store.packs.some((p) => p.updates);
  const scriptCount = store.view.scripts.length;

  // 固定一行高：换行会让下面的页面忽大忽小。放不下的先去掉按钮文字、收进「更多」，最后截断右边的状态
  return (
    <header className="flex h-12 shrink-0 items-center gap-2 border-b border-line bg-panel px-3 text-[13px] max-[960px]:gap-1 max-[960px]:px-2 whitespace-nowrap">
      <PageTabs />
      {store.editingPack ? (
        <span className="flex min-w-0 items-center gap-1.5 rounded border border-blue-500/50 bg-blue-500/10 px-2 py-0.5 text-[12px] text-blue-200">
          <span className={LABEL}>{t('正在编辑包', 'Editing pack')}</span>
          <PackBadge label={store.editingPack.pack.name || store.editingPack.pack.id} />
          <Button className="h-6 px-2" onClick={() => void store.editPack(null)}>
            {t('返回方案', 'Back to scheme')}
          </Button>
        </span>
      ) : (
        <Select
          aria-label={t('当前方案', 'Current scheme')}
          className="w-[168px] min-w-[72px] shrink"
          value={store.workspace.activeId}
          disabled={!idle}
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
      )}
      <Button className="px-2.5" aria-label={t('管理', 'Manage')} title={packUpdates ? t('有包可以更新', 'Pack updates available') : t('管理方案和包', 'Manage schemes and packs')} onClick={() => store.setSchemeDialog(true)}>
        <FolderOpen size={14} className="text-slate-400" />
        <span className={LABEL}>{t('管理', 'Manage')}</span>
        {packUpdates && <span className="size-1.5 rounded-full bg-amber-400" />}
      </Button>
      <IssuesButton issues={store.composition.issues} />
      {!store.editingPack && <AccountSelect />}
      <span className={cx('h-4 w-px shrink-0 bg-line', ROOMY)} />
      <BrowserMenu zoom={zoom} setZoom={setZoom} labelClass={LABEL} />
      {browser.open && browser.kind === 'builtin' && (
        <IconButton title={t('返回上一页', 'Go back')} disabled={!idle || !browser.canGoBack} onClick={() => void run(() => api().goBack())}>
          <ArrowLeft size={15} />
        </IconButton>
      )}
      <Button
        className="px-2.5"
        aria-label={browser.open ? t('关闭', 'Close') : t('打开', 'Open')}
        title={browser.open ? t('关闭浏览器', 'Close browser') : t('打开浏览器', 'Open browser')}
        disabled={!idle}
        onClick={() => void run(() => (browser.open ? api().closeBrowser() : openOrNavigate()))}
      >
        <Power size={14} className={browser.open ? 'text-green-400' : ''} />
        <span className={LABEL}>{browser.open ? t('关闭', 'Close') : t('打开', 'Open')}</span>
      </Button>
      <span className={cx('h-4 w-px shrink-0 bg-line', ROOMY)} />
      <Button className={cx('px-2.5', !idle && ROOMY)} aria-label={t('开始', 'Start')} tone="success" disabled={!idle || !activeFlow} onClick={() => void runFlow()}>
        <Play size={14} fill="currentColor" />
        <span className={LABEL}>{t('开始', 'Start')}</span>
      </Button>
      {runner.status === 'paused' ? (
        <Button className="px-2.5" aria-label={t('继续', 'Resume')} tone="primary" onClick={() => void run(() => api().resume())}>
          <Play size={14} />
          <span className={LABEL}>{t('继续', 'Resume')}</span>
        </Button>
      ) : (
        <Button className={cx('px-2.5', idle && ROOMY)} aria-label={t('暂停', 'Pause')} disabled={runner.status !== 'running'} onClick={() => void run(() => api().pause())}>
          <Pause size={14} />
          <span className={LABEL}>{t('暂停', 'Pause')}</span>
        </Button>
      )}
      {store.page === 'config' && (
        <Button className="px-2.5" aria-label={t('单步', 'Step')} disabled={!activeFlow || !browser.open || !(idle || runner.status === 'paused')} onClick={() => void step()}>
          <StepForward size={14} />
          <span className={LABEL}>{t('单步', 'Step')}</span>
        </Button>
      )}
      <Button className="px-2.5" aria-label={t('停止', 'Stop')} tone="danger" disabled={idle} onClick={() => void run(() => api().stop())}>
        <Square size={12} fill="currentColor" />
        <span className={LABEL}>{t('停止', 'Stop')}</span>
      </Button>
      {pick ? (
        <PickNotice pick={pick} />
      ) : (
        <>
          <label className="flex shrink-0 items-center gap-1.5 text-slate-300" title={t(
              '观察模式：开启后，勾选了“受观察模式控制”的步骤只记日志、不执行（如真实下单、提交）；运行中切换立即生效',
              'Observe mode: when on, steps marked "Controlled by observe mode" are only logged, not run (e.g. real orders or submissions). Switching takes effect immediately, even mid-run',
            )}
          >
            <Eye size={14} className={config.observeMode ? 'text-amber-300' : 'text-slate-400'} />
            <span className={LABEL}>{t('观察', 'Observe')}</span>
            <Toggle color="blue" checked={config.observeMode} label={t('观察模式', 'Observe mode')} onChange={setObserve} />
          </label>
          {store.page === 'config' && (
            <Button className={cx('px-2.5', WIDE_ONLY)} onClick={() => store.openScripts()}>
              <FileCode2 size={14} className="text-blue-400" />
              {t('脚本', 'Scripts')}
              {scriptCount > 0 && <span className="text-slate-500">{t(`（${scriptCount}）`, ` (${scriptCount})`)}</span>}
            </Button>
          )}
          <TopMenu narrowOnly={NARROW_ONLY} />
          <UpdateNotice state={updateState} />
          <RunStatus />
        </>
      )}
    </header>
  );
}

function PageTabs() {
  const { page, setPage } = useStore();
  const pages = [
    ['run', t('运行', 'Run'), t('平时盯着跑：计分板、状态、参数和动态', 'For everyday runs: scoreboard, status, parameters and activity')],
    ['config', t('配置', 'Setup'), t('改变量、账号、组件和流程，看执行日志、运行数据和数据集', 'Edit variables, accounts, components and flows; see the run log, runtime data and datasets')],
  ] as const;
  return (
    <div role="tablist" aria-label={t('页面', 'Pages')} className="flex h-8 shrink-0 rounded-md border border-line bg-field p-0.5">
      {pages.map(([id, label, title]) => (
        <button
          key={id}
          type="button"
          role="tab"
          aria-selected={page === id}
          title={title}
          onClick={() => setPage(id)}
          className={cx('cursor-pointer rounded px-3 transition-colors max-[960px]:px-2', page === id ? 'bg-blue-600 font-semibold text-white' : 'text-slate-400 hover:text-slate-200')}
        >
          {label}
        </button>
      ))}
    </div>
  );
}

/** 用哪个账号；还没有账号时不显示（在配置页添加） */
function AccountSelect() {
  const { config } = useStore();
  const { id, choose, idle } = useCurrentAccount();
  if (!config.accounts.length) return null;
  return (
    <Select
      aria-label={t('当前账号', 'Current account')}
      className="w-[130px] min-w-[64px] shrink"
      value={id}
      disabled={!idle}
      title={idle ? t('切换账号', 'Switch account') : t('流程运行中，不能切换账号', "A flow is running; can't switch accounts")}
      onChange={(e) => void choose(e.target.value)}
    >
      {!config.accounts.some((a) => a.id === id) && <option value={id}>{t('（选择账号）', '(Select account)')}</option>}
      {config.accounts.map((a) => (
        <option key={a.id} value={a.id}>
          {accountLabel(a, config.variables)}
        </option>
      ))}
    </Select>
  );
}
