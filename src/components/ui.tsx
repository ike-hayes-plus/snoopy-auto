/**
 * 基础控件（深色开发者工具风格）。
 */
import type { ButtonHTMLAttributes, InputHTMLAttributes, ReactNode, SelectHTMLAttributes, TextareaHTMLAttributes } from 'react';
import { useState } from 'react';
import { twMerge } from 'tailwind-merge';
import type { ComponentStatus } from '../../shared/overlay';
import { t } from '../../shared/i18n';

/** 合并类名，后者覆盖冲突的前者（如 w-full 与 w-24） */
export const cx = (...c: (string | false | null | undefined)[]) => twMerge(c.filter(Boolean).join(' '));

type Tone = 'default' | 'primary' | 'success' | 'danger' | 'ghost';

const TONES: Record<Tone, string> = {
  default: 'border-line bg-panel-2 text-slate-200 hover:bg-[#1b2537]',
  primary: 'border-blue-500/60 bg-blue-600 text-white hover:bg-blue-500',
  success: 'border-green-500/60 bg-green-600 text-white hover:bg-green-500',
  danger: 'border-red-500/60 bg-red-600 text-white hover:bg-red-500',
  ghost: 'border-transparent bg-transparent text-slate-400 hover:bg-white/5 hover:text-slate-200',
};

export function Button({ tone = 'default', className, ...p }: ButtonHTMLAttributes<HTMLButtonElement> & { tone?: Tone }) {
  return (
    <button
      type="button"
      {...p}
      className={cx(
        'inline-flex h-8 shrink-0 items-center justify-center gap-1.5 rounded-md border px-3 text-[13px] whitespace-nowrap transition-colors',
        'disabled:cursor-not-allowed disabled:opacity-40',
        TONES[tone],
        className,
      )}
    />
  );
}

export function IconButton({ className, title, ...p }: ButtonHTMLAttributes<HTMLButtonElement> & { title: string }) {
  return (
    <button
      type="button"
      title={title}
      aria-label={title}
      {...p}
      className={cx(
        'inline-flex size-7 shrink-0 items-center justify-center rounded-md text-slate-400 transition-colors',
        'hover:bg-white/8 hover:text-slate-100 disabled:cursor-not-allowed disabled:opacity-30',
        className,
      )}
    />
  );
}

const FIELD = 'h-8 w-full min-w-0 rounded-md border border-line bg-field px-2 text-[13px] text-slate-200 outline-none placeholder:text-slate-600 focus:border-blue-500/70';

export function Input({ className, ...p }: InputHTMLAttributes<HTMLInputElement>) {
  return <input spellCheck={false} {...p} className={cx(FIELD, className)} />;
}

export function NumberInput({
  value,
  onValue,
  className,
  ...p
}: Omit<InputHTMLAttributes<HTMLInputElement>, 'value' | 'onChange'> & { value: number; onValue(v: number): void }) {
  // 输入途中可以是空的（删光旧数字再输新的）：照原样显示，不是数字就不提交，离开时还空着则恢复原值
  const [typing, setTyping] = useState<string | null>(null);
  return (
    <input
      type="number"
      {...p}
      value={typing ?? (Number.isFinite(value) ? value : '')}
      onChange={(e) => {
        setTyping(e.target.value);
        const v = e.target.valueAsNumber;
        if (Number.isFinite(v)) onValue(v);
      }}
      onBlur={(e) => {
        setTyping(null);
        p.onBlur?.(e);
      }}
      className={cx(FIELD, 'px-1.5 tabular-nums', className)}
    />
  );
}

export function TextArea({ className, ...p }: TextareaHTMLAttributes<HTMLTextAreaElement>) {
  return <textarea spellCheck={false} rows={2} {...p} className={cx(FIELD, 'h-auto resize-y py-1.5 font-mono text-[12px]', className)} />;
}

export function Select({ className, children, ...p }: SelectHTMLAttributes<HTMLSelectElement>) {
  return (
    <select {...p} className={cx(FIELD, 'cursor-pointer pr-6', className)}>
      {children}
    </select>
  );
}

export function Toggle({ checked, onChange, label, color = 'green', disabled }: { checked: boolean; onChange(v: boolean): void; label?: string; color?: 'green' | 'blue'; disabled?: boolean }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      title={label}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={cx(
        'relative inline-flex h-5 w-10 shrink-0 items-center rounded-full border transition-colors disabled:opacity-40',
        checked ? (color === 'green' ? 'border-green-500 bg-green-600' : 'border-blue-500 bg-blue-600') : 'border-line bg-[#1d2636]',
      )}
    >
      <span className={cx('absolute text-[10px] font-medium text-white', checked ? 'left-1.5' : 'right-1.5 text-slate-400')}>{checked ? t('开', 'On') : t('关', 'Off')}</span>
      <span className={cx('absolute size-3.5 rounded-full bg-white shadow transition-all', checked ? 'left-[22px]' : 'left-0.5')} />
    </button>
  );
}

export function Segmented<T extends string>({ value, options, onChange, disabled }: { value: T; options: { value: T; label: string }[]; onChange(v: T): void; disabled?: boolean }) {
  return (
    <div className="inline-flex h-8 shrink-0 rounded-md border border-line bg-field p-0.5">
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          disabled={disabled}
          onClick={() => onChange(o.value)}
          className={cx(
            'rounded px-4 text-[13px] transition-colors disabled:cursor-not-allowed',
            value === o.value ? 'bg-[#1e2a40] text-slate-100 shadow-[inset_0_0_0_1px_rgba(96,165,250,.35)]' : 'text-slate-400 hover:text-slate-200',
          )}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

const BADGE = {
  green: 'border-green-500/40 bg-green-500/10 text-green-400',
  amber: 'border-amber-500/40 bg-amber-500/10 text-amber-400',
  red: 'border-red-500/40 bg-red-500/10 text-red-400',
  blue: 'border-blue-500/40 bg-blue-500/10 text-blue-300',
  gray: 'border-line bg-white/5 text-slate-400',
};

export function Badge({ tone = 'gray', children }: { tone?: keyof typeof BADGE; children: ReactNode }) {
  return <span className={cx('inline-flex h-5 shrink-0 items-center gap-1 rounded border px-1.5 text-[11px] whitespace-nowrap', BADGE[tone])}>{children}</span>;
}

function statusInfo(): Record<ComponentStatus, { tone: keyof typeof BADGE; text: string }> {
  return {
    ready: { tone: 'green', text: t('已就绪', 'Ready') },
    notFound: { tone: 'amber', text: t('未就绪', 'Not ready') },
    otherPage: { tone: 'gray', text: t('不在绑定页', 'Not on bound page') },
  };
}

export function StatusBadge({ status }: { status?: ComponentStatus }) {
  if (!status) return <Badge>{t('未连接', 'Not connected')}</Badge>;
  const s = statusInfo()[status];
  return <Badge tone={s.tone}>{s.text}</Badge>;
}

export function Section({ title, actions, children }: { title: ReactNode; actions?: ReactNode; children: ReactNode }) {
  return (
    <section className="border-b border-line px-4 py-3.5">
      <div className="mb-2.5 flex items-center justify-between gap-2">
        <h2 className="text-[14px] font-semibold text-slate-100">{title}</h2>
        <div className="flex items-center gap-1.5">{actions}</div>
      </div>
      {children}
    </section>
  );
}

/** 列表卡片：头部常显，展开后显示编辑器 */
export function Card({ header, expanded, children, accent }: { header: ReactNode; expanded?: boolean; children?: ReactNode; accent?: boolean }) {
  return (
    <div className={cx('rounded-md border bg-panel-2', accent ? 'border-blue-500/50' : 'border-line')}>
      <div className="flex min-h-11 items-center gap-2 px-2.5 py-1.5">{header}</div>
      {expanded && <div className="space-y-2.5 border-t border-line px-2.5 py-2.5">{children}</div>}
    </div>
  );
}

export function Field({ label, children, hint, error }: { label: string; children: ReactNode; hint?: ReactNode; error?: string | null }) {
  return (
    <label className="block">
      <span className="mb-1 block text-[12px] text-slate-400">{label}</span>
      {children}
      {error ? <span className="mt-1 block text-[11px] text-red-400">{error}</span> : hint ? <span className="mt-1 block text-[11px] text-slate-500">{hint}</span> : null}
    </label>
  );
}

export function Check({ checked, onChange, label }: { checked: boolean; onChange(v: boolean): void; label: string }) {
  return (
    <label className="inline-flex cursor-pointer items-center gap-1.5 text-[12px] text-slate-300">
      <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} className="size-3.5 accent-blue-500" />
      {label}
    </label>
  );
}
