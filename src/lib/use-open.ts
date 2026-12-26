import { useEffect, useState } from 'react';

/** 展开还是收起，记在本机（key）；initial 为没改过时展不展开 */
export function useOpen(key: string, initial = true) {
  const [open, setOpen] = useState(() => (localStorage.getItem(key) ?? (initial ? '1' : '0')) === '1');
  useEffect(() => localStorage.setItem(key, open ? '1' : '0'), [key, open]);
  return [open, setOpen] as const;
}
