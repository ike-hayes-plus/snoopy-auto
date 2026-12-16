import { AppConfigSchema, type AppConfig } from '../../shared/types';

const bind = { pattern: '/index.html', matchMode: 'exact' as const };

/** 演示配置：登录 → 自动关广告弹窗 → 等 iframe 内 canvas 倒计时结束 → 点领奖区域 */
export function demoConfig(host: string, overrides: Partial<Record<string, unknown>> = {}): AppConfig {
  return AppConfigSchema.parse({
    browser: { pageMode: 'h5', antiDetect: false, viewport: { width: 390, height: 844 } },
    variables: [
      { id: 'v1', name: 'host', value: host, kind: 'url' },
      { id: 'v2', name: '测试账号', value: 'test_user_01' },
      { id: 'v3', name: '测试密码', value: 'secret', kind: 'secret' },
    ],
    domComponents: [
      { id: 'user', name: '账号框', selector: '#user', binding: bind },
      { id: 'pass', name: '密码框', selector: '#pass', binding: bind },
      { id: 'submit', name: '登录按钮', selector: '#submit', binding: bind },
      { id: 'ad', name: '广告弹窗', selector: '#ad', binding: bind },
      { id: 'adClose', name: '广告关闭', selector: '#ad-close', binding: bind },
      { id: 'status', name: '登录状态', selector: '#status', binding: bind },
    ],
    canvasRegions: [
      {
        id: 'claim',
        name: '领奖按钮',
        framePath: ['#game-frame'],
        canvasSelector: '#game',
        binding: bind,
        rect: { x: 0.25, y: 0.75, w: 0.5, h: 0.1 },
        captureSize: { width: 300, height: 400 },
      },
    ],
    popup: {
      autoClose: true,
      rules: [{ id: 'p1', name: '广告', detect: { kind: 'domVisible', componentId: 'ad' }, close: { kind: 'click', target: { kind: 'dom', componentId: 'adClose' } } }],
    },
    flows: [
      {
        id: 'main',
        name: '登录领奖',
        steps: [
          { id: 's1', type: 'navigate', url: '{{host}}/index.html' },
          { id: 's2', type: 'input', componentId: 'user', value: '{{测试账号}}' },
          { id: 's3', type: 'input', componentId: 'pass', value: '{{测试密码}}' },
          { id: 's4', type: 'click', target: { kind: 'dom', componentId: 'submit' } },
          { id: 's5', type: 'wait', condition: { kind: 'domText', componentId: 'status', pattern: '已登录' } },
          { id: 's6', type: 'wait', timeoutMs: 5000, condition: { kind: 'script', framePath: ['#game-frame'], expression: "window.state === 'ready'" } },
          { id: 's7', type: 'click', target: { kind: 'canvas', regionId: 'claim' } },
          { id: 's8', type: 'wait', timeoutMs: 2000, condition: { kind: 'script', expression: 'window.claims === 1' } },
        ],
      },
    ],
    ...overrides,
  });
}
