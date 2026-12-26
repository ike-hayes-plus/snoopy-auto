import { expect, it } from 'vitest';
import { dragTo } from './side-widths';

it('页面宽度固定：一栏变宽多少另一栏就变窄多少，到最小宽度停住', () => {
  const now = { left: 500, right: 518 };
  expect(dragTo('left', 600, now, 1440, 422)).toEqual({ left: 600, right: 418 });
  expect(dragTo('right', 600, now, 1440, 422)).toEqual({ left: 418, right: 600 });
  expect(dragTo('left', 5000, now, 1440, 422)).toEqual({ left: 638, right: 380 });
  expect(dragTo('left', 0, now, 1440, 422)).toEqual({ left: 360, right: 658 });
  expect(dragTo('left', 500, { left: 360, right: 380 }, 1100, 422)).toEqual({ left: 360, right: 380 }); // 两栏都已经最小
});

it('页面宽度不固定：只改拖的那一栏，中间留出最小宽度', () => {
  const now = { left: 360, right: 380 };
  expect(dragTo('left', 500, now, 1440, null)).toEqual({ left: 500, right: 380 });
  expect(dragTo('right', 5000, now, 1440, null)).toEqual({ left: 360, right: 840 });
});
