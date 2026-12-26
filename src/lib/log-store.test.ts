import { beforeEach, expect, it } from 'vitest';
import { addLogs, clearLogs, currentLogs, MAX_LOGS } from './log-store';

const entries = (n: number, from = 0) => Array.from({ length: n }, (_, i) => ({ time: 0, level: 'info' as const, message: `${from + i}` }));
beforeEach(clearLogs);

it('只留最近的，id 不重复；没有新日志时列表不变', () => {
  addLogs(entries(MAX_LOGS));
  addLogs(entries(5, MAX_LOGS));
  const list = currentLogs();
  expect(list).toHaveLength(MAX_LOGS);
  expect([list[0]!.message, list.at(-1)!.message]).toEqual(['5', `${MAX_LOGS + 4}`]);
  expect(new Set(list.map((l) => l.id)).size).toBe(MAX_LOGS);
  addLogs([]);
  expect(currentLogs()).toBe(list);
});

it('一批就超过上限时也只留最近的', () => {
  addLogs(entries(MAX_LOGS * 3));
  expect(currentLogs()).toHaveLength(MAX_LOGS);
  expect(currentLogs().at(-1)!.message).toBe(`${MAX_LOGS * 3 - 1}`);
});
