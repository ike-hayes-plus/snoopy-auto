/**
 * 反检测自检：在当前浏览器页面打开本机（127.0.0.1）的检测页，按网站常用的手法查一遍：
 * 自动化痕迹（webdriver、全局变量、页面元素、改写过的函数是否像原生）、身份是否自洽（UA / platform / Client Hints /
 * 显卡 / 核数内存 / 屏幕 / 触摸，页面、iframe 与 Worker 是否一致）。结果显示在页面上，也返回给调用方写日志。
 * 检测页自己只留一个全局 selfCheck（Promise），取结果用。
 */
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Page } from 'playwright-core';

export interface SelfCheckRow {
  group: string;
  name: string;
  /** null 为仅显示 */
  ok: boolean | null;
  detail: string;
}

/** 页面与 Worker 里取的身份（自包含，序列化进页面） */
const PROBE = `(() => {
  let renderer = '';
  try {
    const gl = new OffscreenCanvas(8, 8).getContext('webgl');
    renderer = gl.getParameter(gl.getExtension('WEBGL_debug_renderer_info').UNMASKED_RENDERER_WEBGL);
  } catch (e) { renderer = 'WebGL 不可用'; }
  return {
    ua: navigator.userAgent,
    platform: navigator.platform,
    uaData: navigator.userAgentData ? navigator.userAgentData.platform : null,
    cores: navigator.hardwareConcurrency,
    memory: 'deviceMemory' in navigator ? navigator.deviceMemory : null,
    language: navigator.language,
    timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    renderer,
  };
})()`;

const PAGE_SCRIPT = `window.selfCheck = (async () => {
  const rows = [];
  const add = (group, name, ok, detail) => rows.push({ group, name, ok, detail: String(detail) });
  const timeout = (p) => Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error('超时')), 5000))]);
  const PROBE = ${JSON.stringify(PROBE)};
  const page = eval(PROBE);
  const ua = page.ua;
  const os = /iPhone/.test(ua) ? 'iphone' : /iPad/.test(ua) ? 'ipad' : /Android/.test(ua) ? 'android' : /Mac OS X/.test(ua) ? 'mac' : /Windows/.test(ua) ? 'windows' : 'linux';
  const safari = !/Chrome\\//.test(ua);
  const mobile = os === 'iphone' || os === 'ipad' || os === 'android';

  // ── 自动化痕迹 ──
  const T = '自动化痕迹';
  add(T, 'navigator.webdriver', navigator.webdriver === false || (safari && navigator.webdriver === undefined), navigator.webdriver);
  const leaks = Object.getOwnPropertyNames(window).filter((k) => /__pageBridge|__pageKit|__rawPixels|playwright|puppeteer|__pw|cdc_|selenium|webdriver|domAutomation/i.test(k));
  add(T, '页面全局变量', leaks.length === 0, leaks.join(', ') || '无');
  const nodes = [...document.querySelectorAll('*')].filter((el) => /page-overlay|playwright/i.test(el.tagName) || [...el.attributes].some((a) => /page-overlay|playwright/i.test(a.name)));
  add(T, '页面元素', nodes.length === 0, nodes.map((el) => el.tagName.toLowerCase()).join(', ') || '无');

  const toString = Function.prototype.toString;
  const getter = (proto, key) => Object.getOwnPropertyDescriptor(proto, key)?.get;
  const fns = [
    ['alert', window.alert, 'alert'],
    ['confirm', window.confirm, 'confirm'],
    ['prompt', window.prompt, 'prompt'],
    ['Function.prototype.toString', toString, 'toString'],
    ['WebGL getParameter', WebGLRenderingContext.prototype.getParameter, 'getParameter'],
    ['Canvas getImageData', CanvasRenderingContext2D.prototype.getImageData, 'getImageData'],
    ['Canvas toDataURL', HTMLCanvasElement.prototype.toDataURL, 'toDataURL'],
    ['AudioBuffer getChannelData', AudioBuffer.prototype.getChannelData, 'getChannelData'],
    ['navigator.webdriver 读取', getter(Navigator.prototype, 'webdriver'), 'get webdriver'],
    ['navigator.hardwareConcurrency 读取', getter(Navigator.prototype, 'hardwareConcurrency'), 'get hardwareConcurrency'],
  ];
  const frame = document.createElement('iframe');
  frame.style.display = 'none';
  document.body.appendChild(frame);
  const otherToString = frame.contentWindow.Function.prototype.toString;
  const nativeText = (name) => 'function ' + name + '() { [native code] }';
  for (const [label, fn, name] of fns) {
    if (typeof fn !== 'function') { add(T, label + ' 像原生', null, '不存在'); continue; }
    const problems = [];
    let text = '';
    try { text = toString.call(fn); } catch (e) { text = '出错：' + e.message; }
    if (text !== nativeText(name)) problems.push('toString 为 ' + text.slice(0, 60));
    let other = '';
    try { other = otherToString.call(fn); } catch (e) { other = '出错：' + e.message; }
    if (other !== nativeText(name)) problems.push('另一个 iframe 的 toString 为 ' + other.slice(0, 60));
    if (fn.name !== name) problems.push('name 为 ' + fn.name);
    if ('prototype' in fn) problems.push('带 prototype');
    add(T, label + ' 像原生', problems.length === 0, problems.join('；') || '是');
  }
  // 改写过的函数抛错时，调用栈不应露出注入脚本
  function probeCaller() { return document.createElement('canvas').getContext('2d').getImageData(0, 0, 0, 0); }
  let stack = '';
  try { probeCaller(); } catch (e) { stack = String(e.stack); }
  const second = stack.split('\\n')[1] || '';
  add(T, '出错时的调用栈', /probeCaller/.test(second) && !/playwright|__puppeteer/i.test(stack), second.trim() || stack.slice(0, 80));

  // ── 身份一致 ──
  const I = '身份一致';
  const platforms = { iphone: ['iPhone'], ipad: ['iPad', 'MacIntel'], android: ['Linux armv81', 'Linux armv8l', 'Linux aarch64'], mac: ['MacIntel'], windows: ['Win32'], linux: ['Linux x86_64'] };
  add(I, 'UA 与 navigator.platform', platforms[os].includes(page.platform), page.platform);
  const uaDataPlatform = { android: 'Android', mac: 'macOS', windows: 'Windows', linux: 'Linux' }[os];
  add(I, 'UA 与 Client Hints（userAgentData）', safari ? page.uaData === null : page.uaData === uaDataPlatform, page.uaData ?? '无');
  add(I, 'UA 与 window.chrome', safari ? !('chrome' in window) : 'chrome' in window, 'chrome' in window ? '有' : '无');
  const gpuOk = /SwiftShader|llvmpipe|Software/i.test(page.renderer)
    ? false
    : os === 'iphone' || os === 'ipad' ? /^Apple GPU$/.test(page.renderer)
    : os === 'android' ? /Mali|Adreno|PowerVR|Xclipse/.test(page.renderer)
    : os === 'mac' ? /Apple|Intel|AMD/.test(page.renderer)
    : true;
  add(I, 'UA 与显卡', gpuOk, page.renderer);
  if (safari) add(I, 'Safari：核数与 deviceMemory', [2, 4, 8].includes(page.cores) && page.memory === null, page.cores + ' 核，deviceMemory ' + (page.memory ?? '无'));
  else add(I, '核数与内存', page.cores > 0 && (page.memory === null || page.memory <= 8), page.cores + ' 核，' + (page.memory ?? '无') + ' GB');
  const scr = screen.width + '×' + screen.height + '，视口 ' + innerWidth + '×' + innerHeight + '，像素比 ' + devicePixelRatio;
  add(I, '屏幕与视口', screen.width >= innerWidth && screen.height >= innerHeight && (!mobile || screen.width <= 1366), scr);
  const voices = speechSynthesis.getVoices();
  if (os === 'android') add(I, 'Android：语音合成没有本机语音', voices.length === 0, voices.length + ' 个');
  else add('环境', '语音合成', null, voices.length + ' 个');
  if (mobile) add(I, '移动端触摸', navigator.maxTouchPoints > 0 && 'ontouchstart' in window, navigator.maxTouchPoints + ' 个触摸点');
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  const diff = (a, b) => Object.keys(a).filter((k) => !same(a[k], b[k])).map((k) => k + '：' + a[k] + ' / ' + b[k]).join('；');
  const inFrame = frame.contentWindow.eval(PROBE);
  add(I, '页面与 iframe 一致', same(page, inFrame), diff(page, inFrame) || '一致');
  try {
    const src = URL.createObjectURL(new Blob(['postMessage(' + PROBE + ')'], { type: 'text/javascript' }));
    const inWorker = await timeout(new Promise((r) => { const w = new Worker(src); w.onmessage = (e) => { r(e.data); w.terminate(); }; }));
    add(I, '页面与 Worker 一致', same(page, inWorker), diff(page, inWorker) || '一致');
  } catch (e) { add(I, '页面与 Worker 一致', false, e.message); }
  const draw = () => { const c = document.createElement('canvas'); c.width = 120; c.height = 30; const x = c.getContext('2d'); x.font = '14px Arial'; x.fillText('self check 自检', 2, 18); return c.toDataURL(); };
  add(I, 'Canvas 同页两次读数一致', draw() === draw(), '');
  frame.remove();

  // ── 环境（仅显示） ──
  const E = '环境';
  add(E, 'UA', null, ua);
  add(E, '时区与语言', null, page.timezone + '，' + navigator.languages.join(', '));
  add(E, '屏幕', null, scr);

  const body = document.getElementById('rows');
  for (const r of rows) {
    const tr = body.insertRow();
    tr.className = r.ok === false ? 'bad' : '';
    for (const text of [r.group, r.name, r.ok === null ? '—' : r.ok ? '通过' : '未通过', r.detail]) tr.insertCell().textContent = text;
  }
  const bad = rows.filter((r) => r.ok === false).length;
  document.getElementById('summary').textContent = bad ? bad + ' 项未通过' : '全部通过';
  return rows;
})();`;

const PAGE = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>反检测自检</title>
<style>
body{font:13px/1.5 -apple-system,system-ui,sans-serif;margin:16px;color:#1e293b}
h1{font-size:18px;margin:0 0 4px}#summary{margin:0 0 12px;color:#475569}
table{border-collapse:collapse;width:100%}td{border-bottom:1px solid #e2e8f0;padding:4px 6px;vertical-align:top;word-break:break-all}
td:nth-child(3){white-space:nowrap}tr.bad td{color:#b91c1c;background:#fef2f2}
</style></head><body><h1>反检测自检</h1><p id="summary">检测中…</p><table><tbody id="rows"></tbody></table>
<script>${PAGE_SCRIPT}</script></body></html>`;

/** 在页面里打开检测页并取结果；检测页的服务取完结果就关 */
export async function runSelfCheck(page: Page): Promise<SelfCheckRow[]> {
  const server = createServer((req, res) => {
    if (req.url !== '/') return void res.writeHead(404).end();
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' }).end(PAGE);
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  try {
    const { port } = server.address() as AddressInfo;
    await page.goto(`http://127.0.0.1:${port}/`, { waitUntil: 'load', timeout: 15_000 });
    return await page.evaluate<SelfCheckRow[]>('window.selfCheck');
  } finally {
    server.close();
  }
}

/** 写日志用的一句话 */
export function summarize(rows: SelfCheckRow[]): string {
  const bad = rows.filter((r) => r.ok === false);
  const passed = rows.filter((r) => r.ok).length;
  return bad.length ? `反检测自检：${passed} 项通过，${bad.length} 项未通过——${bad.map((r) => `${r.name}（${r.detail}）`).join('；')}` : `反检测自检：${passed} 项全部通过`;
}
