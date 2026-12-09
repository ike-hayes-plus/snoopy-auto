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
    label: 'WebSocket 数据写入运行数据',
    timing: 'beforeLoad',
    code: `// 把 WebSocket 推送的开局 / 倒计时 / 结算写入运行数据，流程用“等待数据更新”或“运行数据”条件使用
// 需“页面加载前注入”，并在“打开网页”步骤之前应用（或勾选“打开浏览器时自动注入”）
// 运行数据只在内存中，关闭浏览器即清空；ttl 到期自动失效
const NativeWebSocket = window.WebSocket;
window.WebSocket = class extends NativeWebSocket {
  constructor(url, protocols) {
    super(url, protocols);
    this.addEventListener('message', (event) => {
      let msg;
      try {
        msg = JSON.parse(event.data); // 按实际协议解析（二进制、前缀、压缩等需自行处理）
      } catch {
        return;
      }
      // ↓ 以下字段名为示例，按实际协议修改
      if (msg.type === 'newRound') {
        // 倒计时存“截止时间点”，任何时候都能算出剩余时间；开局数据在截止时失效
        const endsAt = Date.now() + msg.countdown * 1000;
        snoopy.set('round', { id: msg.roundId, status: 'open', endsAt }, { ttl: msg.countdown * 1000 });
      } else if (msg.type === 'settle') {
        snoopy.set('settle', { id: msg.roundId, result: msg.result }, { ttl: 60_000 });
      }
    });
  }
};

// 流程示例：
//   等待数据更新：round（超时 60000）
//   断言 · 脚本：data.round.endsAt - Date.now() > 3000   （剩余超过 3 秒才投注）
//   点击 …
//   等待数据更新：settle，勾选“取用后删除”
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
    code: `// 立即执行：return 的值会写入执行日志；步骤中填“返回值存为”可存入运行数据
// 也可读写运行数据：await snoopy.get('round')、await snoopy.set('key', 值, { ttl: 毫秒 })
return { url: location.href, title: document.title };
`,
  },
];
