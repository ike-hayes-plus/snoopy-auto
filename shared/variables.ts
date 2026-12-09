import type { Variable } from './types';

const PLACEHOLDER = /\{\{\s*([^{}]+?)\s*\}\}/g;

export interface InterpolateResult {
  text: string;
  /** 未定义的变量名（原样保留在 text 中） */
  missing: string[];
}

/** 替换 {{变量名}}；同名变量取第一个。 */
export function interpolate(template: string, variables: readonly Variable[]): InterpolateResult {
  const values = new Map<string, string>();
  for (const v of variables) {
    const key = v.name.trim();
    if (!values.has(key)) values.set(key, v.value);
  }
  const missing = new Set<string>();
  const text = template.replace(PLACEHOLDER, (whole, name: string) => {
    const value = values.get(name);
    if (value === undefined) {
      missing.add(name);
      return whole;
    }
    return value;
  });
  return { text, missing: [...missing] };
}
