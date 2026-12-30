/** 运行页：左列挨着画面，是只看的（计分板、状态）；右列是要改的（参数、不常用的高级设置），下面是动态；内容由引用的包的操作面板声明 */
import { useState } from 'react';
import { t } from '../../shared/i18n';
import type { ColumnLayout } from '../lib/column-widths';
import { useStore } from '../store';
import { Columns } from './Columns';
import { CurrentRates } from './Compare';
import { ScoreCard } from './Scoreboard';
import { Feed } from './run/Feed';
import { PanelActions, PanelSections } from './run/PanelCards';
import { Button } from './ui';

export function RunPage({ hidden, layout }: { hidden: boolean; layout: ColumnLayout }) {
  const { composition } = useStore();
  const panels = composition.packs.flatMap(({ pack }) => (pack.panel ? [{ id: pack.id, name: pack.panel.title || pack.name || pack.id, panel: pack.panel }] : []));
  const [selected, setSelected] = useState<string | null>(null);
  const current = panels.find((p) => p.id === selected) ?? panels[0];
  const board = current?.panel.dashboard;
  return (
    <Columns
      hidden={hidden}
      layout={layout}
      left={
        <div key={current?.id} className="min-h-0 flex-1 space-y-2.5 overflow-y-auto p-3">
          <ScoreCard packId={current?.id} spec={board} />
          {current && board?.compare && <CurrentRates packId={current.id} spec={{ ...board, compare: board.compare }} />}
          {current && <PanelSections panel={current.panel} area="status" />}
          {current && <PanelSections panel={current.panel} area="result" />}
        </div>
      }
      right={
        <>
          <div className="min-h-0 flex-1 space-y-2.5 overflow-y-auto p-3">
            {panels.length > 1 && (
              <div className="flex gap-1.5">
                {panels.map((p) => (
                  <Button key={p.id} className="h-6 px-2 text-[12px]" tone={p === current ? 'primary' : 'default'} onClick={() => setSelected(p.id)}>
                    {p.name}
                  </Button>
                ))}
              </div>
            )}
            {current ? <PanelSections key={`${current.id} 参数`} panel={current.panel} area="params" /> : <p className="text-[12px] text-slate-500">{t('引用的包里没有操作面板。', 'None of the referenced packs has a control panel.')}</p>}
            {current && <PanelSections key={`${current.id} 高级`} panel={current.panel} area="advanced" />}
          </div>
          {current && <PanelActions packId={current.id} panel={current.panel} />}
          {!hidden && <Feed />}
        </>
      }
    />
  );
}
