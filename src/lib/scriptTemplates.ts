/**
 * 脚本模板。“通用”演示工具本身的能力；“场景示例”是为某类使用场景准备的可改示例（不属于工具功能），
 * 代码放在 templates/ 下的独立文件里，测试直接运行同一份代码。
 */
import type { UserScript } from '../../shared/types';
import adapter from './templates/adapter.js?raw';
import backtest from './templates/backtest.js?raw';
import chips from './templates/chips.js?raw';
import kelly from './templates/kelly.js?raw';
import payout from './templates/payout.js?raw';
import probability from './templates/probability.js?raw';
import roads from './templates/roads.js?raw';
import settle from './templates/settle.js?raw';
import signals from './templates/signals.js?raw';
import stats from './templates/stats.js?raw';
import strategyLib from './templates/strategy-lib.js?raw';
import strategy from './templates/strategy.js?raw';
import tableWs from './templates/table-ws.js?raw';

export interface ScriptTemplate {
  label: string;
  group: string;
  timing: UserScript['timing'];
  /** 新建时的脚本名；库为引用名 */
  name?: string;
  code: string;
}

const BACCARAT = '场景示例 · 百家乐';

const GENERAL: Omit<ScriptTemplate, 'group'>[] = [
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
  {
    label: '库：示例（取整、限幅）',
    timing: 'library',
    name: '示例库',
    code: `// 库脚本：名称就是引用名，计算脚本中用 lib('名称') 引用
// 用 exports.x = … 导出（也可以 return { … }）；可以再用 lib() 引用别的库
exports.clamp = (x, min, max) => Math.min(max, Math.max(min, x));
exports.floorTo = (x, step) => Math.floor(x / step) * step;
`,
  },
  {
    label: '计算：示例（返回点击计划）',
    timing: 'compute',
    code: `// 计算脚本：在隔离环境中运行，不在被测页面里，不会拖慢页面
// 可用：data（运行数据快照）、vars（变量）、account（当前账号名）、observing（是否观察模式）
//      lib(名称)、log / warn、set(数据名, 值)、await dataset(名称).list / get / add / update
// 返回 decide({ plan, reason }) 或 skip(reason)，存为运行数据后交给“执行点击计划”步骤
const round = data.round;
if (!round) return skip('还没有开局数据');

// const { clamp, floorTo } = lib('示例库');
const plan = [
  { click: '筹码', times: 2 },   // 组件名：DOM 组件或 Canvas 区域的名称
  { click: '下注按钮' },
];
await dataset('记录').add({ round: round.id, account, plan: plan.map((p) => p.click).join('>'), observing });
return decide({ plan, reason: \`第 \${round.id} 局\` });
`,
  },
];

export const SCRIPT_TEMPLATES: ScriptTemplate[] = [
  ...GENERAL.map((t) => ({ ...t, group: '通用' })),
  ...(
    [
      { label: '页面：WebSocket 写入台桌数据', timing: 'beforeLoad', name: '台桌数据', code: tableWs },
      { label: '库：台桌适配（统一数据格式）', timing: 'library', name: '台桌适配', code: adapter },
      { label: '库：派彩规则（赔率、结算）', timing: 'library', name: '派彩规则', code: payout },
      { label: '库：胜率（按牌靴精确计算）', timing: 'library', name: '胜率', code: probability },
      { label: '库：凯利（建议注码）', timing: 'library', name: '凯利', code: kelly },
      { label: '库：筹码（金额取整、拆分）', timing: 'library', name: '筹码', code: chips },
      { label: '库：路单（大路、下三路、问路）', timing: 'library', name: '路单', code: roads },
      { label: '库：形态（跟龙、单跳、跟庄跟闲）', timing: 'library', name: '形态', code: signals },
      { label: '库：策略（选边与注码，实盘与回测共用）', timing: 'library', name: '策略', code: strategyLib },
      { label: '库：统计（胜率、回撤、连赢连输）', timing: 'library', name: '统计', code: stats },
      { label: '计算：下注决策', timing: 'compute', name: '下注决策', code: strategy },
      { label: '计算：开奖结算', timing: 'compute', name: '开奖结算', code: settle },
      { label: '计算：回测（模拟发牌或开奖记录）', timing: 'compute', name: '回测', code: backtest },
    ] satisfies Omit<ScriptTemplate, 'group'>[]
  ).map((t) => ({ ...t, group: BACCARAT })),
];

const LIB_REF = /\blib\(\s*(['"`])(.+?)\1\s*\)/g;

/** 代码（及其引用的库，逐层）用到、脚本库中还没有、有对应模板的库 */
export function missingLibraries(code: string, scripts: Pick<UserScript, 'name' | 'timing'>[]): ScriptTemplate[] {
  const have = new Set(scripts.filter((s) => s.timing === 'library').map((s) => s.name.trim()));
  const out: ScriptTemplate[] = [];
  const queue = [code];
  for (let c = queue.pop(); c !== undefined; c = queue.pop()) {
    for (const m of c.matchAll(LIB_REF)) {
      const t = SCRIPT_TEMPLATES.find((t) => t.timing === 'library' && t.name === m[2]);
      if (!t || have.has(t.name!)) continue;
      have.add(t.name!);
      out.push(t);
      queue.push(t.code);
    }
  }
  return out;
}
