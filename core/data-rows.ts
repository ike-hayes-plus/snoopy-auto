/**
 * 数据驱动运行的数据行：CSV（首行为列名，RFC 4180 引号规则，可带 BOM）或 JSON（对象数组）。
 * 列名对应方案里的变量名，每一行运行一次流程。
 */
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
  if (quoted) throw new Error('CSV 的引号没有闭合');
  if (field !== '' || record.length) records.push([...record, field]);
  const nonEmpty = records.filter((r) => r.some((x) => x.trim() !== ''));
  const [header, ...rows] = nonEmpty;
  if (!header) throw new Error('CSV 是空的');
  const names = header.map((h) => h.trim());
  const dup = names.find((n, i) => names.indexOf(n) !== i);
  if (dup !== undefined) throw new Error(`CSV 列名重复：${dup || '（空）'}`);
  if (names.includes('')) throw new Error('CSV 有空的列名');
  return rows.map((r, i) => {
    if (r.length > names.length) throw new Error(`CSV 第 ${i + 2} 行的列数多于列名`);
    return Object.fromEntries(names.map((n, j) => [n, r[j] ?? '']));
  });
}

export function parseJsonRows(text: string): DataRow[] {
  const json: unknown = JSON.parse(text);
  if (!Array.isArray(json)) throw new Error('JSON 数据应为对象数组');
  return json.map((r, i) => {
    if (!r || typeof r !== 'object' || Array.isArray(r)) throw new Error(`JSON 数据第 ${i + 1} 项不是对象`);
    return Object.fromEntries(Object.entries(r).map(([k, v]) => [k, typeof v === 'string' ? v : v === null ? '' : typeof v === 'object' ? JSON.stringify(v) : String(v)]));
  });
}

/** 按扩展名解析：.json 为 JSON，其余按 CSV */
export function parseDataRows(file: string, text: string): DataRow[] {
  const rows = /\.json$/i.test(file) ? parseJsonRows(text) : parseCsv(text);
  if (!rows.length) throw new Error('数据文件里没有数据行');
  return rows;
}
