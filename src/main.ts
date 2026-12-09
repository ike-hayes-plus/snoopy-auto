// 阶段三替换为 React 三栏工作台；此处仅占位，供阶段二联调主进程。
import type { SnoopyApi } from '../shared/ipc';

declare global {
  interface Window {
    snoopy: SnoopyApi;
  }
}

const root = document.getElementById('root')!;
root.textContent = '界面将在阶段三实现';
