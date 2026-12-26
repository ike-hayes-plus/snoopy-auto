/** 一页的左右两列和分隔条。两页都一直挂着，切走只是藏起来：展开的卡片、滚动位置切回来还在 */
import type { ReactNode } from 'react';
import type { ColumnLayout } from '../lib/column-widths';
import { Divider } from './Divider';

const COLUMN = 'flex flex-col border-x border-line bg-panel';

export function Columns({ hidden, layout, left, right }: { hidden: boolean; layout: ColumnLayout; left: ReactNode; right: ReactNode }) {
  return (
    <div className={hidden ? 'hidden' : 'contents'}>
      {layout.mode === 'free' && <Divider kind="view" onChange={layout.set} />}
      <aside style={layout.style.left} className={COLUMN}>
        {left}
      </aside>
      <Divider kind="columns" onChange={layout.set} />
      <aside style={layout.style.right} className={COLUMN}>
        {right}
      </aside>
    </div>
  );
}
