import type { Account, Variable } from './types';
import { t } from './i18n';

const PLACEHOLDER = /\{\{\s*([^{}]+?)\s*\}\}/g;

/** 变量名的问题（无法引用或会被忽略）；没问题返回 undefined */
export function variableNameIssue(variables: readonly Variable[], index: number): string | undefined {
  const name = variables[index]?.name.trim() ?? '';
  if (!name) return t('变量名为空，无法引用', "Variable name is empty and can't be referenced");
  if (/[{}]/.test(name)) return t('变量名不能包含 { 或 }，否则无法引用', "Variable name can't contain { or }, or it can't be referenced");
  if (variables.findIndex((v) => v.name.trim() === name) < index) return t(`与前面的变量重名，引用 {{${name}}} 时取前面那个`, `Same name as an earlier variable; {{${name}}} refers to the earlier one`);
  return undefined;
}

export interface InterpolateResult {
  text: string;
  /** 未定义的变量名（原样保留在 text 中） */
  missing: string[];
}

/**
 * 替换 {{变量名}}；同名变量取第一个。
 * @param extra 变量中没有时的补充取值（如 {{data.xxx}} 运行数据），返回 undefined 视为未定义
 */
/** 当前账号覆盖后的变量（非空才覆盖） */
export function variablesFor(variables: readonly Variable[], account: Account | null | undefined): Variable[] {
  if (!account) return [...variables];
  return variables.map((v) => (account.values[v.id] ? { ...v, value: account.values[v.id]! } : v));
}

/** 解析当前账号：指定的，否则第一个参与自动换号的，再否则第一个；没有账号时为 null */
export function resolveAccount(accounts: readonly Account[], id: string | null | undefined): Account | null {
  return accounts.find((a) => a.id === id) ?? accounts.find((a) => a.enabled) ?? accounts[0] ?? null;
}

export function interpolate(template: string, variables: readonly Variable[], extra?: (name: string) => string | undefined): InterpolateResult {
  const values = new Map<string, string>();
  for (const v of variables) {
    const key = v.name.trim();
    if (!values.has(key)) values.set(key, v.value);
  }
  const missing = new Set<string>();
  const text = template.replace(PLACEHOLDER, (whole, name: string) => {
    const value = values.get(name) ?? extra?.(name);
    if (value === undefined) {
      missing.add(name);
      return whole;
    }
    return value;
  });
  return { text, missing: [...missing] };
}
