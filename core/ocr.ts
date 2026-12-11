/**
 * 文字识别（OCR）：tesseract.js（WASM，在 worker 线程里跑）。识别模型首次使用时从 jsDelivr 下载到 cacheDir，之后离线可用。
 *
 * 识别方式：digits 只认数字与常见符号（计数、金额、倒计时），eng 英文与数字，chi_sim 中文（含英文数字）。
 * 识别前先处理图像：转灰度、深色底时反色（tesseract 认浅底深字），小图放大到字高够用。
 */
import { existsSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { createWorker, PSM, type Worker } from 'tesseract.js';
import type { LogLevel } from '../shared/ipc';
import { t } from '../shared/i18n';
import type { OcrMode } from '../shared/types';
import { decodePng, encodePng, resize, type Image } from './runner/template-match';

const LANG: Record<OcrMode, string> = { digits: 'eng', eng: 'eng', chi_sim: 'chi_sim' };
const langName = (l: string): string => ({ eng: t('英文', 'English'), chi_sim: t('中文', 'Chinese') })[l] ?? l;
const DIGITS = '0123456789.,:-+%/';
/** 放大到高度至少这么多像素（tesseract 字高 20–40 像素时最准） */
const MIN_HEIGHT = 90;

/** 识别前的图像处理：灰度、深底反色、放大 */
export function prepare(png: Buffer): Buffer {
  let img: Image = decodePng(png);
  const k = Math.min(4, Math.max(1, Math.ceil(MIN_HEIGHT / img.h)));
  if (k > 1) img = resize(img, img.w * k, img.h * k);
  const n = img.w * img.h;
  const g = new Float32Array(n);
  let sum = 0;
  for (let i = 0; i < n; i++) {
    g[i] = 0.299 * img.rgb[i * 3]! + 0.587 * img.rgb[i * 3 + 1]! + 0.114 * img.rgb[i * 3 + 2]!;
    sum += g[i]!;
  }
  const invert = sum / n < 128;
  const rgb = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) rgb[i * 3] = rgb[i * 3 + 1] = rgb[i * 3 + 2] = invert ? 255 - g[i]! : g[i]!;
  return encodePng({ w: img.w, h: img.h, rgb });
}

export class OcrEngine {
  private workers = new Map<OcrMode, Promise<Worker>>();
  /** 同一个 worker 一次识别一张（设置参数与识别不能交错） */
  private queues = new Map<OcrMode, Promise<unknown>>();

  constructor(
    private readonly cacheDir: string,
    private readonly log: (level: LogLevel, message: string) => void = () => undefined,
  ) {}

  /** 识别图片里的文字，去掉首尾空白；digits 模式去掉所有空白 */
  async read(png: Buffer, mode: OcrMode): Promise<string> {
    const worker = await this.worker(mode);
    const prev = this.queues.get(mode) ?? Promise.resolve();
    const job = prev.catch(() => undefined).then(async () => {
      const { data } = await worker.recognize(prepare(png));
      return data.text;
    });
    this.queues.set(mode, job);
    const text = await job;
    return mode === 'digits' ? text.replace(/\s+/g, '') : text.trim().replace(/[ \t]+/g, ' ');
  }

  async dispose(): Promise<void> {
    const all = [...this.workers.values()];
    this.workers.clear();
    await Promise.all(all.map((w) => w.then((x) => x.terminate()).catch(() => undefined)));
  }

  private worker(mode: OcrMode): Promise<Worker> {
    let w = this.workers.get(mode);
    if (!w) {
      w = (async () => {
        await mkdir(this.cacheDir, { recursive: true });
        const langs = LANG[mode].split('+');
        const missing = langs.filter((l) => !existsSync(join(this.cacheDir, `${l}.traineddata`)));
        if (missing.length) this.log('info', t(`首次使用${missing.map(langName).join('、')}文字识别，正在下载识别模型…`, `First use of ${missing.map(langName).join(', ')} OCR; downloading the recognition model…`));
        let worker: Worker;
        try {
          worker = await createWorker(langs, undefined, { cachePath: this.cacheDir });
        } catch (e) {
          throw new Error(missing.length
            ? t(`文字识别初始化失败（下载识别模型需要能访问 cdn.jsdelivr.net）：${String((e as Error)?.message ?? e)}`, `OCR initialization failed (downloading the recognition model requires access to cdn.jsdelivr.net): ${String((e as Error)?.message ?? e)}`)
            : t(`文字识别初始化失败：${String((e as Error)?.message ?? e)}`, `OCR initialization failed: ${String((e as Error)?.message ?? e)}`));
        }
        await worker.setParameters({
          tessedit_pageseg_mode: mode === 'digits' ? PSM.SINGLE_LINE : PSM.SINGLE_BLOCK,
          ...(mode === 'digits' ? { tessedit_char_whitelist: DIGITS } : {}),
        });
        if (missing.length) this.log('info', t('识别模型已下载', 'Recognition model downloaded'));
        return worker;
      })();
      w.catch(() => this.workers.delete(mode));
      this.workers.set(mode, w);
    }
    return w;
  }
}
