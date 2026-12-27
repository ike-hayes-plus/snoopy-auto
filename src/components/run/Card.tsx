/** 运行页的一块：标题（note 是跟在后面的灰字说明）、右边的一句话或按钮、内容；写了 collapsed 的点标题收起、展开，它的值是默认收不收起 */
import { ChevronDown } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { cx } from '../ui';

export function Card({ title, note, aside, collapsed, className, children }: { title: string; note?: string; aside?: ReactNode; collapsed?: boolean; className?: string; children?: ReactNode }) {
  const [open, setOpen] = useState(!collapsed);
  const text = 'text-[13px] font-semibold text-slate-200';
  return (
    <section aria-label={title || undefined} className={cx('space-y-2 rounded-lg border border-line bg-panel-2 px-3 py-2.5', className)}>
      {collapsed !== undefined ? (
        <button type="button" aria-expanded={open} className={cx('flex w-full cursor-pointer items-center gap-1 text-left', text, !open && 'text-slate-400')} onClick={() => setOpen((o) => !o)}>
          <span className="min-w-0 flex-1">{title}</span>
          <ChevronDown size={14} className={cx('shrink-0 text-slate-500', open && 'rotate-180')} />
        </button>
      ) : (
        (title || aside) && (
          <div className="flex items-center gap-2">
            <h3 className={cx('shrink-0', text)}>
              {title}
              {note && <span className="font-normal text-slate-400">{note}</span>}
            </h3>
            {aside && <div className="ml-auto min-w-0 truncate text-[12px] text-slate-400">{aside}</div>}
          </div>
        )
      )}
      {open && children}
    </section>
  );
}
