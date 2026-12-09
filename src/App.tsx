import { LeftPanel } from './components/LeftPanel';
import { ScriptDialog } from './components/ScriptDialog';
import { RightPanel } from './components/RightPanel';
import { TopBar } from './components/TopBar';
import { Viewport } from './components/Viewport';
import { useStore } from './store';

export function App() {
  const { scriptDialog } = useStore();
  return (
    <div className="flex h-full flex-col">
      <TopBar />
      <div className="flex min-h-0 flex-1">
        <LeftPanel />
        <Viewport />
        <RightPanel />
      </div>
      {scriptDialog && <ScriptDialog />}
    </div>
  );
}
