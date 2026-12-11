/**
 * 计算脚本沙箱进程的预加载：只暴露一个宿主调用函数，主进程按发送方校验。
 */
import { contextBridge, ipcRenderer } from 'electron';

contextBridge.exposeInMainWorld('__computeHost', (jobId: string, op: string, args: unknown) => ipcRenderer.invoke('compute:call', jobId, op, args));
