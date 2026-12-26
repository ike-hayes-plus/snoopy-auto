/** 配置页各块共用：条目展开、整块折叠、数量、绑定网址的摘要 */
import { useEffect, useState } from 'react';
import { t } from '../../../shared/i18n';
import { useStore } from '../../store';

/** 展开状态：新采集/新建的条目自动展开 */
export function useExpanded(ids: string[]) {
  const { focusId } = useStore();
  const [expanded, setExpanded] = useState<string | null>(null);
  useEffect(() => {
    if (focusId && ids.includes(focusId)) setExpanded(focusId);
    // 只在 focusId 变化时响应
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focusId]);
  const toggle = (id: string) => setExpanded((cur) => (cur === id ? null : id));
  return [expanded, toggle, setExpanded] as const;
}

/** 整块折叠，initial 为默认展不展开（组件、弹窗这些流程固定后很少动，默认折叠）；改过就记在本机（key）。新加了一项、从别处定位到其中一项时自动展开 */
export function useFold(key: string, ids: string[], name: string, initial = false) {
  const { focusId } = useStore();
  const [open, setOpen] = useState(() => (localStorage.getItem(key) ?? (initial ? '1' : '0')) === '1');
  const [seen, setSeen] = useState(ids.length);
  if (seen !== ids.length) {
    setSeen(ids.length);
    if (ids.length > seen) setOpen(true);
  }
  const focused = !!focusId && ids.includes(focusId);
  useEffect(() => {
    if (focused) setOpen(true);
  }, [focused, focusId]);
  useEffect(() => localStorage.setItem(key, open ? '1' : '0'), [key, open]);
  return { open, name, setOpen, onToggle: () => setOpen(!open) };
}

export const Count = ({ n }: { n: number }) => <span className="ml-2 text-[12px] font-normal text-slate-500">{t(`${n} 个`, `${n}`)}</span>;

export const bindingSummary = (pattern: string) => (pattern ? t(`绑定到：${pattern}`, `Bound to: ${pattern}`) : t('未绑定（任意页面）', 'Unbound (any page)'));
