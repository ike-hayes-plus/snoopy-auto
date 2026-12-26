import { mkdtemp, readdir, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { LogEntry } from '../shared/ipc';
import { formatLine, LogSink } from './log-sink';

const tempDir = () => mkdtemp(join(tmpdir(), 'test-log-'));
const DAY = 86_400_000;
const T0 = new Date(2026, 11, 9, 17, 9, 45, 676).getTime();
const entry = (message: string, level: LogEntry['level'] = 'info', time = T0): LogEntry => ({ time, level, message });

afterEach(() => vi.useRealTimers());

describe('日志出口', () => {
  it('合并后批量推送，并按本地日期写入文件', async () => {
    vi.useFakeTimers();
    const dir = await tempDir();
    const pushed: LogEntry[][] = [];
    const sink = new LogSink(dir, (b) => pushed.push(b), { now: () => T0 });
    sink.write(entry('a'));
    sink.write(entry('b', 'warn'));
    sink.write({ ...entry('c\n第二行', 'error'), file: '/x/失败_1.png' });
    expect(pushed).toHaveLength(0);
    vi.advanceTimersByTime(100);
    expect(pushed).toHaveLength(1);
    expect(pushed[0]!.map((e) => e.message)).toEqual(['a', 'b', 'c\n第二行']);
    expect(await readFile(join(dir, '2026-12-09.log'), 'utf8')).toBe(
      '2026-12-09 17:09:45.676 INFO  a\n2026-12-09 17:09:45.676 WARN  b\n2026-12-09 17:09:45.676 ERROR c\n    第二行  [/x/失败_1.png]\n',
    );
  });

  it('debug 只写文件，不推送到界面', async () => {
    vi.useFakeTimers();
    const dir = await tempDir();
    const pushed: LogEntry[][] = [];
    const sink = new LogSink(dir, (b) => pushed.push(b), { now: () => T0 });
    sink.write(entry('等到了', 'debug'));
    sink.flush();
    expect(pushed).toEqual([]);
    sink.write(entry('等到了', 'debug'));
    sink.write(entry('点了'));
    sink.flush();
    expect(pushed.map((b) => b.map((e) => e.message))).toEqual([['点了']]);
    expect((await readFile(join(dir, '2026-12-09.log'), 'utf8')).match(/DEBUG 等到了/g)).toHaveLength(2);
  });

  it('换天写入新文件，并清理超过保留天数的旧文件', async () => {
    const dir = await tempDir();
    await writeFile(join(dir, '2026-11-01.log'), 'old');
    await writeFile(join(dir, '2026-12-01.log'), 'recent');
    await writeFile(join(dir, 'notes.txt'), 'keep');
    let now = T0;
    const sink = new LogSink(dir, () => undefined, { now: () => now });
    sink.write(entry('今天'));
    sink.flush();
    now += DAY;
    sink.write(entry('明天', 'info', now));
    sink.flush();
    expect((await readdir(dir)).sort()).toEqual(['2026-12-01.log', '2026-12-09.log', '2026-12-10.log', 'notes.txt']);
    expect(await readFile(join(dir, '2026-12-10.log'), 'utf8')).toContain('明天');
  });

  it('单日写到上限就换名接着写，最新的总在；重启后仍按已写大小判断', async () => {
    const dir = await tempDir();
    const pushed: LogEntry[] = [];
    const open = () => new LogSink(dir, (b) => pushed.push(...b), { now: () => T0, maxFileBytes: 300 });
    let sink = open();
    for (let i = 0; i < 20; i++) {
      if (i === 10) sink = open();
      sink.write(entry(`消息 ${i}。${'x'.repeat(30)}`));
      sink.flush();
    }
    expect((await readdir(dir)).sort()).toEqual(['2026-12-09.1.log', '2026-12-09.log']);
    const [old, now] = await Promise.all(['2026-12-09.1.log', '2026-12-09.log'].map((f) => readFile(join(dir, f), 'utf8')));
    expect(now).toContain('消息 19。');
    expect(Math.max(Buffer.byteLength(old!), Buffer.byteLength(now!))).toBeLessThanOrEqual(300);
    // 两个文件接得上，中间没漏
    const kept = [...(old! + now!).matchAll(/消息 (\d+)。/g)].map((m) => Number(m[1]));
    expect(kept).toEqual(Array.from({ length: kept.length }, (_, i) => 20 - kept.length + i));
    expect(pushed).toHaveLength(20);
  });

  it('全部日志加起来超过总上限时从最旧的删起，别的文件不动', async () => {
    const dir = await tempDir();
    for (const f of ['2026-12-05.log', '2026-12-06.log', '2026-12-07.1.log', '2026-12-07.log', 'notes.txt']) await writeFile(join(dir, f), 'x'.repeat(100));
    const sink = new LogSink(dir, () => undefined, { now: () => T0, maxFileBytes: 100, maxTotalBytes: 300 });
    sink.write(entry('今天'));
    sink.flush();
    expect((await readdir(dir)).sort()).toEqual(['2026-12-07.1.log', '2026-12-07.log', '2026-12-09.log', 'notes.txt']);
  });

  it('一下子来太多时，推给界面的只有最近 1000 条，文件里是全的', async () => {
    const dir = await tempDir();
    const pushed: LogEntry[] = [];
    const sink = new LogSink(dir, (b) => pushed.push(...b), { now: () => T0 });
    for (let i = 0; i < 1500; i++) sink.write(entry(`第${i}条`));
    sink.flush();
    expect([pushed.length, pushed.at(-1)!.message]).toEqual([1000, '第1499条']);
    expect((await readFile(join(dir, '2026-12-09.log'), 'utf8')).trim().split('\n')).toHaveLength(1500);
  });

  it('日志目录不可写时不抛错，界面提示一次', async () => {
    const file = join(await tempDir(), '是文件');
    await writeFile(file, '');
    const pushed: LogEntry[] = [];
    const sink = new LogSink(file, (b) => pushed.push(...b), { now: () => T0 });
    sink.write(entry('a'));
    sink.flush();
    sink.flush();
    sink.write(entry('b'));
    sink.flush();
    expect(pushed.map((e) => e.message)).toEqual(['a', expect.stringContaining('日志文件写入失败'), 'b']);
  });

  it('格式化：多行缩进，附带文件路径', () => {
    expect(formatLine({ ...entry('x'), file: '/a.png' })).toBe('2026-12-09 17:09:45.676 INFO  x  [/a.png]\n');
  });
});
