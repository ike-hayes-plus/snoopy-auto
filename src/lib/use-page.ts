/** 现在看哪一页。每个方案各记各的（存在本机）；没选过时，引用的包有操作面板就看运行页，没有就看配置页 */
import { useCallback, useState } from 'react';

export type Page = 'run' | 'config';

const read = (key: string) => {
  const v = localStorage.getItem(key);
  return v === 'run' || v === 'config' ? v : null;
};

/** packId：正在编辑的包。编辑包先看配置页，这期间的切换不记；退出后回到方案原来那页 */
export function usePage(schemeId: string | undefined, hasPanel: boolean, packId: string | null) {
  const key = `page.${schemeId}`;
  const [chosen, setChosen] = useState<Record<string, Page>>({});
  const [editing, setEditing] = useState({ packId, page: 'config' as Page });
  if (editing.packId !== packId) setEditing({ packId, page: 'config' });
  const page = packId ? editing.page : (chosen[key] ?? read(key) ?? (hasPanel ? 'run' : 'config'));
  const setPage = useCallback(
    (next: Page) => {
      if (packId) return setEditing({ packId, page: next });
      localStorage.setItem(key, next);
      setChosen((c) => ({ ...c, [key]: next }));
    },
    [key, packId],
  );
  return { page, setPage };
}
