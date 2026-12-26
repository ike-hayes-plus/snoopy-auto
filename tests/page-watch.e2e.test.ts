import { expect, it } from 'vitest';
import { watchPages } from '../core/browser/page-watch';
import { launchChrome } from '../core/browser/sessions';
import { AppConfigSchema } from '../shared/types';

it('外部 Chrome：新窗口的去向与网页卡住写进日志（不带参数），卡住时仍能关掉浏览器', async () => {
  const session = await launchChrome(AppConfigSchema.parse({}).browser, { headless: true });
  const logs: string[] = [];
  const { page } = session;
  try {
    watchPages(page.context(), (level, m) => void logs.push(`${level} ${m}`), 1500);
    await page.context().route(/localhost/, (r) =>
      r.fulfill({ contentType: 'text/html', body: r.request().url().includes('game') ? '<script>onbeforeunload = (e) => e.preventDefault(); setTimeout(() => { for (;;); }, 500)</script>' : '<p>大厅</p>' }),
    );
    await page.goto('http://lobby.localhost/');
    // 提交表单开的窗口带着数据，不换到原页面打开
    await page.evaluate(`document.body.append(Object.assign(document.createElement('form'), { id: 'f', method: 'post', target: '_blank', action: '/loading?token=SECRET' })); document.getElementById('f').submit()`);
    await expect.poll(() => logs.length).toBeGreaterThan(0);
    await page.context().pages()[1]!.goto('http://game.localhost/play?token=SECRET');
    await expect.poll(() => logs.at(-1), { timeout: 10_000 }).toMatch(/^warn 网页卡住了，没有响应：game\.localhost\/play。/);
    expect(logs[0]).toMatch(/^info 页面弹出新窗口：/);
    expect(logs).toContain('info 新窗口转到：game.localhost/play');
    expect(logs.join()).not.toContain('SECRET');
    await page.waitForTimeout(3000);
    expect(logs.filter((l) => l.startsWith('warn'))).toHaveLength(1); // 卡着时只提示一次，正常的大厅不提示
  } finally {
    const t = Date.now();
    await session.close();
    expect(Date.now() - t).toBeLessThan(3000);
  }
}, 60_000);
