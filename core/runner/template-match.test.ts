import { PNG } from 'pngjs';
import { describe, expect, it } from 'vitest';
import { contrast, decodePng, findTemplate, resize, type Image } from './template-match';

/** 确定性的“画面”：起伏的纹理加几十个色块圆。不用线性渐变（NCC 对线性变化不敏感，渐变处处一样）也不用纯随机噪声 */
function scene(w: number, h: number, seed = 1): Image {
  let s = seed;
  const rnd = () => ((s = (s * 16807) % 2147483647) / 2147483647);
  const blobs = Array.from({ length: 40 }, () => ({ x: rnd() * w, y: rnd() * h, r: 8 + rnd() * 30, c: [rnd() * 255, rnd() * 255, rnd() * 255] }));
  const rgb = new Float32Array(w * h * 3);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const o = (y * w + x) * 3;
      rgb[o] = 128 + 60 * Math.sin(x * 0.07) * Math.cos(y * 0.05);
      rgb[o + 1] = 128 + 60 * Math.sin(x * 0.031 + y * 0.043);
      rgb[o + 2] = 128 + 60 * Math.cos(x * 0.052 - y * 0.027);
      for (const b of blobs) if ((x - b.x) ** 2 + (y - b.y) ** 2 < b.r ** 2) [rgb[o], rgb[o + 1], rgb[o + 2]] = b.c as [number, number, number];
    }
  }
  return { w, h, rgb };
}

function crop(img: Image, x: number, y: number, w: number, h: number, map = (v: number, _c: number) => v): Image {
  const rgb = new Float32Array(w * h * 3);
  for (let yy = 0; yy < h; yy++) for (let xx = 0; xx < w; xx++) for (let c = 0; c < 3; c++) rgb[(yy * w + xx) * 3 + c] = map(img.rgb[((y + yy) * img.w + x + xx) * 3 + c]!, c);
  return { w, h, rgb };
}

describe('模板匹配', () => {
  const big = scene(800, 600);

  it('在大图里找到截下来的一块（800×600 里找 80×60，耗时可接受）', () => {
    const t0 = performance.now();
    const m = findTemplate(big, crop(big, 523, 311, 80, 60))!;
    expect(performance.now() - t0).toBeLessThan(1500);
    expect(m).toMatchObject({ x: 523, y: 311 });
    expect(m.score).toBeGreaterThan(0.999);
  });

  it('整体变亮、对比度变化不影响；换了颜色分数明显变低', () => {
    const brighter = crop(big, 200, 100, 60, 60, (v) => Math.min(255, v * 0.8 + 40));
    expect(findTemplate(big, brighter)).toMatchObject({ x: 200, y: 100 });
    expect(findTemplate(big, brighter)!.score).toBeGreaterThan(0.95);
    const swapped = crop(big, 200, 100, 60, 60);
    const rgb = swapped.rgb;
    for (let i = 0; i < rgb.length; i += 3) [rgb[i], rgb[i + 2]] = [rgb[i + 2]!, rgb[i]!];
    expect(findTemplate(big, swapped)!.score).toBeLessThan(0.9);
  });

  it('画布缩放后按比例缩放模板仍能找到', () => {
    const tpl = crop(big, 300, 200, 100, 80);
    const half = resize(big, 400, 300);
    const m = findTemplate(half, resize(tpl, 50, 40))!;
    expect(Math.abs(m.x - 150)).toBeLessThanOrEqual(1);
    expect(Math.abs(m.y - 100)).toBeLessThanOrEqual(1);
    expect(m.score).toBeGreaterThan(0.9);
  });

  it('模板比搜索图大时返回 null；纯色模板对比度为 0；PNG 解码', () => {
    expect(findTemplate(crop(big, 0, 0, 10, 10), crop(big, 0, 0, 20, 20))).toBeNull();
    const flat: Image = { w: 4, h: 4, rgb: new Float32Array(48).fill(90) };
    expect(contrast(flat)).toBe(0);
    const png = new PNG({ width: 2, height: 1 });
    png.data.set([255, 0, 0, 255, 0, 0, 255, 255]);
    expect([...decodePng(PNG.sync.write(png)).rgb]).toEqual([255, 0, 0, 0, 0, 255]);
  });
});
