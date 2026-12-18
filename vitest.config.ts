import { defineConfig } from 'vitest/config';
import { injectScriptPlugin } from './build/inject-plugin.ts';

/**
 * 端到端测试分快慢两组：推送 main 只跑快的（pnpm test:e2e），慢的与快的一起在 PR、每天夜间、手动触发和发版前跑（pnpm test:e2e:full）。
 * 慢组：启动整个 Electron 应用的、拟人输入（鼠标轨迹、逐字键入本来就慢）、无人值守恢复（等退避与卡死检测）、代理。
 */
const SLOW_E2E = [
  'tests/ui.e2e.test.ts',
  'tests/electron.e2e.test.ts',
  'tests/login-state.e2e.test.ts',
  'tests/humanize.e2e.test.ts',
  'tests/unattended.e2e.test.ts',
  'tests/proxy.e2e.test.ts',
  'tests/research.e2e.test.ts',
];

/** GitHub 的 Mac 机器忙时比平时慢好几倍，默认的每条 5 秒、每次等待 1 秒不够 */
const E2E_TIMEOUTS = { testTimeout: 30_000, hookTimeout: 30_000, expect: { poll: { timeout: 10_000 } } };

export default defineConfig({
  plugins: [injectScriptPlugin(import.meta.dirname)],
  test: {
    setupFiles: ['tests/setup-lang.ts'],
    projects: [
      { extends: true, test: { name: 'unit', include: ['shared/**/*.test.ts', 'electron/**/*.test.ts', 'core/**/*.test.ts', 'src/**/*.test.ts'] } },
      { extends: true, test: { name: 'e2e', ...E2E_TIMEOUTS, include: ['tests/**/*.e2e.test.ts'], exclude: SLOW_E2E } },
      { extends: true, test: { name: 'e2e-slow', ...E2E_TIMEOUTS, include: SLOW_E2E } },
    ],
  },
});
