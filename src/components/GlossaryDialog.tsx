/**
 * 术语解释：一处查所有说明。包里声明的术语、包变量的说明、“选库”变量各选项的说明，加上应用自己的用语；可按分组看，也可搜索。
 */
import { BookOpen, X } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { t } from '../../shared/i18n';
import { useHidePage } from '../lib/hide-page';
import { appGlossary } from '../lib/glossary';
import { useStore } from '../store';
import { libraryChoices, libraryNote } from './packs-ui';
import { cx, IconButton, Input } from './ui';

interface Group {
  title: string;
  items: { term: string; text: string }[];
}

export function GlossaryDialog({ onClose }: { onClose(): void }) {
  useHidePage();
  const { composition, view } = useStore();
  const [query, setQuery] = useState('');
  const [selected, setSelected] = useState<string | null>(null);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const groups = useMemo(() => {
    const out = new Map<string, Group>();
    const add = (title: string, term: string, text: string) => {
      if (!text) return;
      if (!out.has(title)) out.set(title, { title, items: [] });
      out.get(title)!.items.push({ term, text });
    };
    const packs = composition.packs.map((u) => u.pack);
    for (const p of packs) for (const g of p.glossary) add(g.group || p.name || p.id, g.term, g.text);
    for (const p of packs) {
      for (const v of p.variables) {
        if (v.kind !== 'library') continue;
        const prefix = v.prefix ?? '';
        for (const name of libraryChoices(view, prefix)) add(t(`${v.name}的选项`, `${v.name} options`), name.startsWith(prefix) ? name.slice(prefix.length) : name, libraryNote(view, name, prefix).join(' '));
      }
    }
    for (const p of packs) for (const v of p.variables) add(t(`变量（${p.name || p.id}）`, `Variables (${p.name || p.id})`), v.name, v.description ?? '');
    for (const [term, text] of appGlossary()) add(t('本应用', 'This app'), term, text);
    return [...out.values()];
  }, [composition, view]);

  // 搜索时不管选了哪个分组，全部都找；名称对得上的排前面
  const q = query.trim().toLowerCase();
  const shown = q
    ? groups
        .map((g) => {
          const named = g.items.filter((i) => i.term.toLowerCase().includes(q));
          return { ...g, named: named.length, items: [...named, ...g.items.filter((i) => !named.includes(i) && i.text.toLowerCase().includes(q))] };
        })
        .filter((g) => g.items.length)
        .sort((a, b) => Number(b.named > 0) - Number(a.named > 0))
    : groups.filter((g) => selected === null || g.title === selected);
  const total = groups.reduce((n, g) => n + g.items.length, 0);

  const tab = (title: string | null, label: string, count: number) => (
    <button
      key={label}
      type="button"
      aria-pressed={!q && selected === title}
      onClick={() => {
        setQuery('');
        setSelected(title);
      }}
      className={cx('flex w-full items-center gap-2 rounded px-2 py-1.5 text-left text-[12.5px]', !q && selected === title ? 'bg-blue-500/15 text-slate-100' : 'text-slate-400 hover:bg-white/5 hover:text-slate-200')}
    >
      <span className="min-w-0 flex-1 truncate" title={label}>{label}</span>
      <span className="text-[11px] text-slate-500 tabular-nums">{count}</span>
    </button>
  );

  return (
    <div className="fixed inset-0 z-50 grid place-items-center bg-black/60 p-8" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div role="dialog" aria-modal="true" aria-label={t('术语解释', 'Glossary')} className="flex h-full max-h-[760px] w-full max-w-[860px] flex-col overflow-hidden whitespace-normal rounded-lg border border-line bg-panel shadow-2xl">
        <div className="flex items-center gap-2 border-b border-line px-4 py-3">
          <BookOpen size={16} className="shrink-0 text-blue-400" />
          <h2 className="shrink-0 text-[15px] font-semibold text-slate-100">{t('术语解释', 'Glossary')}</h2>
          <Input autoFocus className="ml-3 flex-1" aria-label={t('搜索术语', 'Search glossary')} placeholder={t('搜索，如 变量名、选项名', 'Search, e.g. a variable or option name')} value={query} onChange={(e) => setQuery(e.target.value)} />
          <IconButton title={t('关闭（Esc）', 'Close (Esc)')} onClick={onClose}>
            <X size={16} />
          </IconButton>
        </div>
        <div className="flex min-h-0 flex-1">
          <nav className="w-[190px] shrink-0 space-y-0.5 overflow-y-auto border-r border-line p-2">
            {tab(null, t('全部', 'All'), total)}
            {groups.map((g) => tab(g.title, g.title, g.items.length))}
          </nav>
          <div key={q ? 'search' : selected} className="min-w-0 flex-1 space-y-5 overflow-y-auto px-5 py-4">
            {!shown.length && <p className="text-[13px] text-slate-500">{t(`没有找到「${query.trim()}」`, `Nothing found for "${query.trim()}"`)}</p>}
            {shown.map((g) => (
              <section key={g.title}>
                <h3 className="mb-2 text-[12px] font-medium text-slate-500">{g.title}</h3>
                <dl className="space-y-2.5">
                  {g.items.map((i, k) => (
                    <div key={k}>
                      <dt className="text-[13.5px] font-semibold text-slate-100">{i.term}</dt>
                      <dd className="mt-0.5 text-[13px] leading-relaxed text-slate-300">{i.text}</dd>
                    </div>
                  ))}
                </dl>
              </section>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}
