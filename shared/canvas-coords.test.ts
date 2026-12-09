import { describe, expect, it } from 'vitest';
import {
  aspectDrift,
  clampRect,
  moveRect,
  rectFromPoints,
  regionClickPoint,
  resizeRect,
  toPixelRect,
  toRatioRect,
} from './canvas-coords';

const canvas = { width: 400, height: 200 };

describe('canvas-coords', () => {
  it('反向拖拽得到正向矩形', () => {
    expect(rectFromPoints({ x: 50, y: 80 }, { x: 10, y: 20 })).toEqual({ x: 10, y: 20, w: 40, h: 60 });
  });

  it('比例与像素互转', () => {
    const r = toRatioRect({ x: 100, y: 50, w: 200, h: 100 }, canvas);
    expect(r).toEqual({ x: 0.25, y: 0.25, w: 0.5, h: 0.5 });
    expect(toPixelRect(r, { width: 800, height: 400 })).toEqual({ x: 200, y: 100, w: 400, h: 200 });
  });

  it('越界裁剪', () => {
    expect(clampRect({ x: 350, y: -10, w: 100, h: 300 }, canvas)).toEqual({ x: 300, y: 0, w: 100, h: 200 });
    expect(toRatioRect({ x: -10, y: 0, w: 1000, h: 10 }, canvas)).toEqual({ x: 0, y: 0, w: 1, h: 0.05 });
  });

  it('平移不越界、不改尺寸', () => {
    expect(moveRect({ x: 10, y: 10, w: 50, h: 50 }, 1000, -1000, canvas)).toEqual({ x: 350, y: 0, w: 50, h: 50 });
  });

  it('八向缩放', () => {
    const r = { x: 100, y: 50, w: 100, h: 50 };
    expect(resizeRect(r, 'se', 20, 10, canvas)).toEqual({ x: 100, y: 50, w: 120, h: 60 });
    expect(resizeRect(r, 'nw', -20, -10, canvas)).toEqual({ x: 80, y: 40, w: 120, h: 60 });
    expect(resizeRect(r, 'e', 0, 99, canvas)).toEqual(r);
    // 不翻转、保底最小尺寸
    expect(resizeRect(r, 'w', 500, 0, canvas, 4)).toEqual({ x: 196, y: 50, w: 4, h: 50 });
    // 不越界
    expect(resizeRect(r, 's', 0, 999, canvas)).toEqual({ x: 100, y: 50, w: 100, h: 150 });
  });

  it('点击点换算为页面坐标', () => {
    const p = regionClickPoint({ x: 0.25, y: 0.5, w: 0.5, h: 0.2 }, { x: 0.5, y: 0.5 }, { x: 10, y: 20, w: 400, h: 200 });
    expect(p).toEqual({ x: 210, y: 140 });
  });

  it('宽高比偏移', () => {
    expect(aspectDrift({ width: 390, height: 844 }, { width: 780, height: 1688 })).toBeCloseTo(0);
    expect(aspectDrift({ width: 100, height: 100 }, { width: 110, height: 100 })).toBeCloseTo(0.1);
  });
});
