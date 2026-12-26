import { useEffect, useState } from 'react';
import { VIEW_ZOOMS, type ViewZoom } from '../shared/ipc';
import { DashboardWindow } from './components/Dashboard';
import { DatasetDialog } from './components/DatasetDialog';
import { LeftPanel } from './components/LeftPanel';
import { ScriptDialog } from './components/ScriptDialog';
import { RightPanel } from './components/RightPanel';
import { SchemeDialog } from './components/SchemeDialog';
import { TopBar } from './components/TopBar';
import { Viewport } from './components/Viewport';
import { api } from './lib/api';
import { minWindowWidth, useSideWidths } from './lib/side-widths';
import { useStore } from './store';

const ZOOM_KEY = 'viewZoom';

/** 显示比例是本机界面偏好，存在 localStorage，不写入方案 */
function readZoom(): ViewZoom {
  const v = Number(localStorage.getItem(ZOOM_KEY));
  return (VIEW_ZOOMS as readonly number[]).includes(v) ? v : 'fit';
}

export function App() {
  const { config, browser, scriptDialog, schemeDialog, datasetDialog, dashboard, workspace } = useStore();
  // 外部 Chrome 的页面在它自己的窗口里，中间不用留；刚切过去、内置浏览器还没关时先不收
  const embedded = browser.open && browser.kind === 'builtin';
  const center = config.browser.kind === 'chrome' && !embedded ? 'none' : config.browser.responsive ? 'free' : 'fixed';
  const sides = useSideWidths(center);
  useEffect(() => api().setMinWidth(minWindowWidth(center)), [center]);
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
        <LeftPanel style={sides.style('left')} />
        <Viewport zoom={zoom} hidden={center === 'none'} widths={sides.widths} onWidths={sides.set} />
        <RightPanel style={sides.style('right')} />
      </div>
      {scriptDialog && <ScriptDialog />}
      {schemeDialog && <SchemeDialog />}
      {dashboard && <DashboardWindow packId={dashboard.packId} win={dashboard.win} />}
      {datasetDialog !== null && <DatasetDialog name={datasetDialog} />}
    </div>
  );
}
