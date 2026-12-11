/**
 * 自动更新的界面：顶栏在下载中、下载好、有新版本（免安装版）时显示提示；「更多」菜单里有当前版本与“检查更新”。
 */
import { Download, RefreshCw, RotateCw } from 'lucide-react';
import { useEffect, useState } from 'react';
import type { UpdateState } from '../../shared/ipc';
import { api } from '../lib/api';
import { useStore } from '../store';
import type { MoreMenuItem } from './MoreMenu';
import { Button } from './ui';

export function useUpdateState(): UpdateState | null {
  const [state, setState] = useState<UpdateState | null>(null);
  useEffect(() => {
    void api().getUpdateState().then(setState);
    return api().onUpdateState(setState);
  }, []);
  return state;
}

/** 顶栏提示：没有要提示的时候不占位置 */
export function UpdateNotice({ state }: { state: UpdateState | null }) {
  const { runner, run } = useStore();
  if (!state?.version) return null;
  if (state.status === 'downloading')
    return (
      <span className="flex shrink-0 items-center gap-1.5 text-[12px] text-slate-400" title="下载完成后可重启更新">
        <Download size={13} className="text-blue-400" />
        正在下载新版本 {state.version} · {state.percent ?? 0}%
      </span>
    );
  if (state.status === 'ready')
    return (
      <Button
        tone="success"
        className="h-7 shrink-0 px-2.5"
        title={`新版本 ${state.version} 已下载：点击重启并更新；不点的话下次退出时自动安装`}
        onClick={() => {
          if (runner.status !== 'idle' && !confirm('流程正在运行，重启会中断它。确定现在重启更新？')) return;
          void run(() => api().installUpdate());
        }}
      >
        <RotateCw size={13} />
        重启更新到 {state.version}
      </Button>
    );
  if (state.status === 'available')
    return (
      <Button className="h-7 shrink-0 px-2.5" title="这个版本不能自动更新，点击打开下载页" onClick={() => void api().openDownloadPage()}>
        <Download size={13} />
        有新版本 {state.version}，去下载
      </Button>
    );
  return null;
}

/** 「更多」菜单里的“关于”分组 */
export function updateMenuItems(state: UpdateState | null, run: (fn: () => Promise<unknown>) => unknown): MoreMenuItem[] {
  if (!state) return [];
  const note = {
    off: '开发版不检查更新',
    idle: state.checkedAt ? '已是最新' : '',
    checking: '正在检查…',
    available: `有新版本 ${state.version}`,
    downloading: `正在下载 ${state.version} · ${state.percent ?? 0}%`,
    ready: `${state.version} 已下载`,
    error: '检查失败',
  }[state.mode === 'off' ? 'off' : state.status];
  return [
    { label: `当前版本 ${state.current}`, note, title: state.status === 'error' ? state.error : undefined },
    {
      icon: <RefreshCw size={14} />,
      label: '检查更新',
      title: state.mode === 'off' ? '开发版不检查更新' : '有新版本时自动下载，下载好后可重启更新',
      disabled: state.mode === 'off' || state.status === 'checking' || state.status === 'downloading',
      onClick: () => void run(() => api().checkForUpdates()),
    },
  ];
}
