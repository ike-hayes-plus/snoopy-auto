/**
 * 运行数据的取值与比较（主进程判断条件、界面预览共用）。
 */
import { t } from './i18n';

export const DATA_OPS = ['exists', 'equals', 'contains', 'regex', 'gt', 'gte', 'lt', 'lte'] as const;
export type DataOp = (typeof DATA_OPS)[number];

export function dataOpLabel(): Record<DataOp, string> {
  return {
    exists: t('存在', 'exists'),
    equals: t('等于', 'equals'),
    contains: t('包含', 'contains'),
    regex: t('匹配正则', 'matches regex'),
    gt: t('大于', 'greater than'),
    gte: t('大于等于', 'greater than or equal to'),
    lt: t('小于', 'less than'),
    lte: t('小于等于', 'less than or equal to'),
  };
}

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
        throw new InvalidPatternError(t(`正则无效：${(e as Error).message}`, `Invalid regex: ${(e as Error).message}`));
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
  if (v === undefined) return t('（无）', '(none)');
  const s = toText(v);
  return s.length > max ? `${s.slice(0, max)}…` : s;
}
