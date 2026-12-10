import { describe, expect, it } from 'vitest';
import { AppConfigSchema, createDefaultConfig, StepSchema } from './types';

describe('AppConfigSchema', () => {
  it('空对象补齐全部缺省值', () => {
    const c = createDefaultConfig();
    expect(c.version).toBe(1);
    expect(c.browser).toMatchObject({ kind: 'builtin', pageMode: 'h5', viewport: { width: 390, height: 844 }, responsive: false, url: '' });
    // 网络默认直连、不检查出口，时区语言跟随系统
    expect(c.browser.network).toMatchObject({ proxy: '', expectCountry: '', timezone: '', language: '' });
    expect(c.popup).toEqual({ autoClose: true, rules: [] });
    expect(c.showMarkers).toBe(true);
  });

  it('步骤嵌套缺省值生效', () => {
    const s = StepSchema.parse({ id: 's1', type: 'click', target: { kind: 'canvas', regionId: 'r1' } });
    expect(s.onFailure).toEqual({ policy: 'abort', retries: 2, retryIntervalMs: 1000 });
    expect(s.autoClosePopup).toBe('inherit');
    expect(s.timeoutMs).toBe(10000);
  });

  it('流程循环与区域缺省值', () => {
    const c = AppConfigSchema.parse({
      flows: [{ id: 'f1', repeat: { mode: 'forever' } }],
      canvasRegions: [{ id: 'r1', rect: { x: 0.1, y: 0.1, w: 0.2, h: 0.2 } }],
    });
    expect(c.flows[0]!.repeat).toEqual({ mode: 'forever', times: 1, intervalMs: 0, fromStepId: '' });
    expect(c.canvasRegions[0]!.clickPoint).toEqual({ x: 0.5, y: 0.5 });
    expect(c.canvasRegions[0]!.binding.matchMode).toBe('exact');
  });

  it('拒绝越界区域', () => {
    expect(
      AppConfigSchema.safeParse({ canvasRegions: [{ id: 'r', rect: { x: 0.9, y: 0, w: 0.2, h: 0.1 } }] }).success,
    ).toBe(false);
  });

  it('编辑中的变量名（空、含花括号）不阻塞保存，缺名补为空', () => {
    const r = AppConfigSchema.parse({ variables: [{ id: 'a', name: '' }, { id: 'b', name: 'a{b' }, { id: 'c' }] });
    expect(r.variables.map((v) => v.name)).toEqual(['', 'a{b', '']);
  });
});
