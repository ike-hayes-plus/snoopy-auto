/**
 * 方案管理：每个方案是一个被测项目的完整配置。新建 / 复制 / 重命名 / 删除 / 导入 / 导出。
 */
import { Copy, Download, FolderOpen, Plus, Trash2, Upload, X } from 'lucide-react';
import { useEffect, useState } from 'react';
import { t } from '../../shared/i18n';
import type { SchemeMeta } from '../../shared/ipc';
import { api } from '../lib/api';
import { useHidePage } from '../lib/hide-page';
import { useStore } from '../store';
import { Badge, Button, cx, IconButton, Input } from './ui';
import { PacksManager } from './packs-ui';

function SchemeRow({ scheme }: { scheme: SchemeMeta }) {
  const { workspace, setWorkspace, applyScheme, setSchemeDialog, runner, run } = useStore();
  const [name, setName] = useState(scheme.name);
  useEffect(() => setName(scheme.name), [scheme.name]);
  const active = scheme.id === workspace.activeId;
  const busy = runner.status !== 'idle';

  const commitName = async () => {
    if (name.trim() === scheme.name) return;
    const ws = await run(() => api().renameScheme(scheme.id, name));
    if (ws) setWorkspace(ws);
    else setName(scheme.name);
  };

  return (
    <div className={cx('flex items-center gap-2 rounded-md border px-2.5 py-2', active ? 'border-blue-500/50 bg-blue-500/10' : 'border-line/70 bg-black/15')}>
      <Input
        aria-label={t('方案名称', 'Scheme name')}
        className="flex-1"
        value={name}
        onChange={(e) => setName(e.target.value)}
        onBlur={() => void commitName()}
        onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()}
      />
      {active ? (
        <Badge tone="blue">{t('当前', 'Current')}</Badge>
      ) : (
        <Button
          className="h-7 px-2.5"
          disabled={busy}
          title={busy ? t('流程运行中，不能切换', "Can't switch while a flow is running") : ''}
          onClick={() => void applyScheme(() => api().switchScheme(scheme.id)).then(() => setSchemeDialog(false))}
        >
          {t('切换', 'Switch')}
        </Button>
      )}
      <IconButton
        title={t('复制为新方案并切换', 'Duplicate as a new scheme and switch to it')}
        disabled={busy}
        onClick={() => void applyScheme(() => api().createScheme(t(`${scheme.name} 副本`, `${scheme.name} copy`), scheme.id))}
      >
        <Copy size={14} />
      </IconButton>
      <IconButton title={t('导出', 'Export')} onClick={() => void run(() => api().exportScheme(scheme.id))}>
        <Upload size={14} />
      </IconButton>
      <IconButton
        title={active ? t('不能删除当前方案', "Can't delete the current scheme") : t('删除', 'Delete')}
        disabled={active}
        onClick={async () => {
          if (
            !confirm(
              t(
                `删除方案「${scheme.name}」？\n文件会改名保留在 schemes 目录中，可手动找回。`,
                `Delete scheme "${scheme.name}"?\nThe file is renamed and kept in the schemes directory, so it can be recovered by hand.`,
              ),
            )
          )
            return;
          const ws = await run(() => api().deleteScheme(scheme.id));
          if (ws) setWorkspace(ws);
        }}
      >
        <Trash2 size={14} />
      </IconButton>
    </div>
  );
}

export function SchemeDialog() {
  useHidePage();
  const { workspace, setWorkspace, applyScheme, setSchemeDialog, runner, run } = useStore();
  const [newName, setNewName] = useState('');
  const busy = runner.status !== 'idle';
  const close = () => setSchemeDialog(false);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setSchemeDialog(false);
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [setSchemeDialog]);

  return (
    <div className="fixed inset-0 z-50 grid place-items-center bg-black/60 p-8" onMouseDown={(e) => e.target === e.currentTarget && close()}>
      <div className="flex max-h-[760px] h-full w-full max-w-[640px] flex-col overflow-hidden rounded-lg border border-line bg-panel shadow-2xl">
        <div className="flex items-center gap-2 border-b border-line px-4 py-3">
          <FolderOpen size={16} className="text-blue-400" />
          <h2 className="text-[15px] font-semibold text-slate-100">{t('方案', 'Schemes')}</h2>
          <IconButton className="ml-auto" title={t('关闭（Esc）', 'Close (Esc)')} onClick={close}>
            <X size={16} />
          </IconButton>
        </div>
        <p className="px-4 pt-3 text-[12px] leading-relaxed text-slate-500">
          {t(
            '每个方案是一个被测项目的完整配置（浏览器、变量、组件、弹窗规则、脚本、流程）。内置浏览器的登录状态按方案隔离；切换方案会关闭浏览器并清空运行数据。',
            'Each scheme is the complete configuration of one project under test (browser, variables, components, popup rules, scripts, flows). The built-in browser keeps a separate login state per scheme; switching schemes closes the browser and clears runtime data.',
          )}
        </p>
        <div className="min-h-0 flex-1 overflow-y-auto px-4 py-3">
          <div className="space-y-1.5">
            {workspace.schemes.map((s) => (
              <SchemeRow key={s.id} scheme={s} />
            ))}
          </div>
          <div className="mt-4 border-t border-line pt-3">
            <PacksManager onEdit={close} />
          </div>
        </div>
        <div className="flex items-center gap-2 border-t border-line px-4 py-3">
          <Input aria-label={t('新方案名称', 'New scheme name')} placeholder={t('新方案名称', 'New scheme name')} value={newName} onChange={(e) => setNewName(e.target.value)} />
          <Button
            tone="primary"
            className="shrink-0"
            disabled={busy || !newName.trim()}
            onClick={() =>
              void applyScheme(() => api().createScheme(newName)).then(() => {
                setNewName('');
                close();
              })
            }
          >
            <Plus size={14} />
            {t('新建空白方案', 'New blank scheme')}
          </Button>
          <Button
            className="shrink-0"
            onClick={async () => {
              const ws = await run(() => api().importScheme());
              if (ws) setWorkspace(ws);
            }}
          >
            <Download size={14} />
            {t('导入', 'Import')}
          </Button>
        </div>
      </div>
    </div>
  );
}
