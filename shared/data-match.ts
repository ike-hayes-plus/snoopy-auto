/**
 * 运行数据的取值与比较（主进程判断条件、界面预览共用）。
 */

export const DATA_OPS = ['exists', 'equals', 'contains', 'regex', 'gt', 'gte', 'lt', 'lte'] as const;
export type DataOp = (typeof DATA_OPS)[number];

export const DATA_OP_LABEL: Record<DataOp, string> = {
  exists: '存在',
  equals: '等于',
  contains: '包含',
  regex: '匹配正则',
  gt: '大于',
  gte: '大于等于',
  lt: '小于',
  lte: '小于等于',
};

/** 数据名：不含空白、点、花括号（点用于字段路径，花括号用于 {{data.xxx}} 引用） */
export const DATA_KEY_PATTERN = /^[^\s.{}]{1,64}$/;

/** 按点分路径取字段，数组用数字下标：round.players.0.name */
export function getPath(value: unknown, path: string): unknown {
  let cur = value;
  for (const part of path.split('.').filter(Boolean)) {
    if (cur === null || typeof cur !== 'object') return undefined;
    cur = (cur as Record<string, unknown>)[part];
  }
  return cur;
}

/** 值转文本：字符串原样，其余 JSON */
export function toText(v: unknown): string {
  if (typeof v === 'string') return v;
  if (v === undefined) return '';
  return JSON.stringify(v) ?? String(v);
}

export class InvalidPatternError extends Error {}

/** 比较；regex 无效时抛 InvalidPatternError */
export function matchValue(v: unknown, op: DataOp, expected: string): boolean {
  if (op === 'exists') return v !== undefined && v !== null;
  if (v === undefined) return false;
  switch (op) {
    case 'equals':
      return toText(v) === expected;
    case 'contains':
      return toText(v).includes(expected);
    case 'regex': {
      let re: RegExp;
      try {
        re = new RegExp(expected);
      } catch (e) {
        throw new InvalidPatternError(`正则无效：${(e as Error).message}`);
      }
      return re.test(toText(v));
    }
    default: {
      const a = typeof v === 'number' ? v : Number(toText(v));
      const b = Number(expected);
      if (!Number.isFinite(a) || !Number.isFinite(b) || expected.trim() === '') return false;
      return op === 'gt' ? a > b : op === 'gte' ? a >= b : op === 'lt' ? a < b : a <= b;
    }
  }
}

/** 日志里展示的值（截断） */
export function preview(v: unknown, max = 120): string {
  if (v === undefined) return '（无）';
  const t = toText(v);
  return t.length > max ? `${t.slice(0, max)}…` : t;
}
