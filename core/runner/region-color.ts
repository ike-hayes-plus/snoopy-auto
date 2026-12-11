/**
 * Canvas 区域颜色分析：输入区域截图（PNG），按像素统计。
 * 用截图而非 getImageData：WebGL（未保留绘制缓冲）与跨域图片污染的画布都读不到像素，截图总能拿到用户看到的颜色。
 */
import { PNG } from 'pngjs';
import { t } from '../../shared/i18n';

/** 最多采样的像素数，大区域按步长抽样 */
const MAX_SAMPLES = 20_000;

export function parseHex(hex: string): [number, number, number] {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex.trim());
  if (!m) throw new Error(t(`颜色格式不正确：${hex}`, `Invalid color format: ${hex}`));
  const n = Number.parseInt(m[1]!, 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

export function toHex([r, g, b]: readonly number[]): string {
  return `#${[r, g, b].map((v) => Math.round(v ?? 0).toString(16).padStart(2, '0')).join('')}`;
}

function* pixels(png: Buffer): Generator<[number, number, number]> {
  const img = PNG.sync.read(png);
  const total = img.width * img.height;
  const step = Math.max(1, Math.floor(total / MAX_SAMPLES));
  for (let i = 0; i < total; i += step) {
    const o = i * 4;
    yield [img.data[o]!, img.data[o + 1]!, img.data[o + 2]!];
  }
}

/** 与目标颜色接近（各通道差都不超过 tolerance）的像素占比，0–1 */
export function matchRatio(png: Buffer, color: string, tolerance: number): number {
  const [tr, tg, tb] = parseHex(color);
  let hit = 0;
  let n = 0;
  for (const [r, g, b] of pixels(png)) {
    n++;
    if (Math.max(Math.abs(r - tr), Math.abs(g - tg), Math.abs(b - tb)) <= tolerance) hit++;
  }
  return n ? hit / n : 0;
}

/** 区域主色：按每通道 16 级量化取出现最多的一组，返回该组像素的平均色 */
export function dominantColor(png: Buffer): string {
  const buckets = new Map<number, { n: number; r: number; g: number; b: number }>();
  for (const [r, g, b] of pixels(png)) {
    const key = ((r >> 4) << 8) | ((g >> 4) << 4) | (b >> 4);
    const s = buckets.get(key) ?? { n: 0, r: 0, g: 0, b: 0 };
    s.n++;
    s.r += r;
    s.g += g;
    s.b += b;
    buckets.set(key, s);
  }
  let best = { n: 0, r: 0, g: 0, b: 0 };
  for (const s of buckets.values()) if (s.n > best.n) best = s;
  return best.n ? toHex([best.r / best.n, best.g / best.n, best.b / best.n]) : '#000000';
}
