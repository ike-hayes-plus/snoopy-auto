import { expect, it } from 'vitest';
import { z } from 'zod';
import { SchemeFileSchema } from './scheme-file';

/**
 * docs/scheme.schema.json：方案文件的 JSON Schema，给编辑器补全和 AI 工具生成方案用。
 * 由 zod schema 生成；改了 shared/types 后跑 `pnpm schema` 更新（本测试保证提交的文件与生成结果一致）。
 */
it('提交的 docs/scheme.schema.json 与 schema 生成结果一致', async () => {
  const schema = z.toJSONSchema(SchemeFileSchema, { io: 'input', unrepresentable: 'any', reused: 'ref' });
  await expect(JSON.stringify({ title: '方案文件（snoopy-scheme）', ...schema }, null, 2) + '\n').toMatchFileSnapshot('../docs/scheme.schema.json');
});
