import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { SecretBox } from '../secrets';
import { LoginState } from './login-state';
import type { BrowserSession } from './sessions';

/** 假的浏览器：页面里现在存着 page，但从不发存储变化的事件（机器忙时事件会晚到） */
function fakeSession(page: { local: Record<string, string>; session: Record<string, string> }) {
  const seeds: string[] = [];
  const answers: Record<string, (p: any) => unknown> = {
    'Network.getAllCookies': () => ({ cookies: [] }),
    'Page.getFrameTree': () => ({ frameTree: { frame: { securityOrigin: 'https://a.test' } } }),
    'DOMStorage.getDOMStorageItems': ({ storageId }) => ({ entries: Object.entries(storageId.isLocalStorage ? page.local : page.session) }),
    'Page.addScriptToEvaluateOnNewDocument': ({ source }) => ({ identifier: String(seeds.push(source)) }),
  };
  const cdp = { on: () => cdp, send: async (method: string, params: unknown) => answers[method]?.(params) ?? {} };
  return { seeds, session: { kind: 'chrome', cdpSession: async () => cdp } as unknown as BrowserSession };
}

it('关闭时直接读页面里的现状：刚登录就关，通知还没到也不会丢', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'login-state-'));
  const box = await SecretBox.open(dir);
  const open = async (page: Parameters<typeof fakeSession>[0]) => {
    const { seeds, session } = fakeSession(page);
    const login = await LoginState.open(dir, 'persist:s1', box, session, (m) => expect.unreachable(m));
    await login.attach(session);
    return { login, seeds };
  };

  const first = await open({ local: { user: 'u1' }, session: { token: 't1' } });
  await first.login.close();
  const second = await open({ local: {}, session: {} });
  expect(second.seeds).toHaveLength(1);
  expect(second.seeds[0]).toContain('{"token":"t1"}');
  expect(second.seeds[0]).toContain('{"user":"u1"}');
  // 还没打开过那个网站就关掉：留着原来的
  await second.login.close();
  expect((await open({ local: {}, session: {} })).seeds[0]).toContain('{"token":"t1"}');
});
