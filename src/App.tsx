import { useEffect, useState } from 'react';
import { VIEW_ZOOMS, type ViewZoom } from '../shared/ipc';
import { DashboardWindow } from './components/Dashboard';
import { DatasetDialog } from './components/DatasetDialog';
import { ConfigPage } from './components/ConfigPage';
import { RunPage } from './components/RunPage';
import { ScriptDialog } from './components/ScriptDialog';
import { SchemeDialog } from './components/SchemeDialog';
import { TopBar } from './components/TopBar';
import { Viewport } from './components/Viewport';
import { api } from './lib/api';
import { minWindowSize, useColumnWidths } from './lib/column-widths';
import { useStore } from './store';

const ZOOM_KEY = 'viewZoom';

/** 显示比例是本机界面偏好，存在 localStorage，不写入方案 */
function readZoom(): ViewZoom {
  const v = Number(localStorage.getItem(ZOOM_KEY));
  return (VIEW_ZOOMS as readonly number[]).includes(v) ? v : 'fit';
}

export function App() {
  const { config, browser, scriptDialog, schemeDialog, datasetDialog, dashboard, workspace, page } = useStore();
  // 外部 Chrome 的页面在它自己的窗口里，不用留画面区域；刚切过去、内置浏览器还没关时先不收
  const embedded = browser.open && browser.kind === 'builtin';
  const viewMode = config.browser.kind === 'chrome' && !embedded ? 'none' : config.browser.responsive ? 'free' : 'fixed';
  const layout = useColumnWidths(viewMode);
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
      <div className="flex min-h-0 flex-1">
        <Viewport zoom={zoom} hidden={viewMode === 'none'} />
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
