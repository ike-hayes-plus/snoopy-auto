/**
 * 顶栏的「更多」菜单：不常用的开关与操作按类分组收在这里，顶栏只留常用的。
 * 点外面或按 Esc 关闭；开关项点了不关菜单，操作项点了就关。
 */
import { ChevronDown, Menu } from 'lucide-react';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Button, cx, Toggle } from './ui';
import { t } from '../../shared/i18n';
import { useHidePage } from '../lib/hide-page';

export interface MoreMenuItem {
  label: string;
  icon?: ReactNode;
  title?: string;
  /** 右侧的说明（如状态）；没有 toggle、onClick 的项只显示信息 */
  note?: string;
  toggle?: { checked: boolean; onChange(v: boolean): void };
  onClick?(): void;
  disabled?: boolean;
}

/** className：如窗口宽时隐藏的分组（那时这些项放在顶栏上） */
export function MoreMenu({ sections }: { sections: { title: string; className?: string; items: MoreMenuItem[] }[] }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useHidePage(open);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => !ref.current?.contains(e.target as Node) && setOpen(false);
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    window.addEventListener('mousedown', onDown);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('mousedown', onDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [open]);

  return (
    <div ref={ref} className="relative">
      <Button className="h-7 px-2" aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
        <Menu size={14} className="text-slate-400" />
        {t('更多', 'More')}
        <ChevronDown size={12} className="text-slate-500" />
      </Button>
      {open && (
        <div role="menu" aria-label={t('更多', 'More')} className="absolute top-full right-0 z-40 mt-1 w-[280px] rounded-lg border border-line bg-panel py-1 shadow-2xl">
          {sections.map((s, i) => (
            <div key={s.title} className={cx('py-1', i > 0 && 'border-t border-line', s.className)}>
              <div className="px-3 pt-1 pb-1 text-[11px] text-slate-500">{s.title}</div>
              {s.items.map((it) => {
                const body = (
                  <>
                    <span className="w-4 shrink-0 text-slate-400">{it.icon}</span>
                    <span className="shrink-0">{it.label}</span>
                    {it.note && <span className="ml-auto min-w-0 truncate pl-2 font-mono text-[12px] text-slate-500">{it.note}</span>}
                  </>
                );
                if (it.toggle)
                  return (
                    <div key={it.label} className="flex items-center gap-2 px-3 py-1.5 text-[13px] text-slate-200" title={it.title}>
                      {body}
                      <span className={it.note ? 'shrink-0' : 'ml-auto'}>
                        <Toggle checked={it.toggle.checked} label={it.label} color="blue" onChange={it.toggle.onChange} />
                      </span>
                    </div>
                  );
                if (it.onClick)
                  return (
                    <button
                      key={it.label}
                      type="button"
                      role="menuitem"
                      title={it.title}
                      disabled={it.disabled}
                      className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-[13px] text-slate-200 hover:bg-white/5 disabled:cursor-not-allowed disabled:opacity-40"
                      onClick={() => {
                        setOpen(false);
                        it.onClick!();
                      }}
                    >
                      {body}
                    </button>
                  );
                return (
                  <div key={it.label} className="flex items-center gap-2 px-3 py-1 text-[12.5px] text-slate-400" title={it.note}>
                    {body}
                  </div>
                );
              })}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
