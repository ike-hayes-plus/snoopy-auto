/**
 * 测试页面服务：主页在 127.0.0.1，游戏 iframe 在 localhost（不同站点 → 跨进程 iframe）。
 */
import { createHash } from 'node:crypto';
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

/** 最简 WebSocket 回声：只处理短文本帧（< 126 字节），回 "echo:<内容>" */
function attachEcho(server: Server): void {
  server.on('upgrade', (req, socket) => {
    const accept = createHash('sha1')
      .update(`${req.headers['sec-websocket-key']}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`)
      .digest('base64');
    socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
    socket.on('data', (buf: Buffer) => {
      const opcode = buf[0]! & 0x0f;
      if (opcode === 0x8) return socket.end();
      if (opcode !== 0x1) return;
      const len = buf[1]! & 0x7f;
      const mask = buf.subarray(2, 6);
      const text = Buffer.from(buf.subarray(6, 6 + len).map((b, i) => b ^ mask[i % 4]!)).toString();
      const out = Buffer.from(`echo:${text}`);
      socket.write(Buffer.concat([Buffer.from([0x81, out.length]), out]));
    });
    socket.on('error', () => undefined);
  });
}

export interface FixtureServers {
  host: string;
  /** 厂商台桌页 vendor.html 发的牌：[{ shoe, rounds: [{ result, cards, bankerPoint, playerPair, bankerPair }] }] */
  setVendorShoes(shoes: unknown): void;
  close(): Promise<void>;
}

export async function startFixtures(): Promise<FixtureServers> {
  let shoes = '[]';
  const vendor = async () => (await readFile(join(dir, 'vendor.html'), 'utf8')).replace('__ROUNDS__', shoes);
  const game = await listen('localhost', async (p) => (p === '/game.html' ? readFile(join(dir, 'game.html'), 'utf8') : p === '/vendor.html' ? vendor() : null));
  const gameOrigin = `http://localhost:${(game.address() as AddressInfo).port}`;
  let wsUrl = '';
  const main = await listen('127.0.0.1', async (p) => {
    if (p === '/index.html') return (await readFile(join(dir, 'index.html'), 'utf8')).replace('__GAME_ORIGIN__', gameOrigin);
    if (p === '/ws.html') return (await readFile(join(dir, 'ws.html'), 'utf8')).replace('__WS_URL__', wsUrl);
    if (p === '/vendor.html') return vendor();
    if (p === '/platform.html') return (await readFile(join(dir, 'platform.html'), 'utf8')).replace('__GAME_ORIGIN__', gameOrigin);
    return null;
  });
  attachEcho(main);
  wsUrl = `ws://127.0.0.1:${(main.address() as AddressInfo).port}/echo`;
  const close = (s: Server) => new Promise<void>((r) => s.close(() => r()));
  return {
    host: `http://127.0.0.1:${(main.address() as AddressInfo).port}`,
    setVendorShoes: (v) => void (shoes = JSON.stringify(v)),
    close: async () => {
      main.closeAllConnections();
      game.closeAllConnections();
      await Promise.all([close(main), close(game)]);
    },
  };
}
