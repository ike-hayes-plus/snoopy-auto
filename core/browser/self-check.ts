/**
 * 反检测自检：在当前浏览器页面打开本机（127.0.0.1）的检测页，按网站常用的手法查一遍：
 * 自动化痕迹（webdriver、全局变量、页面元素、改写过的函数是否像原生）、身份是否自洽（UA / platform / Client Hints /
 * 显卡 / 核数内存 / 屏幕 / 触摸，页面、iframe 与 Worker 是否一致）。结果显示在页面上，也返回给调用方写日志。
 * 检测页自己只留一个全局 selfCheck（Promise），取结果用。
 */
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Page } from 'playwright-core';
import { lang, t } from '../../shared/i18n';

export interface SelfCheckRow {
  group: string;
  name: string;
  /** null 为仅显示 */
  ok: boolean | null;
  detail: string;
}

/** 检测页里的文字：主进程按当前语言取好，序列化进页面（页面里没有 t()） */
function texts() {
  return {
    htmlLang: lang() === 'en' ? 'en' : 'zh-CN',
    title: t('反检测自检', 'Anti-detection self-check'),
    checking: t('检测中…', 'Checking…'),
    webgl: t('WebGL 不可用', 'WebGL unavailable'),
    timeout: t('超时', 'Timed out'),
    sep: t('；', '; '),
    colon: t('：', ': '),
    comma: t('，', ', '),
    none: t('无', 'none'),
    automation: t('自动化痕迹', 'Automation traces'),
    globals: t('页面全局变量', 'Page globals'),
    elements: t('页面元素', 'Page elements'),
    webdriverGetter: t('navigator.webdriver 读取', 'navigator.webdriver getter'),
    coresGetter: t('navigator.hardwareConcurrency 读取', 'navigator.hardwareConcurrency getter'),
    looksNative: t(' 像原生', ' looks native'),
    missing: t('不存在', 'missing'),
    error: t('出错：', 'error: '),
    toStringIs: t('toString 为 ', 'toString is '),
    otherToStringIs: t('另一个 iframe 的 toString 为 ', 'toString from another iframe is '),
    nameIs: t('name 为 ', 'name is '),
    hasPrototype: t('带 prototype', 'has prototype'),
    yes: t('是', 'yes'),
    stack: t('出错时的调用栈', 'Stack trace on error'),
    identity: t('身份一致', 'Identity consistency'),
    uaPlatform: t('UA 与 navigator.platform', 'UA vs navigator.platform'),
    uaHints: t('UA 与 Client Hints（userAgentData）', 'UA vs Client Hints (userAgentData)'),
    uaChrome: t('UA 与 window.chrome', 'UA vs window.chrome'),
    present: t('有', 'present'),
    uaGpu: t('UA 与显卡', 'UA vs GPU'),
    safariCores: t('Safari：核数与 deviceMemory', 'Safari: cores and deviceMemory'),
    coresMemory: t('核数与内存', 'Cores and memory'),
    cores: t(' 核，', ' cores, '),
    viewport: t('，视口 ', ', viewport '),
    pixelRatio: t('，像素比 ', ', pixel ratio '),
    screenViewport: t('屏幕与视口', 'Screen and viewport'),
    androidVoices: t('Android：语音合成没有本机语音', 'Android: no local speech synthesis voices'),
    voices: t(' 个', ' voices'),
    env: t('环境', 'Environment'),
    speech: t('语音合成', 'Speech synthesis'),
    touch: t('移动端触摸', 'Mobile touch'),
    touchPoints: t(' 个触摸点', ' touch points'),
    pageIframe: t('页面与 iframe 一致', 'Page matches iframe'),
    pageWorker: t('页面与 Worker 一致', 'Page matches Worker'),
    same: t('一致', 'match'),
    canvasTwice: t('Canvas 同页两次读数一致', 'Canvas: two reads on the same page match'),
    tzLang: t('时区与语言', 'Time zone and languages'),
    screen: t('屏幕', 'Screen'),
    pass: t('通过', 'Pass'),
    fail: t('未通过', 'Fail'),
    nFailed: t(' 项未通过', ' failed'),
    allPassed: t('全部通过', 'All passed'),
  };
}
type Texts = ReturnType<typeof texts>;

/** 页面与 Worker 里取的身份（自包含，序列化进页面）；三处用同一份，取不到显卡时的文字也一样 */
const probe = (L: Texts) => `(() => {
  let renderer = '';
  try {
    const gl = new OffscreenCanvas(8, 8).getContext('webgl');
    renderer = gl.getParameter(gl.getExtension('WEBGL_debug_renderer_info').UNMASKED_RENDERER_WEBGL);
  } catch (e) { renderer = ${JSON.stringify(L.webgl)}; }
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

const pageScript = (L: Texts) => `window.selfCheck = (async () => {
  const L = ${JSON.stringify(L)};
  const rows = [];
  const add = (group, name, ok, detail) => rows.push({ group, name, ok, detail: String(detail) });
  const timeout = (p) => Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error(L.timeout)), 5000))]);
  const PROBE = ${JSON.stringify(probe(L))};
  const page = eval(PROBE);
  const ua = page.ua;
  const os = /iPhone/.test(ua) ? 'iphone' : /iPad/.test(ua) ? 'ipad' : /Android/.test(ua) ? 'android' : /Mac OS X/.test(ua) ? 'mac' : /Windows/.test(ua) ? 'windows' : 'linux';
  const safari = !/Chrome\\//.test(ua);
  const mobile = os === 'iphone' || os === 'ipad' || os === 'android';

  // ── 自动化痕迹 ──
  const T = L.automation;
  add(T, 'navigator.webdriver', navigator.webdriver === false || (safari && navigator.webdriver === undefined), navigator.webdriver);
  const leaks = Object.getOwnPropertyNames(window).filter((k) => /__pageBridge|__pageKit|__rawPixels|playwright|puppeteer|__pw|cdc_|selenium|webdriver|domAutomation/i.test(k));
  add(T, L.globals, leaks.length === 0, leaks.join(', ') || L.none);
  const nodes = [...document.querySelectorAll('*')].filter((el) => /page-overlay|playwright/i.test(el.tagName) || [...el.attributes].some((a) => /page-overlay|playwright/i.test(a.name)));
  add(T, L.elements, nodes.length === 0, nodes.map((el) => el.tagName.toLowerCase()).join(', ') || L.none);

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
    [L.webdriverGetter, getter(Navigator.prototype, 'webdriver'), 'get webdriver'],
    [L.coresGetter, getter(Navigator.prototype, 'hardwareConcurrency'), 'get hardwareConcurrency'],
  ];
  const frame = document.createElement('iframe');
  frame.style.display = 'none';
  document.body.appendChild(frame);
  const otherToString = frame.contentWindow.Function.prototype.toString;
  const nativeText = (name) => 'function ' + name + '() { [native code] }';
  for (const [label, fn, name] of fns) {
    if (typeof fn !== 'function') { add(T, label + L.looksNative, null, L.missing); continue; }
    const problems = [];
    let text = '';
    try { text = toString.call(fn); } catch (e) { text = L.error + e.message; }
    if (text !== nativeText(name)) problems.push(L.toStringIs + text.slice(0, 60));
    let other = '';
    try { other = otherToString.call(fn); } catch (e) { other = L.error + e.message; }
    if (other !== nativeText(name)) problems.push(L.otherToStringIs + other.slice(0, 60));
    if (fn.name !== name) problems.push(L.nameIs + fn.name);
    if ('prototype' in fn) problems.push(L.hasPrototype);
    add(T, label + L.looksNative, problems.length === 0, problems.join(L.sep) || L.yes);
  }
  // 改写过的函数抛错时，调用栈不应露出注入脚本
  function probeCaller() { return document.createElement('canvas').getContext('2d').getImageData(0, 0, 0, 0); }
  let stack = '';
  try { probeCaller(); } catch (e) { stack = String(e.stack); }
  const second = stack.split('\\n')[1] || '';
  add(T, L.stack, /probeCaller/.test(second) && !/playwright|__puppeteer/i.test(stack), second.trim() || stack.slice(0, 80));

  // ── 身份一致 ──
  const I = L.identity;
  const platforms = { iphone: ['iPhone'], ipad: ['iPad', 'MacIntel'], android: ['Linux armv81', 'Linux armv8l', 'Linux aarch64'], mac: ['MacIntel'], windows: ['Win32'], linux: ['Linux x86_64'] };
  add(I, L.uaPlatform, platforms[os].includes(page.platform), page.platform);
  const uaDataPlatform = { android: 'Android', mac: 'macOS', windows: 'Windows', linux: 'Linux' }[os];
  add(I, L.uaHints, safari ? page.uaData === null : page.uaData === uaDataPlatform, page.uaData ?? L.none);
  add(I, L.uaChrome, safari ? !('chrome' in window) : 'chrome' in window, 'chrome' in window ? L.present : L.none);
  const gpuOk = /SwiftShader|llvmpipe|Software/i.test(page.renderer)
    ? false
    : os === 'iphone' || os === 'ipad' ? /^Apple GPU$/.test(page.renderer)
    : os === 'android' ? /Mali|Adreno|PowerVR|Xclipse/.test(page.renderer)
    : os === 'mac' ? /Apple|Intel|AMD/.test(page.renderer)
    : true;
  add(I, L.uaGpu, gpuOk, page.renderer);
  if (safari) add(I, L.safariCores, [2, 4, 8].includes(page.cores) && page.memory === null, page.cores + L.cores + 'deviceMemory ' + (page.memory ?? L.none));
  else add(I, L.coresMemory, page.cores > 0 && (page.memory === null || page.memory <= (mobile ? 8 : 32)), page.cores + L.cores + (page.memory ?? L.none) + ' GB');
  const scr = screen.width + '×' + screen.height + L.viewport + innerWidth + '×' + innerHeight + L.pixelRatio + devicePixelRatio;
  add(I, L.screenViewport, screen.width >= innerWidth && screen.height >= innerHeight && (!mobile || screen.width <= 1366), scr);
  const voices = speechSynthesis.getVoices();
  if (os === 'android') add(I, L.androidVoices, voices.length === 0, voices.length + L.voices);
  else add(L.env, L.speech, null, voices.length + L.voices);
  if (mobile) add(I, L.touch, navigator.maxTouchPoints > 0 && 'ontouchstart' in window, navigator.maxTouchPoints + L.touchPoints);
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  const diff = (a, b) => Object.keys(a).filter((k) => !same(a[k], b[k])).map((k) => k + L.colon + a[k] + ' / ' + b[k]).join(L.sep);
  const inFrame = frame.contentWindow.eval(PROBE);
  add(I, L.pageIframe, same(page, inFrame), diff(page, inFrame) || L.same);
  try {
    const src = URL.createObjectURL(new Blob(['postMessage(' + PROBE + ')'], { type: 'text/javascript' }));
    const inWorker = await timeout(new Promise((r) => { const w = new Worker(src); w.onmessage = (e) => { r(e.data); w.terminate(); }; }));
    add(I, L.pageWorker, same(page, inWorker), diff(page, inWorker) || L.same);
  } catch (e) { add(I, L.pageWorker, false, e.message); }
  const draw = () => { const c = document.createElement('canvas'); c.width = 120; c.height = 30; const x = c.getContext('2d'); x.font = '14px Arial'; x.fillText('self check 自检', 2, 18); return c.toDataURL(); };
  add(I, L.canvasTwice, draw() === draw(), '');
  frame.remove();

  // ── 环境（仅显示） ──
  const E = L.env;
  add(E, 'UA', null, ua);
  add(E, L.tzLang, null, page.timezone + L.comma + navigator.languages.join(', '));
  add(E, L.screen, null, scr);

  const body = document.getElementById('rows');
  for (const r of rows) {
    const tr = body.insertRow();
    tr.className = r.ok === false ? 'bad' : '';
    for (const text of [r.group, r.name, r.ok === null ? '—' : r.ok ? L.pass : L.fail, r.detail]) tr.insertCell().textContent = text;
  }
  const bad = rows.filter((r) => r.ok === false).length;
  document.getElementById('summary').textContent = bad ? bad + L.nFailed : L.allPassed;
  return rows;
})();`;

const pageHtml = (L: Texts) => `<!doctype html><html lang="${L.htmlLang}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${L.title}</title>
<style>
body{font:13px/1.5 -apple-system,system-ui,sans-serif;margin:16px;color:#1e293b}
h1{font-size:18px;margin:0 0 4px}#summary{margin:0 0 12px;color:#475569}
table{border-collapse:collapse;width:100%}td{border-bottom:1px solid #e2e8f0;padding:4px 6px;vertical-align:top;word-break:break-all}
td:nth-child(3){white-space:nowrap}tr.bad td{color:#b91c1c;background:#fef2f2}
</style></head><body><h1>${L.title}</h1><p id="summary">${L.checking}</p><table><tbody id="rows"></tbody></table>
<script>${pageScript(L)}</script></body></html>`;

/** 在页面里打开检测页并取结果；检测页的服务取完结果就关 */
export async function runSelfCheck(page: Page): Promise<SelfCheckRow[]> {
  const html = pageHtml(texts());
  const server = createServer((req, res) => {
    if (req.url !== '/') return void res.writeHead(404).end();
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' }).end(html);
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
  return bad.length
    ? t(
        `反检测自检：${passed} 项通过，${bad.length} 项未通过——${bad.map((r) => `${r.name}（${r.detail}）`).join('；')}`,
        `Anti-detection self-check: ${passed} passed, ${bad.length} failed: ${bad.map((r) => `${r.name} (${r.detail})`).join('; ')}`,
      )
    : t(`反检测自检：${passed} 项全部通过`, `Anti-detection self-check: all ${passed} passed`);
}
