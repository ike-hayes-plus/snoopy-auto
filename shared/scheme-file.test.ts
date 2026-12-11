import { describe, expect, it } from 'vitest';
import { codeInScheme, parseSchemeFile } from './scheme-file';
import { AppConfigSchema, PackSchema } from './types';

describe('codeInScheme', () => {
  it('列出有代码的脚本（含包里的）与条件里的页面表达式', () => {
    const config = AppConfigSchema.parse({
      scripts: [
        { id: 'a', name: '记录', code: 'snoopy.log(1)' },
        { id: 'b', name: '空的', code: '  ' },
      ],
      flows: [
        {
          id: 'f',
          steps: [
            { id: 's1', type: 'wait', condition: { kind: 'script', expression: 'window.ready' } },
            { id: 's2', type: 'assert', condition: { kind: 'script', expression: '' } },
          ],
        },
      ],
    });
    const pack = PackSchema.parse({ id: 'tools', name: '工具包', scripts: [{ id: 'c', name: '判定', code: 'return 1', timing: 'library' }] });
    expect(codeInScheme(config, [pack])).toEqual({ scripts: ['记录', '工具包 · 判定'], expressions: 1 });
  });

  it('没有代码时为空', () => {
    expect(codeInScheme(AppConfigSchema.parse({}), [])).toEqual({ scripts: [], expressions: 0 });
  });
});

describe('parseSchemeFile', () => {
  it('格式不符时逐项说明', () => {
    expect(() => parseSchemeFile({ format: 'snoopy-scheme', version: 1 })).toThrow(/方案文件格式不符[\s\S]*name/);
  });
});
