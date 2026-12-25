/**
 * 执行器端到端：用本机 Chrome（无头）跑真实页面，覆盖 iframe 内 canvas、弹窗自动关闭、
 * 遮挡检测、循环、暂停/继续、单步、失败策略。
 */
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { LogEntry, RunnerState } from '../shared/ipc';
import type { StepResult } from '../shared/report';
import { CanvasRegionSchema, DomComponentSchema, FlowSchema, StepSchema, type AppConfig, type Flow } from '../shared/types';
import { launchChrome, type BrowserSession } from '../core/browser/sessions';
import { FlowRunner, type FlowRunnerDeps } from '../core/runner/flow-runner';
import { captureTemplate } from '../core/runner/targets';
import { OcrEngine } from '../core/ocr';
import { RuntimeData } from '../core/runtime-data';
import { startFixtures, type FixtureServers } from './fixtures/server';
import { demoConfig } from './fixtures/demo-config';

let fx: FixtureServers;
beforeAll(async () => {
  fx = await startFixtures();
});
afterAll(() => fx.close());

async function harness(config: AppConfig, extra: Partial<FlowRunnerDeps> = {}) {
  const session: BrowserSession = await launchChrome(config.browser, { headless: true });
  const logs: LogEntry[] = [];
  const states: RunnerState[] = [];
  let cfg = config;
  const runner = new FlowRunner({
    getSession: () => session,
    getConfig: () => cfg,
    screenshotDir: await mkdtemp(join(tmpdir(), 'test-shot-')),
    onLog: (e) => logs.push(e),
    onState: (s) => states.push(s),
    ...extra,
  });
  return {
    session,
    runner,
    logs,
    states,
    text: () => logs.map((l) => `${l.level} ${l.message}`).join('\n'),
    setConfig: (c: AppConfig) => (cfg = c),
    frameEval: <T>(expr: string) => session.page.frames().find((f) => f.url().includes('game.html'))!.evaluate(expr) as Promise<T>,
  };
}

describe.each(['h5', 'web'] as const)('主流程（%s 模式）', (pageMode) => {
  it('登录 → 自动关弹窗 → 等 iframe canvas 倒计时 → 点领奖', async () => {
    const base = demoConfig(fx.host);
    const h = await harness({ ...base, browser: { ...base.browser, pageMode } });
    try {
      await h.runner.start('main');
      expect(await h.session.page.evaluate('window.loggedIn')).toEqual({ u: 'test_user_01', p: 'secret' });
      expect(await h.session.page.evaluate('window.claims')).toBe(1);
      const hits = await h.frameEval<{ type: string; x?: number; y?: number }[]>('window.hits');
      const click = hits.find((x) => x.type === 'click')!;
      // 1.5px 以内（canvas 300×400）
      expect(click.x).toBeCloseTo(0.5, 2);
      expect(click.y).toBeCloseTo(0.8, 2);
      if (pageMode === 'h5') expect(hits.some((x) => x.type === 'touchstart')).toBe(true);
      expect(h.text()).toContain('已关闭弹窗「广告」');
      expect(h.states.at(-1)).toMatchObject({ status: 'idle', stepStatuses: { s1: 'done', s8: 'done' } });
    } finally {
      await h.session.close();
    }
  }, 30_000);
});

describe('弹窗与遮挡', () => {
  it('关闭自动关弹窗时，弹窗遮挡 iframe 里的 canvas 会被识别并失败', async () => {
    const base = demoConfig(fx.host);
    const flow = base.flows[0]!;
    const steps = flow.steps.map((s) => (s.id === 's7' ? { ...s, timeoutMs: 1500 } : s));
    const h = await harness({ ...base, popup: { ...base.popup, autoClose: false }, flows: [{ ...flow, steps }] });
    try {
      await expect(h.runner.start('main')).rejects.toThrow(/被遮挡：div#ad/);
      expect(h.states.at(-1)?.stepStatuses.s7).toBe('failed');
      expect(await h.session.page.evaluate('window.claims')).toBe(0);
    } finally {
      await h.session.close();
    }
  }, 30_000);

  it('步骤级覆盖为“关”时不关弹窗（测试目标就是弹窗）', async () => {
    const base = demoConfig(fx.host);
    const flow = base.flows[0]!;
    const steps = [
      ...flow.steps.slice(0, 4),
      { id: 'w', type: 'wait', name: '', enabled: true, autoClosePopup: 'off', timeoutMs: 2000, onFailure: { policy: 'abort', retries: 2, retryIntervalMs: 0 }, pollIntervalMs: 100, condition: { kind: 'domVisible', componentId: 'ad', negate: false } },
    ].map((x) => StepSchema.parse(x));
    const h = await harness({ ...base, flows: [{ ...flow, steps }] });
    try {
      await h.runner.start('main');
      expect(await h.session.page.evaluate("document.getElementById('ad').classList.contains('show')")).toBe(true);
    } finally {
      await h.session.close();
    }
  }, 30_000);
});

describe('下拉选择与上传文件', () => {
  it.each(['h5', 'web'] as const)('%s：选项晚到也能选（按文字或值）；文件框、隐藏文件框的按钮和 label 都能传', async (pageMode) => {
    const dir = await mkdtemp(join(tmpdir(), 'test-upload-'));
    await writeFile(join(dir, 'a.txt'), 'A');
    await writeFile(join(dir, 'b.txt'), 'B');
    const base = demoConfig(fx.host);
    const dom = (id: string) => DomComponentSchema.parse({ id, name: id, selector: `#${id}` });
    const step = (init: object) => ({ timeoutMs: 1500, ...init });
    const go = { id: 'go', type: 'navigate', url: `${fx.host}/form.html` };
    const flow = (id: string, ...steps: object[]) => FlowSchema.parse({ id, steps: [go, ...steps.map((s, i) => ({ id: `${id}${i}`, ...step(s) }))] });
    const h = await harness({
      ...base,
      browser: { ...base.browser, pageMode },
      variables: [...base.variables, { id: 'dir', name: '目录', value: dir, kind: 'text' }],
      domComponents: [...base.domComponents, ...['city', 'plain', 'hidden', 'pick', 'lab', 'next'].map(dom)],
      flows: [
        flow('ok', { type: 'select', componentId: 'city', option: '上海' }, { type: 'upload', componentId: 'plain', files: '{{目录}}/a.txt' }, { type: 'upload', componentId: 'pick', files: '{{目录}}/a.txt\n{{目录}}/b.txt' }, { type: 'upload', componentId: 'lab', files: '{{目录}}/b.txt' }),
        flow('value', { type: 'select', componentId: 'city', option: 'bj' }),
        flow('missing', { type: 'select', componentId: 'city', option: '广州' }),
        flow('off', { type: 'select', componentId: 'city', option: '停用' }),
        flow('notSelect', { type: 'select', componentId: 'next', option: 'x' }),
        flow('noFile', { type: 'upload', componentId: 'plain', files: '{{目录}}/没有.txt' }),
        flow('fromData', { type: 'upload', componentId: 'plain', files: '{{data.path}}' }),
        flow('noChooser', { type: 'upload', componentId: 'next', files: '{{目录}}/a.txt' }),
      ],
    });
    try {
      await h.runner.start('ok');
      await expect.poll(() => h.session.page.evaluate('window.got')).toEqual({ city: 'sh', plain: ['a.txt:A'], hidden: ['a.txt:A', 'b.txt:B'], byLabel: ['b.txt:B'] });
      await h.runner.start('value');
      expect(await h.session.page.evaluate('window.got.city')).toBe('bj');
      await expect(h.runner.start('missing')).rejects.toThrow('没有选项「广州」，现有：请选择、北京、上海、停用、Tokyo');
      await expect(h.runner.start('off')).rejects.toThrow('选项「停用」不可选');
      await expect(h.runner.start('notSelect')).rejects.toThrow('不是网页自带的下拉框');
      await expect(h.runner.start('noFile')).rejects.toThrow('找不到要上传的文件');
      await expect(h.runner.start('fromData')).rejects.toThrow('不能用运行数据');
      await expect(h.runner.start('noChooser')).rejects.toThrow('没有打开选择文件的窗口');
    } finally {
      await h.session.close();
    }
  }, 40_000);
});

describe('断言', () => {
  it('输入的值、属性、个数、可用 / 勾选 / 焦点；不成立时说明当前情况', async () => {
    const base = demoConfig(fx.host);
    const assert = (id: string, condition: object) => StepSchema.parse({ id, type: 'assert', timeoutMs: 1000, condition });
    const inputs = DomComponentSchema.parse({ id: 'inputs', name: '输入框', selector: 'input' });
    const config: AppConfig = {
      ...base,
      domComponents: [...base.domComponents, inputs],
      flows: [
        FlowSchema.parse({
          id: 'ok',
          steps: [
            { id: 'go', type: 'navigate', url: `${fx.host}/index.html` },
            { id: 'type', type: 'input', componentId: 'user', value: 'alice' },
            assert('a1', { kind: 'domText', componentId: 'user', read: 'value', pattern: 'alice' }),
            assert('a2', { kind: 'domState', componentId: 'user', state: 'focused' }),
            assert('a3', { kind: 'domText', componentId: 'pass', read: 'attr', attr: 'type', pattern: 'password' }),
            assert('a4', { kind: 'domCount', componentId: 'inputs', op: 'eq', count: 2 }),
            assert('a5', { kind: 'domState', componentId: 'submit', state: 'enabled' }),
            assert('a6', { kind: 'domState', componentId: 'pass', state: 'focused', negate: true }),
          ],
        }),
        FlowSchema.parse({ id: 'bad', steps: [{ id: 'go', type: 'navigate', url: `${fx.host}/index.html` }, assert('b1', { kind: 'domCount', componentId: 'inputs', op: 'gte', count: 3 })] }),
      ],
    };
    const h = await harness(config);
    try {
      await h.runner.start('ok');
      expect(Object.values(h.runner.getState().stepStatuses).every((s) => s === 'done')).toBe(true);
      await expect(h.runner.start('bad')).rejects.toThrow('条件不满足：DOM「输入框」 个数至少 3（当前 2 个）');
    } finally {
      await h.session.close();
    }
  }, 30_000);
});

describe('图像模板', () => {
  it('截取模板后：图案移动、画布缩放后仍能找到并点中；换色、不在时找不到', async () => {
    const base = demoConfig(fx.host);
    // 图案在画布像素 (60,60) 起 40×40，画布 400×300
    const region = CanvasRegionSchema.parse({ id: 'star', name: '图案', canvasSelector: '#c', rect: { x: 0.15, y: 0.2, w: 0.1, h: 40 / 300 } });
    const h = await harness({ ...base, canvasRegions: [region] });
    try {
      await h.session.page.goto(`${fx.host}/sprite.html`);
      const template = await captureTemplate({ page: h.session.page, config: { ...base, canvasRegions: [region] } }, region);
      expect(template.canvasWidth).toBe(400);
      const step = (id: string, extra: object) => StepSchema.parse({ id, timeoutMs: 1500, ...extra });
      const flow = (id: string, query: string, steps: object[]) =>
        FlowSchema.parse({ id, steps: [step(`${id}-go`, { type: 'navigate', url: `${fx.host}/sprite.html?${query}` }), ...steps.map((x, i) => step(`${id}-${i}`, x))] });
      const click = { type: 'click', target: { kind: 'canvas', regionId: 'star' } };
      const seen = (negate = false) => ({ type: 'assert', condition: { kind: 'regionImage', regionId: 'star', negate } });
      const withTemplate = (search: 'near' | 'canvas') => ({ ...base, canvasRegions: [{ ...region, template: { ...template, search, threshold: 0.85 } }] });
      const clicks = () => h.session.page.evaluate('window.clicks') as Promise<{ x: number; y: number }[]>;

      h.setConfig({ ...withTemplate('canvas'), flows: [flow('far', 'x=280&y=200', [seen(), click]), flow('small', 'x=150&y=100&w=300', [seen(), click]), flow('hue', 'x=60&y=60&hue=1', [click]), flow('gone', 'x=-1', [seen(true)])] });
      await h.runner.start('far');
      expect((await clicks())[0]!.x).toBeCloseTo(300, -0.5);
      expect((await clicks())[0]!.y).toBeCloseTo(220, -0.5);
      // 画布显示宽度 300（截取时 400）：模板按比例缩小
      await h.runner.start('small');
      expect((await clicks())[0]!.x).toBeCloseTo(170, -0.5);
      expect((await clicks())[0]!.y).toBeCloseTo(120, -0.5);
      await expect(h.runner.start('hue')).rejects.toThrow(/没找到「图案」的图像（最高相似度/);
      await h.runner.start('gone');

      // 区域附近：小幅移动找得到，移出附近范围找不到
      h.setConfig({ ...withTemplate('near'), flows: [flow('near', 'x=85&y=75', [click]), flow('away', 'x=300&y=220', [seen(true)])] });
      await h.runner.start('near');
      expect((await clicks())[0]!.x).toBeCloseTo(105, -0.5);
      await h.runner.start('away');
    } finally {
      await h.session.close();
    }
  }, 60_000);
});

describe('文字识别', () => {
  it('识别数字存入运行数据（去千分位、存数字）；英文、中文条件；识别不符时断言失败', async () => {
    const base = demoConfig(fx.host);
    const region = (id: string, y: number) => CanvasRegionSchema.parse({ id, name: id, canvasSelector: '#c', rect: { x: 0, y, w: 1, h: 1 / 3 } });
    const ocr = new OcrEngine(join(tmpdir(), 'test-ocr-cache'));
    const data = new RuntimeData();
    const step = (id: string, extra: object) => StepSchema.parse({ id, timeoutMs: 20_000, ...extra });
    const flows = [
      FlowSchema.parse({
        id: 'read',
        steps: [
          step('go', { type: 'navigate', url: `${fx.host}/text.html` }),
          step('r1', { type: 'readText', regionId: 'amount', mode: 'digits', saveAs: 'balance' }),
          step('a1', { type: 'assert', condition: { kind: 'data', key: 'balance', op: 'gt', value: '1000' } }),
          step('a2', { type: 'assert', condition: { kind: 'regionText', regionId: 'label', mode: 'eng', pattern: 'Start Game', matchMode: 'contains' } }),
          step('a3', { type: 'assert', condition: { kind: 'regionText', regionId: 'zh', mode: 'chi_sim', pattern: '开始', matchMode: 'contains' } }),
        ],
      }),
      FlowSchema.parse({
        id: 'wrong',
        steps: [step('go', { type: 'navigate', url: `${fx.host}/text.html?amount=88` }), step('a', { type: 'assert', timeoutMs: 1000, condition: { kind: 'regionText', regionId: 'amount', mode: 'digits', pattern: '^1,234', matchMode: 'regex' } })],
      }),
    ];
    const h = await harness({ ...base, canvasRegions: [region('amount', 0), region('label', 1 / 3), region('zh', 2 / 3)], flows }, { ocr: (png, mode) => ocr.read(png, mode), getData: () => data });
    try {
      await h.runner.start('read');
      expect(data.get('balance')?.value).toBe(1234.5);
      expect(h.text()).toContain('识别出 1,234.50，已存入运行数据「balance」');
      await expect(h.runner.start('wrong')).rejects.toThrow(/识别出「88」/);
    } finally {
      await h.session.close();
      await ocr.dispose();
      data.dispose();
    }
  }, 120_000);
});

describe('循环、暂停、单步、失败策略', () => {
  it('无限循环直到满足停止条件', async () => {
    const base = demoConfig(fx.host);
    const loop: Flow = FlowSchema.parse({
      id: 'loop',
      name: '循环领奖',
      steps: [base.flows[0]!.steps.find((s) => s.id === 's7')!],
      repeat: { mode: 'forever', times: 1, intervalMs: 50, stopWhen: { kind: 'script', expression: 'window.claims >= 3', framePath: [], negate: false } },
    });
    const h = await harness({ ...base, flows: [...base.flows, loop] });
    try {
      await h.runner.start('main');
      await h.runner.start('loop');
      expect(await h.session.page.evaluate('window.claims')).toBe(3);
      expect(h.text()).toContain('满足停止条件');
      expect(h.text()).toContain(' · 第 2 轮] 满足停止条件');
      expect(h.text()).not.toContain('第 3 轮]');
    } finally {
      await h.session.close();
    }
  }, 30_000);

  it('暂停期间不推进、不计超时，继续后完成；停止可打断暂停', async () => {
    const base = demoConfig(fx.host);
    const flow: Flow = FlowSchema.parse({
      id: 'sleepy',
      name: '延时',
      steps: [
        { id: 'a', type: 'sleep', durationMs: 600, name: '', enabled: true, autoClosePopup: 'inherit', timeoutMs: 1000, onFailure: { policy: 'abort', retries: 2, retryIntervalMs: 0 } },
        { id: 'b', type: 'sleep', durationMs: 100, name: '', enabled: true, autoClosePopup: 'inherit', timeoutMs: 1000, onFailure: { policy: 'abort', retries: 2, retryIntervalMs: 0 } },
      ],
      repeat: { mode: 'once', times: 1, intervalMs: 0 },
    });
    const h = await harness({ ...base, flows: [flow] });
    try {
      const t0 = Date.now();
      const run = h.runner.start('sleepy');
      await new Promise((r) => setTimeout(r, 200));
      h.runner.pause();
      await new Promise((r) => setTimeout(r, 800));
      expect(h.runner.getState()).toMatchObject({ status: 'paused', stepStatuses: { a: 'running', b: 'pending' } });
      h.runner.resume();
      await run;
      expect(Date.now() - t0).toBeGreaterThanOrEqual(1400);
      expect(h.runner.getState().stepStatuses).toEqual({ a: 'done', b: 'done' });

      // 单步：执行第一步后暂停，再单步执行第二步
      h.runner.step('sleepy');
      await new Promise((r) => setTimeout(r, 900));
      expect(h.runner.getState()).toMatchObject({ status: 'paused', stepStatuses: { a: 'done', b: 'pending' } });
      await h.runner.stop();
      expect(h.runner.getState().status).toBe('idle');
      expect(h.text()).toContain('已停止');
    } finally {
      await h.session.close();
    }
  }, 30_000);

  it('失败暂停：通知并等待人工处理，继续后从失败的步骤重新执行', async () => {
    const base = demoConfig(fx.host);
    const notices: string[] = [];
    const flow = FlowSchema.parse({
      id: 'p', name: '人工', repeat: { mode: 'once', times: 1, intervalMs: 0 },
      steps: [
        { id: 'p1', type: 'assert', timeoutMs: 300, onFailure: { policy: 'pause' }, condition: { kind: 'script', expression: 'window.fixed === true' } },
        { id: 'p2', type: 'assert', timeoutMs: 300, condition: { kind: 'script', expression: 'true' } },
      ],
    });
    const h = await harness({ ...base, flows: [flow] }, { notify: (t, b) => notices.push(`${t}：${b}`) });
    try {
      await h.session.page.goto(`${fx.host}/index.html`);
      const run = h.runner.start('p');
      await expect.poll(() => h.runner.getState().status, { timeout: 5000 }).toBe('paused');
      expect(h.runner.getState()).toMatchObject({ stepStatuses: { p1: 'failed', p2: 'pending' }, error: expect.stringMatching(/等待人工处理/) });
      expect(notices).toEqual([expect.stringMatching(/^流程「人工」等待人工处理：步骤 1/)]);

      // 未处理就继续：再次失败、再次暂停
      h.runner.resume();
      await expect.poll(() => notices.length, { timeout: 5000 }).toBe(2);
      expect(h.runner.getState().status).toBe('paused');

      // 人工处理后继续：从本步重新执行并跑完
      await h.session.page.evaluate('window.fixed = true');
      h.runner.resume();
      await run;
      expect(h.runner.getState()).toMatchObject({ status: 'idle', error: undefined, stepStatuses: { p1: 'done', p2: 'done' } });
      expect(h.text()).toContain('重新执行');
    } finally {
      await h.session.close();
    }
  }, 30_000);

  it('重试耗尽后中止；跳过策略继续执行', async () => {
    const base = demoConfig(fx.host);
    const failing = (id: string, policy: 'retry' | 'skip') => ({
      id, type: 'assert' as const, name: '', enabled: true, autoClosePopup: 'inherit' as const, timeoutMs: 1000,
      onFailure: { policy, retries: 2, retryIntervalMs: 50 },
      condition: { kind: 'script' as const, expression: 'false', framePath: [], negate: false },
    });
    const flow = (id: string, policy: 'retry' | 'skip'): Flow => FlowSchema.parse({
      id, name: id, steps: [failing(`${id}-1`, policy), { ...failing(`${id}-2`, 'skip'), condition: { kind: 'script', expression: 'true', framePath: [], negate: false } }],
      repeat: { mode: 'once', times: 1, intervalMs: 0 },
    });
    const results: StepResult[] = [];
    const k = flow('k', 'skip');
    k.steps.push(StepSchema.parse({ id: 'k-3', type: 'sleep', enabled: false, durationMs: 0 }));
    const h = await harness({ ...base, flows: [flow('r', 'retry'), k] }, { onStep: (r) => results.push(r) });
    try {
      await h.session.page.goto(`${fx.host}/index.html`);
      await expect(h.runner.start('r')).rejects.toThrow(/失败/);
      expect(h.text().match(/重试（第/g)).toHaveLength(2);
      // 报告：重试耗尽的步骤记一次失败，执行了 3 次，带失败截图
      expect(results).toEqual([expect.objectContaining({ flowId: 'r', stepId: 'r-1', index: 0, round: 1, depth: 0, outcome: 'failed', attempts: 3, screenshot: expect.stringMatching(/\.png$/) })]);
      expect(results[0]!.continued).toBeUndefined();
      results.length = 0;
      await h.runner.start('k');
      expect(h.runner.getState().stepStatuses).toEqual({ 'k-1': 'skipped', 'k-2': 'done', 'k-3': 'skipped' });
      // 跳过策略：界面上是“跳过”，报告里是“失败但继续”（软断言）；停用的步骤记为跳过
      expect(results.map((r) => [r.stepId, r.outcome, r.continued ?? false, r.reason ?? ''])).toEqual([
        ['k-1', 'failed', true, expect.stringContaining('')],
        ['k-2', 'done', false, ''],
        ['k-3', 'skipped', false, '已停用'],
      ]);
    } finally {
      await h.session.close();
    }
  }, 30_000);
});
