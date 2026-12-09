import { PNG } from 'pngjs';
import { describe, expect, it } from 'vitest';
import { dominantColor, matchRatio, parseHex, toHex } from './region-color';

/** 生成 10×10 PNG：前 n 个像素为 a，其余为 b */
function png(a: [number, number, number], b: [number, number, number], n: number): Buffer {
  const img = new PNG({ width: 10, height: 10 });
  for (let i = 0; i < 100; i++) {
    const c = i < n ? a : b;
    img.data.set([...c, 255], i * 4);
  }
  return PNG.sync.write(img);
}

describe('区域颜色', () => {
  it('十六进制互转', () => {
    expect(parseHex('#ff9900')).toEqual([255, 153, 0]);
    expect(parseHex('FF9900')).toEqual([255, 153, 0]);
    expect(toHex([255, 153, 0])).toBe('#ff9900');
    expect(() => parseHex('#f90')).toThrow();
  });

  it('按容差统计接近颜色的像素占比', () => {
    const img = png([250, 150, 5], [34, 34, 34], 70);
    expect(matchRatio(img, '#ff9900', 10)).toBeCloseTo(0.7);
    expect(matchRatio(img, '#ff9900', 2)).toBe(0);
    expect(matchRatio(img, '#222222', 0)).toBeCloseTo(0.3);
  });

  it('主色取占比最多的颜色', () => {
    expect(dominantColor(png([255, 153, 0], [34, 34, 34], 60))).toBe('#ff9900');
    expect(dominantColor(png([255, 153, 0], [34, 34, 34], 40))).toBe('#222222');
  });
});
