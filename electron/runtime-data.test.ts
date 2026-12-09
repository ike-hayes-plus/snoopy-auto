import { afterEach, describe, expect, it } from 'vitest';
import { MAX_ENTRIES, RuntimeData } from './runtime-data';

let now = 1000;
let changes = 0;
let data: RuntimeData;
const make = () => (data = new RuntimeData(() => changes++, () => now));
afterEach(() => data.dispose());

describe('运行数据', () => {
  it('写入、读取、深拷贝、删除', () => {
    make();
    const v = { a: [1, 2] };
    data.set('round', v);
    v.a.push(3);
    expect(data.get('round')?.value).toEqual({ a: [1, 2] });
    expect(data.values()).toEqual({ round: { a: [1, 2] } });
    expect(data.delete('round')).toBe(true);
    expect(data.get('round')).toBeUndefined();
  });

  it('到期自动失效', () => {
    make();
    now = 1000;
    data.set('countdown', 15, 500);
    data.set('forever', 1);
    now = 1499;
    expect(data.get('countdown')?.value).toBe(15);
    now = 1500;
    expect(data.get('countdown')).toBeUndefined();
    expect(Object.keys(data.values())).toEqual(['forever']);
    expect(data.view()[0]).toMatchObject({ key: 'forever', expiresAt: null, preview: '1' });
  });

  it('写入序号递增，onSet 逐次回调', () => {
    make();
    const seen: string[] = [];
    const off = data.onSet((k, e) => seen.push(`${k}:${String(e.value)}:${e.seq}`));
    const before = data.seq;
    data.set('a', 'x');
    data.set('a', 'y');
    off();
    data.set('a', 'z');
    expect(seen).toEqual([`a:x:${before + 1}`, `a:y:${before + 2}`]);
    expect(data.seq).toBe(before + 3);
  });

  it('校验数据名、值、大小、失效时间与条数', () => {
    make();
    expect(() => data.set('a.b', 1)).toThrow(/不合法/);
    expect(() => data.set('a', undefined)).toThrow(/undefined/);
    expect(() => data.set('big', 'x'.repeat(70_000))).toThrow(/过大/);
    expect(() => data.set('t', 1, 0)).toThrow(/失效时间/);
    const cyclic: Record<string, unknown> = {};
    cyclic.self = cyclic;
    expect(() => data.set('c', cyclic)).toThrow(/JSON/);
    for (let i = 0; i < MAX_ENTRIES; i++) data.set(`k${i}`, i);
    expect(() => data.set('one-more', 1)).toThrow(/上限/);
    expect(() => data.set('k0', 'overwrite ok')).not.toThrow();
  });

  it('变化时通知', () => {
    make();
    changes = 0;
    data.set('a', 1);
    data.delete('a');
    data.delete('a');
    data.clear();
    expect(changes).toBe(2);
  });
});
