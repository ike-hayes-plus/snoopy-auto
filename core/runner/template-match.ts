/**
 * 模板匹配：在搜索图里找模板图像的位置。
 *
 * 相似度用零均值归一化互相关（NCC，-1–1，1 为完全一致），对整体亮度、对比度变化不敏感。
 * 先把两张图按同一倍数缩小、用灰度粗找几个候选，再在原尺寸下候选附近用 RGB 细找并打分（颜色不同的同形图案分数会低）。
 * 不处理旋转；缩放由调用方按采集时与当前画布尺寸之比事先换算好。
 */
import { PNG } from 'pngjs';

/** RGB 图像，每像素 3 个 0–255 的值 */
export interface Image {
  w: number;
  h: number;
  rgb: Float32Array;
}

export interface Match {
  /** 模板左上角在搜索图中的位置（像素） */
  x: number;
  y: number;
  score: number;
}

export function decodePng(png: Buffer): Image {
  const img = PNG.sync.read(png);
  const rgb = new Float32Array(img.width * img.height * 3);
  for (let i = 0, j = 0; i < img.data.length; i += 4, j += 3) {
    rgb[j] = img.data[i]!;
    rgb[j + 1] = img.data[i + 1]!;
    rgb[j + 2] = img.data[i + 2]!;
  }
  return { w: img.width, h: img.height, rgb };
}

export function encodePng(img: Image): Buffer {
  const png = new PNG({ width: img.w, height: img.h });
  for (let i = 0, j = 0; j < img.rgb.length; i += 4, j += 3) {
    png.data[i] = Math.round(img.rgb[j]!);
    png.data[i + 1] = Math.round(img.rgb[j + 1]!);
    png.data[i + 2] = Math.round(img.rgb[j + 2]!);
    png.data[i + 3] = 255;
  }
  return PNG.sync.write(png);
}

/** 缩放到 w×h：缩小按面积平均，放大按双线性 */
export function resize(src: Image, w: number, h: number): Image {
  if (w === src.w && h === src.h) return src;
  const out = new Float32Array(w * h * 3);
  const sx = src.w / w;
  const sy = src.h / h;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const o = (y * w + x) * 3;
      if (sx >= 1 && sy >= 1) {
        const x0 = Math.floor(x * sx);
        const x1 = Math.max(x0 + 1, Math.floor((x + 1) * sx));
        const y0 = Math.floor(y * sy);
        const y1 = Math.max(y0 + 1, Math.floor((y + 1) * sy));
        let r = 0;
        let g = 0;
        let b = 0;
        for (let yy = y0; yy < y1; yy++) {
          for (let xx = x0; xx < x1; xx++) {
            const i = (yy * src.w + xx) * 3;
            r += src.rgb[i]!;
            g += src.rgb[i + 1]!;
            b += src.rgb[i + 2]!;
          }
        }
        const n = (x1 - x0) * (y1 - y0);
        out[o] = r / n;
        out[o + 1] = g / n;
        out[o + 2] = b / n;
      } else {
        const fx = Math.min(Math.max((x + 0.5) * sx - 0.5, 0), src.w - 1);
        const fy = Math.min(Math.max((y + 0.5) * sy - 0.5, 0), src.h - 1);
        const x0 = Math.floor(fx);
        const y0 = Math.floor(fy);
        const x1 = Math.min(x0 + 1, src.w - 1);
        const y1 = Math.min(y0 + 1, src.h - 1);
        const ax = fx - x0;
        const ay = fy - y0;
        for (let c = 0; c < 3; c++) {
          const p = (xx: number, yy: number) => src.rgb[(yy * src.w + xx) * 3 + c]!;
          out[o + c] = (p(x0, y0) * (1 - ax) + p(x1, y0) * ax) * (1 - ay) + (p(x0, y1) * (1 - ax) + p(x1, y1) * ax) * ay;
        }
      }
    }
  }
  return { w, h, rgb: out };
}

function gray(img: Image): Float32Array {
  const g = new Float32Array(img.w * img.h);
  for (let i = 0; i < g.length; i++) g[i] = 0.299 * img.rgb[i * 3]! + 0.587 * img.rgb[i * 3 + 1]! + 0.114 * img.rgb[i * 3 + 2]!;
  return g;
}

/** 模板的标准差（灰度）：太小说明几乎是纯色，用模板匹配没有意义 */
export function contrast(img: Image): number {
  const g = gray(img);
  let s = 0;
  let s2 = 0;
  for (const v of g) {
    s += v;
    s2 += v * v;
  }
  const n = g.length;
  return Math.sqrt(Math.max(0, s2 / n - (s / n) ** 2));
}

/**
 * 模板放在 (x, y) 处的 NCC。ch = 3 时把 RGB 当作一个长向量、减去所有通道共同的均值：
 * 对整体变亮变暗不敏感，但颜色不同（各通道变化不一致）时分数会降
 */
function ncc(s: Float32Array, sw: number, t: Float32Array, tw: number, th: number, ch: number, tMean: number, tNorm: number, x: number, y: number): number {
  const row = tw * ch;
  let sum = 0;
  for (let yy = 0; yy < th; yy++) {
    const i = ((y + yy) * sw + x) * ch;
    for (let k = 0; k < row; k++) sum += s[i + k]!;
  }
  const sMean = sum / (row * th);
  let num = 0;
  let sNorm = 0;
  for (let yy = 0; yy < th; yy++) {
    const i = ((y + yy) * sw + x) * ch;
    const j = yy * row;
    for (let k = 0; k < row; k++) {
      const a = s[i + k]! - sMean;
      num += a * (t[j + k]! - tMean);
      sNorm += a * a;
    }
  }
  return sNorm === 0 || tNorm === 0 ? 0 : num / Math.sqrt(sNorm * tNorm);
}

function stats(t: Float32Array): { mean: number; norm: number } {
  let sum = 0;
  for (const v of t) sum += v;
  const mean = sum / t.length;
  let norm = 0;
  for (const v of t) norm += (v - mean) ** 2;
  return { mean, norm };
}

/** 粗找时模板缩到短边约这么多像素 */
const COARSE_SIDE = 12;
/** 细找时模板短边最多这么多像素（再大先把两张图一起缩小，控制耗时） */
const FINE_SIDE = 64;
const CANDIDATES = 5;

/** 在 search 里找 tpl 的最佳位置；模板比搜索图大时返回 null */
export function findTemplate(search: Image, tpl: Image): Match | null {
  if (tpl.w > search.w || tpl.h > search.h) return null;
  const k = FINE_SIDE / Math.min(tpl.w, tpl.h);
  if (k < 1) {
    const m = findTemplate(resize(search, Math.round(search.w * k), Math.round(search.h * k)), resize(tpl, Math.max(1, Math.round(tpl.w * k)), Math.max(1, Math.round(tpl.h * k))));
    return m && { x: Math.round(m.x / k), y: Math.round(m.y / k), score: m.score };
  }
  const f = Math.max(1, Math.floor(Math.min(tpl.w, tpl.h) / COARSE_SIDE));

  // 粗找：灰度、缩小 f 倍，逐位置打分，留分数最高且彼此不挨着的几个候选
  const cs = resize(search, Math.max(1, Math.floor(search.w / f)), Math.max(1, Math.floor(search.h / f)));
  const ct = resize(tpl, Math.max(1, Math.floor(tpl.w / f)), Math.max(1, Math.floor(tpl.h / f)));
  const sg = gray(cs);
  const tg = gray(ct);
  const ts = stats(tg);
  const scored: Match[] = [];
  for (let y = 0; y + ct.h <= cs.h; y++) {
    for (let x = 0; x + ct.w <= cs.w; x++) scored.push({ x, y, score: ncc(sg, cs.w, tg, ct.w, ct.h, 1, ts.mean, ts.norm, x, y) });
  }
  scored.sort((a, b) => b.score - a.score);
  const picked: Match[] = [];
  for (const m of scored) {
    if (picked.length >= CANDIDATES) break;
    if (picked.every((p) => Math.abs(p.x - m.x) > ct.w / 2 || Math.abs(p.y - m.y) > ct.h / 2)) picked.push(m);
  }

  // 细找：原尺寸、RGB，在每个候选附近 ±f 像素内逐位置打分
  const rs = stats(tpl.rgb);
  let best: Match | null = null;
  for (const c of picked) {
    for (let y = Math.max(0, c.y * f - f); y <= Math.min(search.h - tpl.h, c.y * f + f); y++) {
      for (let x = Math.max(0, c.x * f - f); x <= Math.min(search.w - tpl.w, c.x * f + f); x++) {
        const score = ncc(search.rgb, search.w, tpl.rgb, tpl.w, tpl.h, 3, rs.mean, rs.norm, x, y);
        if (!best || score > best.score) best = { x, y, score };
      }
    }
  }
  return best;
}
