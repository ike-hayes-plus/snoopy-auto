import { describe, expect, it } from 'vitest';
import { parseCsv, parseDataRows } from './data-rows';

describe('数据行', () => {
  it('CSV：BOM、引号里的逗号 / 换行 / 双引号、CRLF、缺列补空、跳过空行', () => {
    const csv = '﻿账号,密码,备注\r\nalice,"p,1","说""好""\n的"\r\n\r\nbob,p2\n';
    expect(parseCsv(csv)).toEqual([
      { 账号: 'alice', 密码: 'p,1', 备注: '说"好"\n的' },
      { 账号: 'bob', 密码: 'p2', 备注: '' },
    ]);
    expect(parseCsv('a\n1')).toEqual([{ a: '1' }]);
  });

  it('CSV 出错：引号没闭合、列名重复或为空、列数多于列名', () => {
    expect(() => parseCsv('a\n"1')).toThrow('引号没有闭合');
    expect(() => parseCsv('a,a\n1,2')).toThrow('列名重复：a');
    expect(() => parseCsv('a,\n1,2')).toThrow('空的列名');
    expect(() => parseCsv('a\n1,2')).toThrow('第 2 行的列数多于列名');
  });

  it('JSON：值转成字符串（对象转 JSON、null 为空）；按扩展名选格式；没有数据行报错', () => {
    expect(parseDataRows('rows.JSON', '[{"n":1,"ok":true,"x":null,"o":{"a":1}}]')).toEqual([{ n: '1', ok: 'true', x: '', o: '{"a":1}' }]);
    expect(() => parseDataRows('rows.json', '{"a":1}')).toThrow('对象数组');
    expect(() => parseDataRows('rows.csv', 'a,b\n')).toThrow('没有数据行');
  });
});
