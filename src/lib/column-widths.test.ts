import { expect, it } from 'vitest';
import { dragColumns, dragView } from './column-widths';

it('两列之间：一列变宽多少另一列就变窄多少，到最小宽度停住', () => {
  const now = { left: 500, right: 518 };
  expect(dragColumns(600, now)).toEqual({ left: 600, right: 418 });
  expect(dragColumns(5000, now)).toEqual({ left: 638, right: 380 });
  expect(dragColumns(0, now)).toEqual({ left: 360, right: 658 });
  expect(dragColumns(500, { left: 360, right: 340 })).toEqual({ left: 360, right: 340 }); // 放不下，不动
});

it('画面与左列之间：只改左列，画面留出最小宽度', () => {
  const now = { left: 360, right: 380 };
  expect(dragView(500, now, 700)).toEqual({ left: 500, right: 380 });
  expect(dragView(5000, now, 700)).toEqual({ left: 820, right: 380 });
  expect(dragView(500, now, 200)).toEqual(now);
});
