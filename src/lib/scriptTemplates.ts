/**
 * 脚本模板：演示工具本身的能力。某类场景的现成脚本放在包里，由方案引用。
 *
 * 文字（名称、说明、代码里的注释和日志）跟随界面语言：模板对象上用 getter，到读取时才调用 t()，
 * 列表本身可以在模块顶层定义。
 */
import { t } from '../../shared/i18n';
import type { UserScript } from '../../shared/types';
export interface ScriptTemplate {
  label: string;
  group: string;
  timing: UserScript['timing'];
  /** 新建时的脚本名；库为引用名 */
  name?: string;
  code: string;
}

type Bi = [zh: string, en: string];

const general = (o: { label: Bi; timing: UserScript['timing']; name?: Bi; code: Bi }): ScriptTemplate => ({
  get label() {
    return t(...o.label);
  },
  get group() {
    return t('通用', 'General');
  },
  timing: o.timing,
  get name() {
    return o.name && t(...o.name);
  },
  get code() {
    return t(...o.code);
  },
});

export const SCRIPT_TEMPLATES: ScriptTemplate[] = [
  general({
    label: ['WebSocket 收发日志', 'WebSocket traffic log'],
    timing: 'beforeLoad',
    code: [
      `// 拦截页面所有 WebSocket：连接、发送之前、收到之后
// 需“页面加载前注入”，并在“打开网页”步骤之前应用
const NativeWebSocket = window.WebSocket;
window.WebSocket = class extends NativeWebSocket {
  constructor(url, protocols) {
    super(url, protocols);
    auto.log('WS 连接', String(url));
    // 先于页面自己的 onmessage 执行
    this.addEventListener('message', (event) => {
      // 收到消息后：在这里做处理（二进制数据可用 event.data.byteLength 等）
      auto.log('WS 收到', String(event.data).slice(0, 500));
    });
    this.addEventListener('close', (event) => auto.log('WS 关闭', event.code));
  }

  send(data) {
    // 发送之前：可在这里记录或修改 data
    auto.log('WS 发送', String(data).slice(0, 500));
    return super.send(data);
  }
};
`,
      `// Intercept every WebSocket on the page: on connect, before send, after receive
// Needs "Inject before page load", applied before the "Open page" step
const NativeWebSocket = window.WebSocket;
window.WebSocket = class extends NativeWebSocket {
  constructor(url, protocols) {
    super(url, protocols);
    auto.log('WS connected', String(url));
    // Runs before the page's own onmessage
    this.addEventListener('message', (event) => {
      // After receiving: handle the message here (for binary data use event.data.byteLength etc.)
      auto.log('WS received', String(event.data).slice(0, 500));
    });
    this.addEventListener('close', (event) => auto.log('WS closed', event.code));
  }

  send(data) {
    // Before sending: log or modify data here
    auto.log('WS sent', String(data).slice(0, 500));
    return super.send(data);
  }
};
`,
    ],
  }),
  general({
    label: ['WebSocket 数据写入运行数据', 'WebSocket data to runtime data'],
    timing: 'beforeLoad',
    code: [
      `// 把 WebSocket 推送的开局 / 倒计时 / 结算写入运行数据，流程用“等待数据更新”或“运行数据”条件使用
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
        auto.set('round', { id: msg.roundId, status: 'open', endsAt }, { ttl: msg.countdown * 1000 });
      } else if (msg.type === 'settle') {
        auto.set('settle', { id: msg.roundId, result: msg.result }, { ttl: 60_000 });
      }
    });
  }
};

// 流程示例：
//   等待数据更新：round（超时 60000）
//   断言 · 脚本：data.round.endsAt - Date.now() > 3000   （剩余超过 3 秒才操作）
//   点击 …
//   等待数据更新：settle，勾选“取用后删除”
`,
      `// Write round start / countdown / settlement pushed over WebSocket into runtime data;
// flows use them via the "Wait for data update" step or the "Runtime data" condition
// Needs "Inject before page load", applied before the "Open page" step (or check "Inject automatically when the browser opens")
// Runtime data lives only in memory and is cleared when the browser closes; entries expire after their ttl
const NativeWebSocket = window.WebSocket;
window.WebSocket = class extends NativeWebSocket {
  constructor(url, protocols) {
    super(url, protocols);
    this.addEventListener('message', (event) => {
      let msg;
      try {
        msg = JSON.parse(event.data); // Parse per the actual protocol (handle binary, prefixes, compression etc. yourself)
      } catch {
        return;
      }
      // ↓ The field names below are examples; change them to match the actual protocol
      if (msg.type === 'newRound') {
        // Store the countdown as a deadline so the remaining time can be computed at any moment; round data expires at the deadline
        const endsAt = Date.now() + msg.countdown * 1000;
        auto.set('round', { id: msg.roundId, status: 'open', endsAt }, { ttl: msg.countdown * 1000 });
      } else if (msg.type === 'settle') {
        auto.set('settle', { id: msg.roundId, result: msg.result }, { ttl: 60_000 });
      }
    });
  }
};

// Example flow:
//   Wait for data update: round (timeout 60000)
//   Assertion · script: data.round.endsAt - Date.now() > 3000   (act only with more than 3 s left)
//   Click …
//   Wait for data update: settle, check "Delete after use"
`,
    ],
  }),
  general({
    label: ['fetch 请求日志', 'fetch request log'],
    timing: 'beforeLoad',
    code: [
      `// 记录页面的 fetch 请求与响应状态
const nativeFetch = window.fetch;
window.fetch = async (input, init) => {
  const url = typeof input === 'string' ? input : input.url;
  auto.log('fetch 请求', init?.method || 'GET', url);
  const res = await nativeFetch(input, init);
  auto.log('fetch 响应', res.status, url);
  return res;
};
`,
      `// Log the page's fetch requests and response statuses
const nativeFetch = window.fetch;
window.fetch = async (input, init) => {
  const url = typeof input === 'string' ? input : input.url;
  auto.log('fetch request', init?.method || 'GET', url);
  const res = await nativeFetch(input, init);
  auto.log('fetch response', res.status, url);
  return res;
};
`,
    ],
  }),
  general({
    label: ['读取页面状态', 'Read page state'],
    timing: 'now',
    code: [
      `// 立即执行：return 的值会写入执行日志；步骤中填“返回值存为”可存入运行数据
// 也可读写运行数据：await auto.get('round')、await auto.set('key', 值, { ttl: 毫秒 })
return { url: location.href, title: document.title };
`,
      `// Run now: the returned value is written to the run log; fill in "Save result as" in a step to store it in runtime data
// Runtime data can also be read and written: await auto.get('round'), await auto.set('key', value, { ttl: ms })
return { url: location.href, title: document.title };
`,
    ],
  }),
  general({
    label: ['库：示例（取整、限幅）', 'Library: example (round down, clamp)'],
    timing: 'library',
    name: ['示例库', 'Example library'],
    code: [
      `// 库脚本：名称就是引用名，计算脚本中用 lib('名称') 引用
// 用 exports.x = … 导出（也可以 return { … }）；可以再用 lib() 引用别的库
exports.clamp = (x, min, max) => Math.min(max, Math.max(min, x));
exports.floorTo = (x, step) => Math.floor(x / step) * step;
`,
      `// Library script: its name is the reference name; compute scripts reference it with lib('name')
// Export with exports.x = … (or return { … }); a library can itself use lib() to reference other libraries
exports.clamp = (x, min, max) => Math.min(max, Math.max(min, x));
exports.floorTo = (x, step) => Math.floor(x / step) * step;
`,
    ],
  }),
  general({
    label: ['计算：示例（返回点击计划）', 'Compute: example (return a click plan)'],
    timing: 'compute',
    code: [
      `// 计算脚本：在隔离环境中运行，不在被测页面里，不会拖慢页面
// 可用：data（运行数据快照）、vars（变量）、account（当前账号名）、observing（是否观察模式）
//      lib(名称)、log / warn、set(数据名, 值)、await dataset(名称).list / get / add / update
// 返回 decide({ plan, reason }) 或 skip(reason)，存为运行数据后交给“执行点击计划”步骤
const round = data.round;
if (!round) return skip('还没有开局数据');

// const { clamp, floorTo } = lib('示例库');
const plan = [
  { click: '筹码', times: 2 },   // 组件名：DOM 组件或 Canvas 区域的名称
  { click: '提交按钮' },
];
await dataset('记录').add({ round: round.id, account, plan: plan.map((p) => p.click).join('>'), observing });
return decide({ plan, reason: \`第 \${round.id} 局\` });
`,
      `// Compute script: runs in an isolated environment, not in the page under test, so it doesn't slow the page down
// Available: data (runtime data snapshot), vars (variables), account (current account name), observing (whether in observe mode)
//      lib(name), log / warn, set(dataName, value), await dataset(name).list / get / add / update
// Return decide({ plan, reason }) or skip(reason); save it as runtime data and hand it to the "Run click plan" step
const round = data.round;
if (!round) return skip('No round data yet');

// const { clamp, floorTo } = lib('Example library');
const plan = [
  { click: 'Chip', times: 2 },   // Component name: the name of a DOM component or Canvas region
  { click: 'Submit button' },
];
await dataset('Records').add({ round: round.id, account, plan: plan.map((p) => p.click).join('>'), observing });
return decide({ plan, reason: \`Round \${round.id}\` });
`,
    ],
  }),
];
