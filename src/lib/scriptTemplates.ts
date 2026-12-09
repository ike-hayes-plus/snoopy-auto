import type { UserScript } from '../../shared/types';

export interface ScriptTemplate {
  label: string;
  timing: UserScript['timing'];
  code: string;
}

export const SCRIPT_TEMPLATES: ScriptTemplate[] = [
  {
    label: 'WebSocket 收发日志',
    timing: 'beforeLoad',
    code: `// 拦截页面所有 WebSocket：连接、发送之前、收到之后
// 需“页面加载前注入”，并在“打开网页”步骤之前应用
const NativeWebSocket = window.WebSocket;
window.WebSocket = class extends NativeWebSocket {
  constructor(url, protocols) {
    super(url, protocols);
    snoopy.log('WS 连接', String(url));
    // 先于页面自己的 onmessage 执行
    this.addEventListener('message', (event) => {
      // 收到消息后：在这里做处理（二进制数据可用 event.data.byteLength 等）
      snoopy.log('WS 收到', String(event.data).slice(0, 500));
    });
    this.addEventListener('close', (event) => snoopy.log('WS 关闭', event.code));
  }

  send(data) {
    // 发送之前：可在这里记录或修改 data
    snoopy.log('WS 发送', String(data).slice(0, 500));
    return super.send(data);
  }
};
`,
  },
  {
    label: 'fetch 请求日志',
    timing: 'beforeLoad',
    code: `// 记录页面的 fetch 请求与响应状态
const nativeFetch = window.fetch;
window.fetch = async (input, init) => {
  const url = typeof input === 'string' ? input : input.url;
  snoopy.log('fetch 请求', init?.method || 'GET', url);
  const res = await nativeFetch(input, init);
  snoopy.log('fetch 响应', res.status, url);
  return res;
};
`,
  },
  {
    label: '读取页面状态',
    timing: 'now',
    code: `// 立即执行：return 的值会写入执行日志
return { url: location.href, title: document.title };
`,
  },
];
