import { describe, expect, it } from 'vitest';
import { jitter, mousePath, typingDelay } from './humanize';

/** 可复现的随机数源 */
function seeded(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 2 ** 32;
  };
}

describe('jitter', () => {
  it('落点在目标中间一半的范围内，且不是每次都在正中心', () => {
    const rng = seeded(1);
    const box = { x: 100, y: 200, w: 80, h: 40 };
    const center = { x: 140, y: 220 };
    const points = Array.from({ length: 500 }, () => jitter(center, box, rng));
    for (const p of points) {
      expect(p.x).toBeGreaterThanOrEqual(120);
      expect(p.x).toBeLessThanOrEqual(160);
      expect(p.y).toBeGreaterThanOrEqual(210);
      expect(p.y).toBeLessThanOrEqual(230);
    }
    expect(new Set(points.map((p) => Math.round(p.x))).size).toBeGreaterThan(10);
  });

  it('点击点贴着区域边缘时那个方向不偏', () => {
    const p = jitter({ x: 100, y: 220 }, { x: 100, y: 200, w: 80, h: 40 }, seeded(2));
    expect(p.x).toBe(100);
  });
});

describe('mousePath', () => {
  it('分多步、不走直线，终点精确落在目标上', () => {
    const rng = seeded(3);
    const from = { x: 0, y: 0 };
    const to = { x: 400, y: 300 };
    const path = mousePath(from, to, rng);
    expect(path.length).toBeGreaterThanOrEqual(8);
    expect(path[path.length - 1]).toEqual(to);
    // 至少有一点明显偏离直线 3x - 4y = 0
    expect(path.some((p) => Math.abs(3 * p.x - 4 * p.y) / 5 > 3)).toBe(true);
  });

  it('先快后慢：最后一步比第一步短', () => {
    const path = mousePath({ x: 0, y: 0 }, { x: 600, y: 0 }, seeded(4));
    const first = Math.hypot(path[0]!.x, path[0]!.y);
    const n = path.length;
    const last = Math.hypot(path[n - 1]!.x - path[n - 2]!.x, path[n - 1]!.y - path[n - 2]!.y);
    expect(last).toBeLessThan(first);
  });

  it('距离很近时直接到目标', () => {
    expect(mousePath({ x: 10, y: 10 }, { x: 11, y: 10 })).toEqual([{ x: 11, y: 10 }]);
  });
});

describe('typingDelay', () => {
  it('字间隔 70ms 以上，标点后更长，偶尔有长停顿', () => {
    const rng = seeded(5);
    const letters = Array.from({ length: 1000 }, () => typingDelay('a', rng));
    expect(Math.min(...letters)).toBeGreaterThanOrEqual(70);
    expect(letters.some((d) => d > 300)).toBe(true);
    const avg = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / xs.length;
    const commas = Array.from({ length: 1000 }, () => typingDelay('，', rng));
    expect(avg(commas)).toBeGreaterThan(avg(letters));
  });
});
