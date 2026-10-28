import { describe, expect, it } from 'vitest';
import { spreadStacked } from './format';

/** UI-0: tables never placed share 0,0; the plan view lays them side by side. */
describe('spreadStacked', () => {
  const t = (id: string, x = 0, y = 0) => ({ id, x, y, width: 100, height: 100 });

  it('leaves placed tables exactly where they are', () => {
    const placed = [t('a', 0, 0), t('b', 200, 0), t('c', 0, 300)];
    expect(spreadStacked(placed, 1200)).toEqual(placed);
  });

  it('lays tables on one spot in a row from it, wrapping inside the room', () => {
    const out = spreadStacked([t('p1'), t('t1'), t('t2'), t('x', 500, 500)], 500);
    expect(out.map((o) => [o.id, o.x, o.y])).toEqual([
      ['p1', 0, 0],
      ['t1', 220, 0],
      ['t2', 0, 220], // 500 wide room: two per row
      ['x', 500, 500],
    ]);
    // Nothing overlaps any more.
    const keys = new Set(out.map((o) => `${o.x}:${o.y}`));
    expect(keys.size).toBe(out.length);
  });
});
