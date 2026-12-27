/** 反检测在跨站 iframe 里也要生效：同一个页面里放一个跨站框架，两边各取一份身份与自动化痕迹来比 */
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';

/** chrome 写出里面有什么：Chrome 加载扩展时会把去掉的 window.chrome 又装回来（带 app、runtime），偶尔不一致时好认 */
const PROBE = `(() => {
  const gl = document.createElement('canvas').getContext('webgl');
  const info = gl && gl.getExtension('WEBGL_debug_renderer_info');
  return {
    ua: navigator.userAgent, platform: navigator.platform, webdriver: navigator.webdriver, touch: navigator.maxTouchPoints,
    cores: navigator.hardwareConcurrency, memory: navigator.deviceMemory, hints: navigator.userAgentData && navigator.userAgentData.platform,
    renderer: info ? gl.getParameter(info.UNMASKED_RENDERER_WEBGL) : null, chrome: 'chrome' in window && Object.getOwnPropertyNames(window.chrome || {}).join(), languages: navigator.languages.join(),
    timezone: Intl.DateTimeFormat().resolvedOptions().timeZone, screen: screen.width + 'x' + screen.height, dpr: devicePixelRatio,
    leaks: Object.getOwnPropertyNames(window).filter((k) => /__pageBridge|__pageKit|__rawPixels|playwright|__pw|webdriver/i.test(k)),
  };
})()`;

/** 顶层页面在 127.0.0.1，框架在 localhost（算不同站点）；页面里 window.both 为 Promise<{ page, frame }> */
export async function startCrossFrame(): Promise<{ url: string; close(): void }> {
  const server = createServer((req, res) => {
    const { port } = server.address() as AddressInfo;
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    if (req.url === '/frame') return void res.end(`<script>parent.postMessage(${PROBE}, '*')</script>`);
    res.end(`<meta name="viewport" content="width=device-width"><body><script>
      window.both = new Promise((r) => { onmessage = (e) => r({ page: ${PROBE}, frame: e.data }); });
      const f = document.createElement('iframe'); f.src = 'http://localhost:${port}/frame'; document.body.append(f);
    </script></body>`);
  });
  await new Promise<void>((r) => server.listen(0, () => r()));
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/`,
    close: () => {
      server.closeAllConnections();
      server.close();
    },
  };
}
