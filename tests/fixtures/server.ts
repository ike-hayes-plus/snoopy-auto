/**
 * 测试页面服务：主页在 127.0.0.1，游戏 iframe 在 localhost（不同站点 → 跨进程 iframe）。
 */
import { readFile } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';

const dir = import.meta.dirname;

function listen(host: string, handler: (path: string) => Promise<string | null>): Promise<Server> {
  const server = createServer(async (req, res) => {
    const body = await handler(new URL(req.url ?? '/', 'http://x').pathname);
    if (body === null) {
      res.writeHead(404).end();
      return;
    }
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(body);
  });
  return new Promise((resolve) => server.listen(0, host, () => resolve(server)));
}

export interface FixtureServers {
  host: string;
  close(): Promise<void>;
}

export async function startFixtures(): Promise<FixtureServers> {
  const game = await listen('localhost', async (p) => (p === '/game.html' ? readFile(join(dir, 'game.html'), 'utf8') : null));
  const gameOrigin = `http://localhost:${(game.address() as AddressInfo).port}`;
  const main = await listen('127.0.0.1', async (p) =>
    p === '/index.html' ? (await readFile(join(dir, 'index.html'), 'utf8')).replace('__GAME_ORIGIN__', gameOrigin) : null,
  );
  const close = (s: Server) => new Promise<void>((r) => s.close(() => r()));
  return {
    host: `http://127.0.0.1:${(main.address() as AddressInfo).port}`,
    close: async () => {
      main.closeAllConnections();
      game.closeAllConnections();
      await Promise.all([close(main), close(game)]);
    },
  };
}
