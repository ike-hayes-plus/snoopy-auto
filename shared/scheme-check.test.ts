import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parseSchemeFile } from './scheme-file';
import { checkScheme } from './scheme-check';
import { PackSchema } from './types';

const file = (config: unknown, packs: unknown[] = []) => parseSchemeFile({ format: 'snoopy-scheme', version: 1, name: '测试', config, packs });

describe('检查方案文件', () => {
  it('docs/examples 里的示例方案没有问题', async () => {
    const json = JSON.parse(await readFile(join(import.meta.dirname, '../docs/examples/login.scheme.json'), 'utf8'));
    expect(checkScheme(parseSchemeFile(json))).toEqual([]);
  });

  it('报出不存在的引用、循环调用、缺选择器、没选对象的步骤', () => {
    const issues = checkScheme(
      file({
        domComponents: [{ id: 'a', name: '按钮', selector: '' }],
        flows: [
          {
            id: 'f',
            name: '主流程',
            repeat: { fromStepId: 'zz' },
            steps: [
              { id: 's1', type: 'click', target: { kind: 'dom', componentId: 'missing' } },
              { id: 's2', type: 'wait', condition: { kind: 'canvasReady', regionId: 'r' } },
              { id: 's3', type: 'input', componentId: '' },
              { id: 's4', type: 'runFlow', flowId: 'f' },
            ],
          },
        ],
        popup: { rules: [{ id: 'p', name: '广告', detect: { kind: 'domVisible', componentId: 'gone' }, close: { kind: 'key', key: 'Escape' } }] },
        keepAlive: { action: 'script', scriptId: 'nope' },
      }),
    );
    expect(issues.map((i) => `${i.level} ${i.where}：${i.message}`)).toEqual([
      'error 流程「主流程」：流程循环调用：主流程 → 主流程',
      'error 流程「主流程」第 1 步：引用的DOM 组件不存在（missing）',
      'error 流程「主流程」第 2 步：引用的Canvas 区域不存在（r）',
      'error 流程「主流程」：引用的步骤不存在（zz）',
      'error 弹窗规则「广告」：引用的DOM 组件不存在（gone）',
      'error 方案设置：引用的脚本不存在（nope）',
      'warn DOM 组件「按钮」：没有选择器，运行到它时会失败（需要在页面上采集或填写）',
      'warn 流程「主流程」第 3 步：没有选择要操作的对象',
    ]);
  });

  it('引用的包：方案文件带的或本机已有的都算；都没有时报错', () => {
    const config = { packs: [{ id: 'lib' }], flows: [{ id: 'f', steps: [{ id: 's', type: 'runFlow', flowId: 'lib:inner' }] }] };
    const lib = { id: 'lib', name: '库', flows: [{ id: 'inner', name: '包里的流程' }] };
    expect(checkScheme(file(config, [lib]))).toEqual([]);
    expect(checkScheme(file(config), [PackSchema.parse(lib)])).toEqual([]);
    expect(checkScheme(file(config)).map((i) => i.message)).toEqual(expect.arrayContaining(['引用的包「lib」不存在']));
  });
});
