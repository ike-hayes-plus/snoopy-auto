import { describe, expect, it } from 'vitest';
import { acceptedClientHints, chromeBrands, clientHintHeaders, desktopIdentity, IPHONE_UA, mobileProfile, sendsClientHints } from './devices';

describe('mobileProfile', () => {
  const profile = (width: number, height: number, responsive = false) => mobileProfile({ viewport: { width, height }, responsive }, '156.0.8078.129');

  const iphone = {
    userAgent: IPHONE_UA,
    platform: 'iPhone',
    deviceScaleFactor: 3,
    screen: { width: 390, height: 844 },
    gpu: expect.objectContaining({ renderer: 'Apple GPU' }),
    hardware: { cores: 4, memory: null },
  };

  it('iPhone / iPad：Safari 的 UA 与 platform，没有 Client Hints，显卡报 Apple GPU', () => {
    expect(profile(390, 844)).toEqual(iphone);
    expect(profile(375, 667)).toMatchObject({ deviceScaleFactor: 2, screen: { width: 375, height: 667 } });
    expect(profile(768, 1024)).toMatchObject({ userAgent: expect.stringContaining('(iPad; CPU OS 18_0'), platform: 'iPad', deviceScaleFactor: 2, gpu: { renderer: 'Apple GPU' } });
    expect(profile(768, 1024).userAgentMetadata).toBeUndefined();
  });

  it('Android：Chrome 的 UA、platform 与移动端 Client Hints', () => {
    const p = profile(360, 800);
    expect(p).toMatchObject({
      userAgent: 'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/156.0.0.0 Mobile Safari/537.36',
      platform: 'Linux armv81',
      deviceScaleFactor: 3,
      userAgentMetadata: { platform: 'Android', platformVersion: '14.0.0', mobile: true, formFactors: ['Mobile'], model: 'SM-G991B' },
      gpu: { vendor: 'ARM', renderer: 'Mali-G78' },
      screen: { width: 360, height: 800 },
      hardware: { cores: 8, memory: 8 },
    });
    expect(p.userAgentMetadata!.brands.map((b) => b.brand)).toContain('Google Chrome');
  });

  it('自定义尺寸、桌面尺寸、自适应按默认 iPhone（屏幕也报 iPhone 15 Pro 的，不随视口变）', () => {
    for (const p of [profile(500, 900), profile(1280, 800), profile(360, 800, true)]) {
      expect(p).toEqual(iphone);
    }
  });
});

describe('chromeBrands', () => {
  it('与真 Chrome 158 一致', () => {
    expect(chromeBrands('158.0.8127.108')).toEqual({
      brands: [
        { brand: 'Chromium', version: '158' },
        { brand: 'Not.A/Brand', version: '24' },
        { brand: 'Google Chrome', version: '158' },
      ],
      fullVersionList: [
        { brand: 'Chromium', version: '158.0.8127.108' },
        { brand: 'Not.A/Brand', version: '24.0.0.0' },
        { brand: 'Google Chrome', version: '158.0.8127.108' },
      ],
    });
  });

  it('三个品牌齐全，假品牌随版本变化', () => {
    const { brands } = chromeBrands('156.0.8078.129');
    expect(brands).toHaveLength(3);
    expect(brands.every(Boolean)).toBe(true);
    expect(brands.find((b) => b.brand.startsWith('Not'))).not.toEqual({ brand: 'Not.A/Brand', version: '24' });
  });
});

describe('desktopIdentity', () => {
  const ua = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/156.0.8078.129 Safari/537.36';

  it('UA 版本精简为 主版本.0.0.0，系统种类沿用，系统版本、架构、显卡报固定值', () => {
    const id = desktopIdentity(ua, '156.0.8078.129', 'macOS');
    expect(id.userAgent).toBe(ua.replace('156.0.8078.129', '156.0.0.0'));
    expect(id.platform).toBe('');
    expect(id.userAgentMetadata).toMatchObject({ platform: 'macOS', platformVersion: '15.6.1', architecture: 'arm', bitness: '64', mobile: false, formFactors: ['Desktop'] });
    expect(id.gpu.renderer).toContain('Apple M1');

    const win = desktopIdentity(ua.replace('Macintosh; Intel Mac OS X 10_15_7', 'Windows NT 10.0; Win64; x64'), '156.0.8078.129', 'Windows');
    expect(win.userAgentMetadata).toMatchObject({ platform: 'Windows', platformVersion: '19.0.0', architecture: 'x86', bitness: '64' });
    expect(win.gpu.renderer).toContain('Direct3D11');
  });

  it('无头 Chrome 的 UA 改回普通 Chrome', () => {
    expect(desktopIdentity(ua.replace('Chrome/', 'HeadlessChrome/'), '156.0.8078.129', 'macOS').userAgent).toBe(ua.replace('156.0.8078.129', '156.0.0.0'));
  });

  it('Client Hints 请求头', () => {
    expect(clientHintHeaders(desktopIdentity(ua, '158.0.8127.108', 'macOS'))).toEqual({
      'sec-ch-ua': '"Chromium";v="158", "Not.A/Brand";v="24", "Google Chrome";v="158"',
      'sec-ch-ua-mobile': '?0',
      'sec-ch-ua-platform': '"macOS"',
    });
    expect(clientHintHeaders(mobileProfile({ viewport: { width: 390, height: 844 }, responsive: false }, '158.0.0.0'))).toBeNull();
  });

  it('服务器用 Accept-CH 要过的高熵项才发送', () => {
    const android = mobileProfile({ viewport: { width: 360, height: 800 }, responsive: false }, '158.0.8127.108');
    const requested = acceptedClientHints('Sec-CH-UA-Platform-Version, sec-ch-ua-model,Sec-CH-UA-Full-Version-List, Sec-CH-Prefers-Color-Scheme');
    expect(clientHintHeaders(android, requested)).toEqual({
      'sec-ch-ua': '"Chromium";v="158", "Not.A/Brand";v="24", "Google Chrome";v="158"',
      'sec-ch-ua-mobile': '?1',
      'sec-ch-ua-platform': '"Android"',
      'sec-ch-ua-platform-version': '"14.0.0"',
      'sec-ch-ua-model': '"SM-G991B"',
      'sec-ch-ua-full-version-list': '"Chromium";v="158.0.8127.108", "Not.A/Brand";v="24.0.0.0", "Google Chrome";v="158.0.8127.108"',
    });
  });
});

describe('sendsClientHints', () => {
  it('只对安全来源发送', () => {
    for (const u of ['https://a.com/x', 'wss://a.com', 'http://localhost:3000/', 'http://127.0.0.1:8080/', 'http://app.localhost/', 'http://[::1]/']) {
      expect(sendsClientHints(u), u).toBe(true);
    }
    for (const u of ['http://a.com/', 'data:text/html,x', 'about:blank', 'file:///a', 'not a url']) {
      expect(sendsClientHints(u), u).toBe(false);
    }
  });
});
