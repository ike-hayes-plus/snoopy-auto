import { describe, expect, it } from 'vitest';
import { blockingIssues, callTree, composeConfig, configToPack, packToConfig, retargetPack } from './packs';
import { listFields } from './schema-walk';
import { AppConfigSchema, PackSchema, type AppConfig, type PackInfo } from './types';
import { variablesFor } from './variables';

describe('引用字段清单', () => {
  /** docs/packs.md 5.2 的清单：位置 → 种类。新增引用字段而忘了标记 meta 时，下面的检查会失败 */
  const expected = [
    // 点击步骤与弹窗规则的关闭动作
    'flows[].steps[]<click>.target<dom>.componentId component',
    'flows[].steps[]<click>.target<canvas>.regionId region',
    'popup.rules[].close<click>.target<dom>.componentId component',
    'popup.rules[].close<click>.target<canvas>.regionId region',
    'flows[].steps[]<input>.componentId component',
    'flows[].steps[]<select>.componentId component',
    'flows[].steps[]<upload>.componentId component',
    'flows[].steps[]<scroll>.containerId component',
    'flows[].steps[]<injectScript>.scriptId script',
    'flows[].steps[]<compute>.scriptId script',
    'flows[].steps[]<readText>.regionId region',
    'flows[].steps[]<runFlow>.flowId flow',
    'flows[].repeat.fromStepId step',
    'flows[].unattended.rules[].restartFromStepId step',
    'flows[].unattended.rules[].resumeScriptId script',
    'keepAlive.scriptId script',
  ];
  const conditionRefs = ['<domVisible>.componentId component', '<domText>.componentId component', '<domCount>.componentId component', '<domState>.componentId component', '<canvasReady>.regionId region', '<regionImage>.regionId region', '<regionText>.regionId region', '<regionColor>.regionId region'];
  /** 条件出现的位置 */
  const conditionAt = [
    'popup.rules[].detect',
    'flows[].steps[]<*>.runIf',
    'flows[].steps[]<wait>.condition',
    'flows[].steps[]<assert>.condition',
    'flows[].steps[]<scroll>.until',
    'flows[].repeat.stopWhen',
    'flows[].unattended.rules[].condition',
  ];

  const refs = listFields(AppConfigSchema)
    .filter((f) => f.meta?.ref)
    .map((f) => `${f.path} ${f.meta!.ref}`);

  it('每个引用字段都在清单里，清单里的都有标记', () => {
    // runIf 在每种步骤上都有：归并成 <*>
    const normalized = new Set(refs.map((r) => r.replace(/steps\[\]<\w+>\.runIf/, 'steps[]<*>.runIf')));
    const want = new Set([...expected, ...conditionAt.flatMap((at) => conditionRefs.map((c) => `${at}${c}`))]);
    expect([...normalized].filter((r) => !want.has(r))).toEqual([]);
    expect([...want].filter((r) => !normalized.has(r))).toEqual([]);
  });

  it('名字像引用（以 Id 结尾）的字符串字段都标了引用', () => {
    // 方案自己的选择，不指向包里的条目
    const ui = new Set(['activeAccountId', 'activeFlowId', 'browser.network.activeProxyId']);
    const unmarked = [...listFields(AppConfigSchema), ...listFields(PackSchema)].filter((f) => /Id$/.test(f.path) && !f.meta?.ref && !ui.has(f.path));
    expect(unmarked.map((f) => f.path)).toEqual([]);
  });
});

const pack = (input: Record<string, unknown>): PackInfo => ({ pack: PackSchema.parse(input), revision: 1 });
const scheme = (input: Record<string, unknown> = {}): AppConfig => AppConfigSchema.parse(input);

const vendor = pack({
  id: 'db',
  name: '示例供应方',
  requires: { bac: '*' },
  variables: [{ id: 'v1', name: '桌号', value: '1' }, { id: 'v2', name: '空值' }, { id: 'v3', name: '多选', kind: 'select', multiple: true, options: ['甲'] }],
  scripts: [
    { id: 's1', name: 'DB 台桌数据', timing: 'beforeLoad', scope: 'top', code: '' },
    { id: 's2', name: '读状态', timing: 'now' },
  ],
  domComponents: [{ id: 'c1', name: '大厅第一桌', selector: '.t', framePath: ['#inner'], binding: { pattern: '/egret/hall', matchMode: 'prefix' } }],
  canvasRegions: [{ id: 'r1', name: '庄', rect: { x: 0, y: 0, w: 0.5, h: 0.5 } }],
  popupRules: [{ id: 'p1', name: '不提交提醒', detect: { kind: 'domVisible', componentId: 'c1' }, close: { kind: 'click', target: { kind: 'dom', componentId: 'c1' } } }],
  flows: [
    {
      id: 'f1',
      name: '进桌观察',
      steps: [
        { id: 'a', type: 'click', target: { kind: 'dom', componentId: 'c1' } },
        { id: 'b', type: 'wait', condition: { kind: 'urlMatch', binding: { pattern: '/egret/game/' } } },
        { id: 'c', type: 'compute', scriptId: 'bac:k1' },
        { id: 'd', type: 'scroll', containerId: '' },
        { id: 'e', type: 'wait', condition: { kind: 'script', expression: 'true', framePath: ['#x'] } },
      ],
      repeat: { mode: 'forever', fromStepId: 'b' },
      unattended: { enabled: true, rules: [{ id: 'u1', condition: { kind: 'canvasReady', regionId: 'r1', negate: true }, restartFromStepId: 'a', action: 'escalate' }] },
    },
  ],
  datasets: ['DB协议'],
});
const game = pack(
  {
    id: 'bac',
    name: '示例游戏',
    variables: [{ id: 'k', name: '倍数', value: '0.5', kind: 'number', min: 0, max: 0.5 }],
    scripts: [{ id: 'k1', name: '回合记录', timing: 'compute' }, { id: 'l1', name: '台桌', timing: 'library' }],
    datasets: ['回合', '对局'],
  },
);

describe('composeConfig', () => {
  it('没有引用包时原样返回同一个对象', () => {
    const c = scheme();
    expect(composeConfig(c, [game]).config).toBe(c);
  });

  it('包里的条目加前缀，包内引用改写，跨包引用保留', () => {
    const { config, issues } = composeConfig(scheme({ packs: [{ id: 'bac' }, { id: 'db' }] }), [game, vendor]);
    expect(issues.filter((i) => i.level === 'error')).toEqual([]);
    const flow = config.flows.find((f) => f.id === 'db:f1')!;
    expect(flow.steps.map((s) => s.id)).toEqual(['db:a', 'db:b', 'db:c', 'db:d', 'db:e']);
    expect(flow.steps[0]).toMatchObject({ target: { componentId: 'db:c1' } });
    expect(flow.steps[2]).toMatchObject({ scriptId: 'bac:k1' });
    expect(flow.steps[3]).toMatchObject({ containerId: '' });
    expect(flow.repeat.fromStepId).toBe('db:b');
    expect(flow.unattended.rules[0]).toMatchObject({ id: 'db:u1', restartFromStepId: 'db:a', condition: { regionId: 'db:r1' } });
    expect(config.popup.rules[0]).toMatchObject({ id: 'db:p1', detect: { componentId: 'db:c1' }, close: { target: { componentId: 'db:c1' } } });
    expect(config.scripts.map((s) => s.id)).toEqual(['bac:k1', 'bac:l1', 'db:s1', 'db:s2']);
    // 入口框架为空：定位不变，加载前脚本仍只在顶层
    expect(config.domComponents[0]!.framePath).toEqual(['#inner']);
    expect(config.scripts.find((s) => s.id === 'db:s1')!.scope).toBe('top');
  });

  it('入口框架：定位、绑定、网址条件、脚本条件、滚动、立即执行的脚本都以入口为基准', () => {
    const { config, issues } = composeConfig(scheme({ packs: [{ id: 'bac' }, { id: 'db', framePath: ['#game'] }] }), [game, vendor]);
    expect(issues).toEqual([expect.objectContaining({ level: 'warn' })]); // 只有“变量没有值”
    expect(config.domComponents[0]).toMatchObject({ framePath: ['#game', '#inner'], binding: { framePath: ['#game'] } });
    expect(config.canvasRegions[0]).toMatchObject({ framePath: ['#game'], binding: { framePath: ['#game'] } });
    const steps = config.flows.find((f) => f.id === 'db:f1')!.steps;
    expect(steps[1]).toMatchObject({ condition: { binding: { framePath: ['#game'] } } });
    expect(steps[3]).toMatchObject({ framePath: ['#game'] });
    expect(steps[4]).toMatchObject({ condition: { framePath: ['#game', '#x'] } });
    expect(config.scripts.find((s) => s.id === 'db:s2')).toMatchObject({ framePath: ['#game'], scope: 'top' });
    expect(config.scripts.find((s) => s.id === 'db:s1')!.scope).toBe('all');
    // 示例游戏包没设入口框架：不变
    expect(config.scripts.find((s) => s.id === 'bac:k1')!.framePath).toEqual([]);
  });

  it('入口框架不为空时，包里的打开网址步骤列为该流程的问题', () => {
    const nav = pack({ id: 'nav', flows: [{ id: 'f', name: '跳转', steps: [{ id: 's', type: 'navigate', url: '/x' }] }] });
    const { issues } = composeConfig(scheme({ packs: [{ id: 'nav', framePath: ['#g'] }] }), [nav]);
    expect(issues).toEqual([expect.objectContaining({ level: 'error', flowId: 'nav:f', message: expect.stringContaining('打开网址') })]);
    expect(blockingIssues({ issues }, ['main'])).toEqual([]);
    expect(blockingIssues({ issues }, ['main', 'nav:f'])).toHaveLength(1);
  });

  it('缺包、requires 没引用、跨包引用没声明、方案 id 占用包前缀', () => {
    const stray = pack({ id: 'x', flows: [{ id: 'f', steps: [{ id: 's', type: 'compute', scriptId: 'bac:k1' }] }] });
    const { issues } = composeConfig(
      scheme({ packs: [{ id: 'db' }, { id: 'nope' }, { id: 'x' }], scripts: [{ id: 'db:mine', name: '冒充' }] }),
      [game, vendor, stray],
    );
    const errors = issues.filter((i) => i.level === 'error').map((i) => i.message);
    expect(errors).toEqual(
      expect.arrayContaining([
        expect.stringContaining('「nope」不存在'),
        expect.stringContaining('需要包「示例游戏」，方案没有引用它'),
        expect.stringContaining('引用了包「bac」的条目，但没有在 requires 里声明'),
        expect.stringContaining('以「db:」开头'),
      ]),
    );
    expect(blockingIssues({ issues }, [])).toHaveLength(errors.length);
  });

  it('requires 的版本范围：本机的版本不在范围内报错；编辑时保留范围，新加的依赖不限版本', () => {
    const lib = pack({ id: 'lib', version: '1.4.0' });
    const user = (range: string) => pack({ id: 'u', requires: { lib: range } });
    const errors = (range: string) => composeConfig(scheme({ packs: [{ id: 'lib' }, { id: 'u' }] }), [lib, user(range)]).issues.map((i) => i.message);
    expect(errors('^1.2.0')).toEqual([]);
    expect(errors('*')).toEqual([]);
    expect(errors('^2.0.0')).toEqual([expect.stringContaining('需要包「lib」^2.0.0，本机的是 1.4.0')]);

    const edited = packToConfig(user('^1.0.0').pack, scheme());
    edited.packs.push({ id: 'other', framePath: [] });
    expect(configToPack(edited, user('^1.0.0').pack).requires).toEqual({ lib: '^1.0.0', other: '*' });
    expect(PackSchema.safeParse({ id: 'v', version: '1.0' }).success).toBe(false);
    expect(PackSchema.safeParse({ id: 'v', requires: { lib: 'latest' } }).success).toBe(false);
  });

  it('同名：库、组件与区域、数据集', () => {
    const other = pack({ id: 'o', scripts: [{ id: 'l', name: '台桌', timing: 'library' }], canvasRegions: [{ id: 'r', name: '庄', rect: { x: 0, y: 0, w: 1, h: 1 } }], datasets: ['回合'] });
    const { issues } = composeConfig(scheme({ packs: [{ id: 'bac' }, { id: 'db' }, { id: 'o' }], domComponents: [{ id: 'c', name: '庄' }] }), [game, vendor, other]);
    const text = issues.map((i) => `${i.level} ${i.message}`);
    expect(text).toEqual(
      expect.arrayContaining([
        expect.stringMatching(/^warn .*名为「台桌」的库/),
        expect.stringMatching(/^warn 方案和包「示例供应方」都有名为「庄」的组件或区域/),
        expect.stringMatching(/^error .*名为「回合」的数据集/),
      ]),
    );
  });

  it('变量：方案同名变量提供取值，合并后用包的 id，账号按这个 id 覆盖；两个包同名报错', () => {
    const c = scheme({
      packs: [{ id: 'bac' }, { id: 'db' }],
      variables: [
        { id: 'mine', name: '倍数', value: '0.25' },
        { id: 'pw', name: '密码', value: 'x' },
      ],
      accounts: [{ id: 'a', values: { 'bac:k': '0.1' } }],
    });
    const { config, issues } = composeConfig(c, [game, vendor]);
    expect(config.variables.map((v) => [v.id, v.name, v.value])).toEqual([
      ['pw', '密码', 'x'],
      ['bac:k', '倍数', '0.25'],
      ['db:v1', '桌号', '1'],
      ['db:v2', '空值', ''],
      ['db:v3', '多选', ''], // 一个都不选是正常的，不提示
    ]);
    expect(config.variables[1]).toMatchObject({ kind: 'number', max: 0.5 });
    expect(variablesFor(config.variables, c.accounts[0]).find((v) => v.id === 'bac:k')!.value).toBe('0.1');
    expect(issues).toEqual([{ level: 'warn', message: '包「示例供应方」的变量「空值」还没有设置值' }]);

    const dup = pack({ id: 'd2', variables: [{ id: 'x', name: '桌号' }] });
    expect(composeConfig(scheme({ packs: [{ id: 'bac' }, { id: 'db' }, { id: 'd2' }] }), [game, vendor, dup]).issues.map((i) => i.message)).toContain('包「db」和包「d2」都声明了变量「桌号」');
  });

  it('输入不变时结果可缓存：合成本身每次新建，由调用方按输入缓存', () => {
    const c = scheme({ packs: [{ id: 'bac' }] });
    expect(composeConfig(c, [game]).config).not.toBe(c);
  });
});

describe('callTree', () => {
  const flows = (calls: Record<string, string[]>) =>
    scheme({ flows: Object.entries(calls).map(([id, sub]) => ({ id, name: id, steps: sub.map((f, i) => ({ id: `${id}${i}`, type: 'runFlow', flowId: f })) })) });

  it('展开会执行到的流程', () => {
    expect(callTree(flows({ a: ['b', 'c'], b: ['c'], c: [] }), 'a')).toEqual({ flowIds: ['a', 'b', 'c'], error: undefined });
  });

  it('循环、过深、不存在、没选流程', () => {
    expect(callTree(flows({ a: ['b'], b: ['a'] }), 'a').error).toContain('循环调用：a → b → a');
    expect(callTree(flows({ a: ['b'], b: ['c'], c: ['d'], d: [] }), 'a').error).toContain('超过 3 层');
    expect(callTree(flows({ a: ['zz'] }), 'a').error).toContain('不存在');
    expect(callTree(flows({ a: [''] }), 'a').error).toContain('没有选择流程');
  });
});

describe('retargetPack / packToConfig', () => {
  it('复制为本地包后，方案里的引用改指副本', () => {
    const c = scheme({
      packs: [{ id: 'bac' }, { id: 'db', framePath: ['#g'] }],
      flows: [{ id: 'main', steps: [{ id: 's', type: 'runFlow', flowId: 'db:f1' }, { id: 't', type: 'compute', scriptId: 'bac:k1' }] }],
      accounts: [{ id: 'a', values: { 'db:v1': '9' } }],
      activeFlowId: 'db:f1',
    });
    const next = retargetPack(c, 'db', 'db-local');
    expect(next.packs).toEqual([{ id: 'bac', framePath: [] }, { id: 'db-local', framePath: ['#g'] }]);
    expect(next.flows[0]!.steps.map((s) => ('flowId' in s ? s.flowId : 'scriptId' in s ? s.scriptId : ''))).toEqual(['db-local:f1', 'bac:k1']);
    expect(next.accounts[0]!.values).toEqual({ 'db-local:v1': '9' });
    expect(next.activeFlowId).toBe('db-local:f1');
  });

  it('包当作方案配置编辑，写回后内容不变', () => {
    const base = scheme({ browser: { url: 'https://k8' } });
    const asConfig = packToConfig(vendor.pack, base);
    expect(asConfig.packs).toEqual([{ id: 'bac', framePath: [] }]);
    expect(asConfig.browser.url).toBe('https://k8');
    expect(configToPack(asConfig, vendor.pack)).toEqual(vendor.pack);
  });
});
