import {
  backfillAreaName,
  planFloorAreaBackfill,
  positionWithoutFloor,
} from './floor-area-backfill';

const t = (id: string, position: unknown, dimensions: unknown = null) => ({
  id,
  position,
  dimensions,
});

describe('planFloorAreaBackfill (migration 20261007140000)', () => {
  it('makes one area per distinct floor, plus Main floor for the rest', () => {
    const areas = planFloorAreaBackfill([
      t('a', { x: 0, y: 0, floor: 'Terrace' }),
      t('b', { x: 0, y: 0 }),
      t('c', { x: 0, y: 0, floor: '  Terrace ' }),
      t('d', { x: 0, y: 0, floor: 'Ground' }),
      t('e', { x: 0, y: 0, floor: '' }),
    ]);
    expect(areas.map((a) => [a.name, a.sortOrder, a.tableIds])).toEqual([
      ['Main floor', 0, ['b', 'e']],
      ['Ground', 1, ['d']],
      ['Terrace', 2, ['a', 'c']],
    ]);
  });

  it('creates no Main floor when every table has a floor', () => {
    const areas = planFloorAreaBackfill([
      t('a', { x: 0, y: 0, floor: 'Roof' }),
    ]);
    expect(areas.map((a) => a.name)).toEqual(['Roof']);
  });

  it('creates nothing for a business with no tables', () => {
    expect(planFloorAreaBackfill([])).toEqual([]);
  });

  it('grows the canvas to hold the furthest table plus a margin', () => {
    const [area] = planFloorAreaBackfill([
      t('a', { x: 1500, y: 100 }, { width: 100, height: 100 }),
      t('b', { x: 10, y: 900 }), // no dimensions: 140
    ]);
    expect(area).toMatchObject({ width: 1640, height: 1080 });
  });

  it('keeps the 1200 x 800 minimum and the 10000 cap', () => {
    const [small] = planFloorAreaBackfill([t('a', { x: 10, y: 10 })]);
    expect(small).toMatchObject({ width: 1200, height: 800 });
    const [huge] = planFloorAreaBackfill([t('a', { x: 50000, y: 50000 })]);
    expect(huge).toMatchObject({ width: 10000, height: 10000 });
  });

  it('ignores junk coordinates the way the SQL does', () => {
    const [area] = planFloorAreaBackfill([
      t('a', { x: 'abc', y: -50 }, { width: 'wide' }),
      t('b', 'not-an-object'),
    ]);
    expect(area).toMatchObject({
      name: 'Main floor',
      width: 1200,
      height: 800,
    });
    expect(area.tableIds).toEqual(['a', 'b']);
  });

  it('cuts floor names to 60 characters', () => {
    expect(backfillAreaName({ floor: 'x'.repeat(80) })).toHaveLength(60);
    expect(backfillAreaName({ floor: 42 })).toBe('Main floor');
  });

  it('drops floor and keeps section in the stored position', () => {
    expect(
      positionWithoutFloor({ x: 1, y: 2, floor: 'Roof', section: 'Bar' }),
    ).toEqual({ x: 1, y: 2, section: 'Bar' });
  });
});
