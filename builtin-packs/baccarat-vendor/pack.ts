/**
 * 内置包「百家乐 · 示例厂商」：写新厂商包的起点。页面脚本按约定写运行数据 table，子流程「观察开奖」每局开奖后运行「开奖记录」。
 * 复制为本地包后按实际协议修改。
 */
import tableWs from './table-ws.js?raw';

const step = (id: string, init: Record<string, unknown>) => ({ id, ...init });

export default {
  id: 'baccarat-vendor',
  name: '百家乐 · 示例厂商',
  description: '示例：WebSocket 写入台桌数据 + 子流程「观察开奖」。复制为本地包，按实际协议改页面脚本，按实际页面采集进桌、提醒等组件',
  requires: ['baccarat'],
  scripts: [{ id: 'table-ws', name: '台桌数据', timing: 'beforeLoad', autoInject: true, code: tableWs }],
  flows: [
    {
      id: 'watch',
      name: '观察开奖',
      repeat: { mode: 'forever' },
      steps: [
        step('wait-result', { name: '等开奖', type: 'wait', condition: { kind: 'data', key: 'table', path: 'status', op: 'equals', value: 'result' }, timeoutMs: 0, pollIntervalMs: 200 }),
        step('record', { name: '记录开奖', type: 'compute', scriptId: 'baccarat:record' }),
        step('wait-next', { name: '等下一局', type: 'wait', condition: { kind: 'data', key: 'table', path: 'status', op: 'equals', value: 'result', negate: true }, timeoutMs: 0, pollIntervalMs: 200 }),
      ],
    },
  ],
};
