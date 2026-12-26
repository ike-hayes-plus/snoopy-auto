/** 操作面板的取值与分块，和界面无关 */
import { t } from './i18n';
import type { PanelArea, PanelReadout, PanelSection } from './types';

/** 这一块放在运行页的哪一部分：包没写时，默认收起的算高级，能改的算参数，统计算成绩，只显示数据的算状态 */
export function areaOf(s: PanelSection): PanelArea {
  return s.area ?? (s.collapsed ? 'advanced' : s.controls.length || s.paramsOf ? 'params' : s.stats ? 'result' : 'status');
}

/**
 * 从运行数据的预览里取一个字段；没有这个字段、或值为 null 时返回 undefined。
 * 预览是 JSON，过长时截断、解析不了：取整个值就原样返回，取字段则说明数据过长
 */
export function readField(preview: string, path: string): unknown {
  let value: unknown;
  try {
    value = JSON.parse(preview);
  } catch {
    return path ? t('（数据过长）', '(data too long)') : preview;
  }
  for (const k of path ? path.split('.') : []) value = value && typeof value === 'object' ? (value as Record<string, unknown>)[k] : undefined;
  return value ?? undefined;
}

export const showValue = (v: unknown): string => (v === undefined ? '—' : typeof v === 'string' ? v : JSON.stringify(v));

/** 一句话里的 {字段路径} 换成值；用“ · ”隔开的几段里，缺值的那段去掉 */
export function fillText(text: string, get: (field: string) => unknown): string {
  return text
    .split(' · ')
    .flatMap((part) => {
      let missing = false;
      const filled = part.replace(/\{([^{}]+)\}/g, (_, field: string) => {
        const v = get(field);
        if (v === undefined || v === '') missing = true;
        return showValue(v);
      });
      return missing ? [] : [filled];
    })
    .join(' · ');
}

/** 和相邻的同类排成一行的：短值、只有值的；其余单独一组 */
export const rowOf = (r: PanelReadout) => (r.tile ? 'tile' : r.bare && !r.label && !r.when && !r.grid ? 'bare' : null);

/** 连着的短值（tile）、连着的只有值的（bare）各归成一行，其余的各自一组 */
export function groupReadouts(list: PanelReadout[]): PanelReadout[][] {
  const groups: PanelReadout[][] = [];
  for (const r of list) {
    const last = groups.at(-1);
    if (last && rowOf(r) && rowOf(r) === rowOf(last[0]!)) last.push(r);
    else groups.push([r]);
  }
  return groups;
}

/** 一句话里带正负号的数（输赢），百分数不算：切成几段，gain 为 1 赢、-1 输、0 普通文字 */
export function splitGains(text: string): { text: string; gain: -1 | 0 | 1 }[] {
  return text
    .split(/((?<![\w.%])[+-]\d[\d,]*(?:\.\d+)?(?![\d.]*%))/)
    .filter(Boolean)
    .map((part) => ({ text: part, gain: /^[+-]\d/.test(part) && !part.includes('%') ? (part[0] === '+' ? 1 : -1) : 0 }));
}
