/** 顶栏右边：运行状态；采集、录制时换成提示 */
import { Square, X } from 'lucide-react';
import { t } from '../../shared/i18n';
import { useStore, type PickTarget } from '../store';
import { Button, cx } from './ui';

export function RunStatus() {
  const { browser, runner, saveError } = useStore();
  const idle = runner.status === 'idle';
  const statusText = {
    idle: t('就绪', 'Ready'),
    running: t('运行中', 'Running'),
    // 失败暂停策略会带上失败原因
    paused: runner.error ? t('等待人工处理', 'Waiting for manual action') : t('已暂停', 'Paused'),
    stopping: t('正在停止', 'Stopping'),
  }[runner.status];
  // 各层流程的轮次（只跑一轮的层不显示）：（第 3 轮 › 子流程第 12 轮）
  const rounds = runner.status === 'idle' ? [] : runner.stack.filter((f) => f.iteration > 0 && f.totalIterations !== 1);
  const roundOf = (f: (typeof rounds)[number]) => {
    const n = `${f.iteration}${f.totalIterations ? `/${f.totalIterations}` : ''}`;
    return runner.stack.indexOf(f) > 0 ? t(`子流程第 ${n} 轮`, `sub-flow round ${n}`) : t(`第 ${n} 轮`, `round ${n}`);
  };
  const roundList = rounds.map(roundOf).join(' › ');
  const round = rounds.length ? t(`（${roundList}）`, ` (${roundList})`) : '';
  return (
    <span className="flex min-w-16 flex-1 justify-end text-[12.5px]">
      {saveError ? (
        <span className="truncate text-red-400" title={saveError}>
          {t('配置未保存：', 'Config not saved: ')}
          {saveError.split('\n')[0]}
        </span>
      ) : idle && browser.loading ? (
        <span role="status" aria-label={t('加载中', 'Loading')} title={browser.loading} className="truncate text-slate-400">
          {browser.loading}
        </span>
      ) : (
        <span
          className={cx('truncate font-medium', { idle: 'text-slate-200', running: 'text-green-400', paused: 'text-amber-400', stopping: 'text-red-400' }[runner.status])}
          title={`${statusText}${round}${runner.status === 'paused' && runner.error ? `\n${runner.error}` : ''}`}
        >
          {statusText}
          {round}
          {runner.status === 'paused' && runner.error && ` · ${runner.error}`}
        </span>
      )}
    </span>
  );
}

function pickHint(): Record<Exclude<PickTarget['kind'], 'record'>, string> {
  return {
    newDom: t('取色器：在页面中点击要采集的元素', 'Picker: click the element to pick on the page'),
    dom: t('取色器：点击元素以重新采集选择器', 'Picker: click an element to re-pick its selector'),
    newRegion: t('画框采集：在 canvas 上按住拖拽画出区域', 'Draw to pick: drag on the canvas to draw a region'),
    canvasHost: t('点选：点击作为宿主的 canvas', 'Select: click the host canvas'),
  };
}

/** 采集、录制中的提示：占用顶栏右边，这时用不到那边的开关 */
export function PickNotice({ pick }: { pick: PickTarget }) {
  const { cancelPick } = useStore();
  return pick.kind === 'record' ? (
    <span className="flex min-w-0 items-center gap-2 rounded-md border border-red-500/50 bg-red-500/10 py-0.5 pr-1 pl-2.5 text-red-200">
      <span className="size-2 shrink-0 animate-pulse rounded-full bg-red-500" />
      <span className="truncate">{t('录制中：页面上的点击、输入、回车会记成流程的步骤', 'Recording: clicks, typing and Enter on the page become flow steps')}</span>
      <Button className="h-6 shrink-0 px-2" tone="ghost" onClick={() => void cancelPick()}>
        <Square size={12} />
        {t('停止录制', 'Stop recording')}
      </Button>
    </span>
  ) : (
    <span className="flex min-w-0 items-center gap-2 rounded-md border border-amber-500/50 bg-amber-500/10 py-0.5 pr-1 pl-2.5 text-amber-200">
      <span className="truncate">
        {pickHint()[pick.kind]}
        {t('，Esc 取消', '. Esc to cancel')}
      </span>
      <Button className="h-6 shrink-0 px-2" tone="ghost" onClick={() => void cancelPick()}>
        <X size={13} />
        {t('取消', 'Cancel')}
      </Button>
    </span>
  );
}
