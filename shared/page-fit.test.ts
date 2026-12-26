import { describe, expect, it } from 'vitest';
import { fitPage, MIN_PAGE_HEIGHT } from './page-fit';

const phone = { kind: 'builtin' as const, pageMode: 'h5' as const, responsive: false, fitHeight: true, viewport: { width: 390, height: 844 } };

describe('fitPage', () => {
  it('页面高度跟着窗口走，按 100% 显示；窗口再高也不超过机型', () => {
    expect(fitPage(phone, { width: 390, height: 791.5 }, 'fit')).toEqual({ width: 390, height: 791, scale: 1 });
    expect(fitPage(phone, { width: 600, height: 1200 }, 'fit')).toEqual({ width: 390, height: 844, scale: 1 });
  });

  it('太矮时停在最小高度，这时才缩小', () => {
    expect(fitPage(phone, { width: 390, height: 480 }, 'fit')).toEqual({ width: 390, height: MIN_PAGE_HEIGHT, scale: 480 / MIN_PAGE_HEIGHT });
  });

  it('选了显示比例：高度按比例换算；宽度不够照样缩小', () => {
    expect(fitPage(phone, { width: 390, height: 400 }, 0.5)).toEqual({ width: 390, height: 800, scale: 0.5 });
    expect(fitPage(phone, { width: 195, height: 800 }, 'fit')).toEqual({ width: 390, height: 800, scale: 0.5 });
  });

  it('运行中高度不变：窗口变高不动，变矮就缩小；换了机型不沿用', () => {
    const locked = { width: 390, height: 760 };
    expect(fitPage(phone, { width: 390, height: 840 }, 'fit', locked)).toEqual({ width: 390, height: 760, scale: 1 });
    expect(fitPage(phone, { width: 390, height: 380 }, 'fit', locked)).toEqual({ width: 390, height: 760, scale: 0.5 });
    expect(fitPage({ ...phone, viewport: { width: 360, height: 800 } }, { width: 390, height: 700 }, 'fit', locked).height).toBe(700);
  });

  it('完整机型高度、标准 Web、横屏：大小不变，放不下就缩小；自适应填满', () => {
    const area = { width: 2000, height: 422 };
    expect(fitPage({ ...phone, fitHeight: false }, area, 'fit')).toEqual({ width: 390, height: 844, scale: 0.5 });
    expect(fitPage({ ...phone, pageMode: 'web' }, area, 'fit').height).toBe(844);
    expect(fitPage({ ...phone, viewport: { width: 844, height: 390 } }, area, 'fit').height).toBe(390);
    expect(fitPage({ ...phone, responsive: true }, area, 'fit')).toEqual({ width: 2000, height: 422, scale: 1 });
  });
});
