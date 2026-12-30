import { useEffect, useState } from 'react';
import { VIEW_ZOOMS, type ViewZoom } from '../shared/ipc';
import { DashboardWindow } from './components/Dashboard';
import { DatasetDialog } from './components/DatasetDialog';
import { ConfigPage } from './components/ConfigPage';
import { FoldButton } from './components/FoldButton';
import { RunPage } from './components/RunPage';
import { ScriptDialog } from './components/ScriptDialog';
import { SchemeDialog } from './components/SchemeDialog';
import { TopBar } from './components/TopBar';
import { Viewport } from './components/Viewport';
import { api } from './lib/api';
import { minWindowSize, useColumnWidths } from './lib/column-widths';
import { useOpen } from './lib/use-open';
import { useStore } from './store';

const ZOOM_KEY = 'viewZoom';

/** 显示比例是本机界面偏好，存在 localStorage，不写入方案 */
function readZoom(): ViewZoom {
  const v = Number(localStorage.getItem(ZOOM_KEY));
  return (VIEW_ZOOMS as readonly number[]).includes(v) ? v : 'fit';
}

export function App() {
  const { config, browser, runner, pick, editingRegionId, scriptDialog, schemeDialog, datasetDialog, dashboard, workspace, page } = useStore();
  // 外部 Chrome 的页面在它自己的窗口里，不用留画面区域；刚切过去、内置浏览器还没关时先不收
  const embedded = browser.open && browser.kind === 'builtin';
  const viewMode = config.browser.kind === 'chrome' && !embedded ? 'none' : config.browser.responsive ? 'free' : 'fixed';
  // 收起画面也是本机界面偏好。采集、录制、在配置页编辑区域、流程暂停等人处理时要看着画面，先放出来，完了再收回去
  const [viewOpen, setViewOpen] = useOpen('viewOpen', true);
  const needed = !!pick || (!!editingRegionId && page === 'config') || runner.status === 'paused';
  const folded = viewMode !== 'none' && !viewOpen && !needed;
  const layout = useColumnWidths(folded && viewMode === 'free' ? 'none' : viewMode);
  useEffect(() => api().setMinSize(minWindowSize(viewMode)), [viewMode]);
  const [zoom, setZoom] = useState<ViewZoom>(readZoom);
  useEffect(() => {
    localStorage.setItem(ZOOM_KEY, String(zoom));
    api().setViewZoom(zoom);
  }, [zoom]);
  // 切换方案时整体重新挂载，清掉展开的卡片、选中的流程等局部状态
  return (
    <div key={workspace.activeId} className="flex h-full flex-col">
      <TopBar zoom={zoom} setZoom={setZoom} />
      <div className="relative flex min-h-0 flex-1">
        <Viewport zoom={zoom} hidden={viewMode === 'none'} folded={folded} />
        {viewMode !== 'none' && <FoldButton folded={folded} needed={needed} layout={layout} onClick={() => setViewOpen(!viewOpen)} />}
        <RunPage hidden={page !== 'run'} layout={layout} />
        <ConfigPage hidden={page !== 'config'} layout={layout} />
      </div>
      {scriptDialog && <ScriptDialog />}
      {schemeDialog && <SchemeDialog />}
      {dashboard && <DashboardWindow packId={dashboard.packId} win={dashboard.win} />}
      {datasetDialog !== null && <DatasetDialog name={datasetDialog} />}
    </div>
  );
}
