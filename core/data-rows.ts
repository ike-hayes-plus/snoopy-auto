/**
 * 数据驱动运行的数据行：CSV（首行为列名，RFC 4180 引号规则，可带 BOM）或 JSON（对象数组）。
 * 列名对应方案里的变量名，每一行运行一次流程。
 */
import { t } from '../shared/i18n';

export type DataRow = Record<string, string>;

export function parseCsv(text: string): DataRow[] {
  const records: string[][] = [];
  let field = '';
  let record: string[] = [];
  let quoted = false;
  const src = text.replace(/^﻿/, '');
  for (let i = 0; i < src.length; i++) {
    const c = src[i]!;
    if (quoted) {
      if (c === '"' && src[i + 1] === '"') {
        field += '"';
        i++;
      } else if (c === '"') quoted = false;
      else field += c;
    } else if (c === '"' && field === '') quoted = true;
    else if (c === ',') {
      record.push(field);
      field = '';
    } else if (c === '\n' || c === '\r') {
      if (c === '\r' && src[i + 1] === '\n') i++;
      record.push(field);
      records.push(record);
      record = [];
      field = '';
    } else field += c;
  }
  if (quoted) throw new Error(t('CSV 的引号没有闭合', 'Unclosed quote in CSV'));
  if (field !== '' || record.length) records.push([...record, field]);
  const nonEmpty = records.filter((r) => r.some((x) => x.trim() !== ''));
  const [header, ...rows] = nonEmpty;
  if (!header) throw new Error(t('CSV 是空的', 'CSV is empty'));
  const names = header.map((h) => h.trim());
  const dup = names.find((n, i) => names.indexOf(n) !== i);
  if (dup !== undefined) throw new Error(t(`CSV 列名重复：${dup || '（空）'}`, `Duplicate CSV column name: ${dup || '(empty)'}`));
  if (names.includes('')) throw new Error(t('CSV 有空的列名', 'CSV has an empty column name'));
  return rows.map((r, i) => {
    if (r.length > names.length) throw new Error(t(`CSV 第 ${i + 2} 行的列数多于列名`, `CSV row ${i + 2} has more columns than the header`));
    return Object.fromEntries(names.map((n, j) => [n, r[j] ?? '']));
  });
}

export function parseJsonRows(text: string): DataRow[] {
  const json: unknown = JSON.parse(text);
  if (!Array.isArray(json)) throw new Error(t('JSON 数据应为对象数组', 'JSON data must be an array of objects'));
  return json.map((r, i) => {
    if (!r || typeof r !== 'object' || Array.isArray(r)) throw new Error(t(`JSON 数据第 ${i + 1} 项不是对象`, `JSON item ${i + 1} is not an object`));
    return Object.fromEntries(Object.entries(r).map(([k, v]) => [k, typeof v === 'string' ? v : v === null ? '' : typeof v === 'object' ? JSON.stringify(v) : String(v)]));
  });
}

/** 按扩展名解析：.json 为 JSON，其余按 CSV */
export function parseDataRows(file: string, text: string): DataRow[] {
  const rows = /\.json$/i.test(file) ? parseJsonRows(text) : parseCsv(text);
  if (!rows.length) throw new Error(t('数据文件里没有数据行', 'The data file has no data rows'));
  return rows;
}
