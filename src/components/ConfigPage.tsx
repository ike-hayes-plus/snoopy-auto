/** 配置页：左列是变量、账号、组件、弹窗和保持，右列是流程，底部是日志与数据 */
import type { ColumnLayout } from '../lib/column-widths';
import { useStore } from '../store';
import { AccountsSection } from './config/AccountsSection';
import { CanvasSection } from './config/CanvasSection';
import { DataPane } from './config/DataPane';
import { DomSection } from './config/DomSection';
import { FlowSection } from './config/FlowSection';
import { KeepAliveSection } from './config/KeepAliveSection';
import { PopupSection } from './config/PopupSection';
import { VariablesSection } from './config/VariablesSection';
import { Columns } from './Columns';

export function ConfigPage({ hidden, layout }: { hidden: boolean; layout: ColumnLayout }) {
  // 编辑包时只显示包有的部分（账号、会话保持、对话框处理是方案的设置）
  const { editingPack } = useStore();
  return (
    <Columns
      hidden={hidden}
      layout={layout}
      left={
        <div className="min-h-0 flex-1 overflow-y-auto">
          <VariablesSection />
          {!editingPack && <AccountsSection />}
          <DomSection />
          <CanvasSection />
          <PopupSection />
          {!editingPack && <KeepAliveSection />}
        </div>
      }
      right={
        <>
          <FlowSection />
          {!hidden && <DataPane />}
        </>
      }
    />
  );
}
