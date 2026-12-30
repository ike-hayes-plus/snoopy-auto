/** 收起、展开画面的按钮：贴在画面右边，占左列本来就空着的 12 像素，不挡内容；收起后跟着到窗口最左边 */
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { t } from '../../shared/i18n';
import type { ColumnLayout } from '../lib/column-widths';
import { cx } from './ui';

/** needed：现在要看着画面，不能收 */
export function FoldButton({ folded, needed, layout, onClick }: { folded: boolean; needed: boolean; layout: ColumnLayout; onClick(): void }) {
  const title = needed
    ? t('采集、编辑区域、暂停时要看着画面，不能收起', "Can't hide the page while picking, editing a region or paused")
    : folded
      ? t('展开画面', 'Show page')
      : t('收起画面', 'Hide page');
  const Icon = folded ? ChevronRight : ChevronLeft;
  return (
    <div className="relative z-10 w-0 shrink-0">
      <button
        type="button"
        title={title}
        aria-label={title}
        disabled={needed}
        onClick={onClick}
        className={cx(
          'absolute top-1/2 flex h-14 w-3 -translate-y-1/2 items-center justify-center rounded-r-md border border-l-0 border-slate-600 bg-slate-700 text-slate-200 transition-colors',
          'hover:border-blue-400 hover:bg-blue-600 hover:text-white disabled:cursor-not-allowed disabled:opacity-30',
          layout.mode === 'free' ? 'left-1.5' : 'left-0', // 自适应时画面右边先是分隔条
        )}
      >
        <Icon size={12} className="shrink-0" />
      </button>
    </div>
  );
}
