import { DatasetDialog } from './components/DatasetDialog';
import { LeftPanel } from './components/LeftPanel';
import { ScriptDialog } from './components/ScriptDialog';
import { RightPanel } from './components/RightPanel';
import { SchemeDialog } from './components/SchemeDialog';
import { TopBar } from './components/TopBar';
import { Viewport } from './components/Viewport';
import { useStore } from './store';

export function App() {
  const { scriptDialog, schemeDialog, datasetDialog, workspace } = useStore();
  // 切换方案时整体重新挂载，清掉展开的卡片、选中的流程等局部状态
  return (
    <div key={workspace.activeId} className="flex h-full flex-col">
      <TopBar />
      <div className="flex min-h-0 flex-1">
        <LeftPanel />
        <Viewport />
        <RightPanel />
      </div>
      {scriptDialog && <ScriptDialog />}
      {schemeDialog && <SchemeDialog />}
      {datasetDialog !== null && <DatasetDialog name={datasetDialog} />}
    </div>
  );
}
