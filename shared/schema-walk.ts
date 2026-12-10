/**
 * 按 zod schema 遍历数据：找到标记为引用（meta.ref）或 iframe 路径（meta.frame）的字段并改写。
 * 合成包（加前缀、加入口框架）和“复制为本地包”（换包 id）都用它，不在各处手写字段清单。
 * 只改有变化的分支（写时复制），没有改动时返回原对象。
 */
import { z } from 'zod';
import type { FieldMeta, RefKind } from './types';

export interface Visitor {
  /** 引用字段（非空时调用），返回新的 id */
  ref?(kind: RefKind, id: string): string;
  /** iframe 路径字段，返回新的路径 */
  frame?(path: string[]): string[];
}

/** zod 内部定义：只取遍历需要的部分 */
interface Def {
  type: string;
  innerType?: Schema;
  element?: Schema;
  shape?: Record<string, Schema>;
  options?: Schema[];
  discriminator?: string;
  valueType?: Schema;
  values?: unknown[];
}
interface Schema {
  _zod: { def: Def; propValues?: Record<string, Set<unknown>> };
}

const WRAPPERS = new Set(['default', 'prefault', 'optional', 'nullable', 'readonly', 'catch', 'nonoptional']);

const metaOf = (s: Schema): FieldMeta | undefined => z.globalRegistry.get(s as unknown as z.ZodType) as FieldMeta | undefined;
const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

/** 判别联合中与值匹配的分支 */
function optionFor(def: Def, value: Record<string, unknown>): Schema | undefined {
  const key = def.discriminator;
  if (!key) return undefined;
  return def.options?.find((o) => {
    const values = o._zod.propValues?.[key] ?? new Set(o._zod.def.shape?.[key]?._zod.def.values ?? []);
    return values.has(value[key]);
  });
}

function go(s: Schema, value: unknown, v: Visitor): unknown {
  const meta = metaOf(s);
  if (meta?.ref) return typeof value === 'string' && value && v.ref ? v.ref(meta.ref, value) : value;
  if (meta?.frame) return Array.isArray(value) && v.frame ? v.frame(value as string[]) : value;
  const def = s._zod.def;
  if (WRAPPERS.has(def.type)) return value === undefined || value === null ? value : go(def.innerType!, value, v);
  switch (def.type) {
    case 'object': {
      if (!isObject(value)) return value;
      let out = value;
      for (const [key, child] of Object.entries(def.shape!)) {
        if (!(key in value)) continue;
        const next = go(child, value[key], v);
        if (next !== value[key]) {
          if (out === value) out = { ...value };
          out[key] = next;
        }
      }
      return out;
    }
    case 'array': {
      if (!Array.isArray(value)) return value;
      let out = value;
      value.forEach((item, i) => {
        const next = go(def.element!, item, v);
        if (next !== item) {
          if (out === value) out = [...value];
          out[i] = next;
        }
      });
      return out;
    }
    case 'union': {
      if (!isObject(value)) return value;
      const option = optionFor(def, value);
      return option ? go(option, value, v) : value;
    }
    case 'record': {
      if (!isObject(value)) return value;
      let out = value;
      for (const [key, item] of Object.entries(value)) {
        const next = go(def.valueType!, item, v);
        if (next !== item) {
          if (out === value) out = { ...value };
          out[key] = next;
        }
      }
      return out;
    }
    default:
      return value;
  }
}

/** 按 schema 改写 value 中的引用与 iframe 路径 */
export function walk<T>(schema: z.ZodType, value: T, visitor: Visitor): T {
  return go(schema as unknown as Schema, value, visitor) as T;
}

export interface FieldInfo {
  /** 点分路径；数组元素为 []，判别联合分支为 <判别值> */
  path: string;
  type: string;
  meta?: FieldMeta;
}

/** 列出 schema 里所有叶子字段（测试用：核对引用字段清单） */
export function listFields(schema: z.ZodType): FieldInfo[] {
  const out: FieldInfo[] = [];
  const visit = (s: Schema, path: string) => {
    const meta = metaOf(s);
    const def = s._zod.def;
    if (meta) {
      let inner = s;
      while (WRAPPERS.has(inner._zod.def.type)) inner = inner._zod.def.innerType!;
      out.push({ path, type: inner._zod.def.type, meta });
      return;
    }
    if (WRAPPERS.has(def.type)) return visit(def.innerType!, path);
    switch (def.type) {
      case 'object':
        for (const [key, child] of Object.entries(def.shape!)) visit(child, path ? `${path}.${key}` : key);
        return;
      case 'array':
        return visit(def.element!, `${path}[]`);
      case 'record':
        return visit(def.valueType!, `${path}{}`);
      case 'union':
        for (const o of def.options!) {
          const tag = def.discriminator ? [...(o._zod.propValues?.[def.discriminator] ?? [])].join('|') : '';
          visit(o, `${path}<${tag}>`);
        }
        return;
      default:
        out.push({ path, type: def.type });
    }
  };
  visit(schema as unknown as Schema, '');
  return out;
}
