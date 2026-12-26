/**
 * 指纹探测页：measure() 取页面、JS 新建的 iframe、专用 / 共享 / Service Worker 的身份与显卡，
 * noise() 取 Canvas / Audio 结果。外部 Chrome 与内置浏览器的指纹端到端共用。
 */
import { RAW_PIXELS } from '../../core/browser/fingerprint-mask';

/** 在页面或 Worker 里取身份与显卡 */
export const PROBE = `(async () => {
  const gl = new OffscreenCanvas(8, 8).getContext('webgl');
  return {
    ua: navigator.userAgent,
    platform: navigator.platform,
    uaPlatform: navigator.userAgentData ? navigator.userAgentData.platform : null,
    renderer: gl.getParameter(gl.getExtension('WEBGL_debug_renderer_info').UNMASKED_RENDERER_WEBGL),
  };
})()`;

export const PAGE = `<!doctype html><meta charset="utf-8"><body><script>
const PROBE = ${JSON.stringify(PROBE)};
// 机器刚开机时第一次启动显卡进程很慢（Windows CI 上超过 5 秒）
const timeout = (p) => Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), 20000))]);
window.measure = async () => {
  const blob = (src) => URL.createObjectURL(new Blob([src], { type: 'text/javascript' }));
  const worker = await timeout(new Promise((r) => { const w = new Worker(blob('self.onmessage = async () => postMessage(await ' + PROBE + ')')); w.onmessage = (e) => r(e.data); w.postMessage(1); }));
  const shared = await timeout(new Promise((r) => { const w = new SharedWorker(blob('onconnect = async (e) => e.ports[0].postMessage(await ' + PROBE + ')')); w.port.onmessage = (e) => r(e.data); w.port.start(); }));
  const reg = await navigator.serviceWorker.register('/sw.js');
  const sw = reg.active || reg.installing || reg.waiting;
  if (sw.state !== 'activated') await timeout(new Promise((r) => sw.addEventListener('statechange', () => sw.state === 'activated' && r())));
  const service = await timeout(new Promise((r) => { navigator.serviceWorker.onmessage = (e) => r(e.data); sw.postMessage(1); }));
  const f = document.createElement('iframe');
  document.body.appendChild(f);
  const iframe = await f.contentWindow.eval(PROBE);
  const page = await eval(PROBE);
  const getParameter = WebGLRenderingContext.prototype.getParameter;
  // 改写过的原生函数抛错时，栈顶应是调用方而不是注入脚本
  function probeCaller() { return document.createElement('canvas').getContext('2d').getImageData(0, 0, 0, 0); }
  let stackTop = '';
  try { probeCaller(); } catch (e) { stackTop = e.stack.split('\\n')[1].trim().split(' ')[1]; }
  return { page, iframe, worker, shared, service, webdriver: navigator.webdriver, native: getParameter.toString() + '|' + getParameter.name, stackTop };
};
window.noise = async () => {
  const draw = () => {
    const c = document.createElement('canvas'); c.width = 200; c.height = 40;
    const x = c.getContext('2d'); x.font = '16px Arial'; x.fillStyle = '#069'; x.fillText('canvas 指纹 😃', 2, 20);
    return c.toDataURL();
  };
  const solid = () => {
    const c = document.createElement('canvas'); c.width = 20; c.height = 20;
    const x = c.getContext('2d'); x.fillStyle = '#3a7'; x.fillRect(0, 0, 20, 20);
    const d = x.getImageData(0, 0, 20, 20).data;
    for (let i = 0; i < d.length; i += 4) if (d[i] !== d[0] || d[i + 1] !== d[1] || d[i + 2] !== d[2]) return false;
    return true;
  };
  const ctx = new OfflineAudioContext(1, 44100, 44100);
  const o = ctx.createOscillator(); o.type = 'triangle'; o.frequency.value = 10000;
  const comp = ctx.createDynamicsCompressor(); o.connect(comp); comp.connect(ctx.destination); o.start(0);
  const d = (await ctx.startRendering()).getChannelData(0);
  let audio = 0; for (let i = 0; i < d.length; i++) audio += Math.abs(d[i]);
  // 带 RAW_PIXELS 读到的原始像素与加了噪声的不同
  const rawDiff = () => {
    const c = document.createElement('canvas'); c.width = 200; c.height = 40;
    const x = c.getContext('2d'); x.font = '16px Arial'; x.fillText('canvas 指纹 😃', 2, 20);
    const noisy = x.getImageData(0, 0, 200, 40).data;
    const raw = x.getImageData(0, 0, 200, 40, { ${JSON.stringify(RAW_PIXELS)}: true }).data;
    let n = 0; for (let i = 0; i < raw.length; i++) if (raw[i] !== noisy[i]) n++;
    return n;
  };
  return { canvas: draw(), canvasAgain: draw(), solid: solid(), audio, rawDiff: rawDiff() };
};
</script>`;

export const SW = `self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(clients.claim()));
self.onmessage = async (e) => e.source.postMessage(await ${PROBE});`;
