import { describe, expect, it } from 'vitest';
import {
  countEntryForWire,
  countEntryTotal,
  countKeys,
  draftFromLine,
  groupByCategory,
  inventoryKeys,
  missingReasons,
  reviewBuckets,
} from '../src/index';

const CASE = [{ name: 'Case', factorBase: '24.000000' }];

describe('count entry (inventory-brief §5.4)', () => {
  it('adds unit parts up in the base unit: 1 case + 22 pc = 46 pc', () => {
    expect(
      countEntryTotal(
        [
          { unit: 'Case', qty: '1' },
          { unit: 'piece', qty: '22' },
        ],
        'pc',
        CASE,
      ),
    ).toBe('46.000');
  });

  it('kg + g, exact to the gram', () => {
    expect(
      countEntryTotal(
        [
          { unit: 'kg', qty: '9.855' },
          { unit: 'g', qty: '45' },
        ],
        'g',
      ),
    ).toBe('9900.000');
  });

  it('null while a part is not a number or the unit is foreign; all empty = not counted', () => {
    expect(countEntryTotal([{ unit: 'kg', qty: 'abc' }], 'g')).toBeNull();
    expect(countEntryTotal([{ unit: 'ml', qty: '2' }], 'g')).toBeNull();
    expect(countEntryTotal([{ unit: 'kg', qty: '' }], 'g')).toBeNull();
    expect(countEntryTotal([{ unit: 'kg', qty: '0' }], 'g')).toBe('0.000');
  });

  it('drops empty parts on the wire; [] clears the line', () => {
    expect(
      countEntryForWire([
        { unit: 'Case', qty: '2' },
        { unit: 'piece', qty: '' },
      ]),
    ).toEqual([{ unit: 'Case', qty: 2 }]);
    expect(countEntryForWire([{ unit: 'kg', qty: ' ' }])).toEqual([]);
  });

  it('a counted line restores its entry; a new one starts empty in its count units', () => {
    expect(draftFromLine({ countedEntry: [{ unit: 'kg', qty: '3.4' }] }, ['kg'])).toEqual([
      { unit: 'kg', qty: '3.4' },
    ]);
    expect(draftFromLine({ countedEntry: null }, ['Case', 'piece'])).toEqual([
      { unit: 'Case', qty: '' },
      { unit: 'piece', qty: '' },
    ]);
  });
});

describe('review', () => {
  const lines = [
    { inventoryItemId: 'a', category: 'dairy', countedBase: '10', withinTolerance: true },
    { inventoryItemId: 'b', category: 'dairy', countedBase: '5', withinTolerance: false },
    { inventoryItemId: 'c', category: 'meat', countedBase: null, withinTolerance: null },
  ];

  it('buckets lines: outside, within, uncounted (never zero)', () => {
    const b = reviewBuckets(lines);
    expect(b.outside.map((l) => l.inventoryItemId)).toEqual(['b']);
    expect(b.within.map((l) => l.inventoryItemId)).toEqual(['a']);
    expect(b.uncounted.map((l) => l.inventoryItemId)).toEqual(['c']);
  });

  it('groups by category in order', () => {
    expect(groupByCategory(lines).map((g) => [g.category, g.lines.length])).toEqual([
      ['dairy', 2],
      ['meat', 1],
    ]);
  });

  it('an outside line needs a reason, and `other` a note', () => {
    const outside = [{ inventoryItemId: 'b' }, { inventoryItemId: 'd' }];
    expect(missingReasons(outside, {})).toEqual(['b', 'd']);
    expect(
      missingReasons(outside, {
        b: { reasonCode: 'spillage' },
        d: { reasonCode: 'other', note: ' ' },
      }),
    ).toEqual(['d']);
  });
});

describe('keys', () => {
  it('count, variance and wastage keys live under the inventory prefix', () => {
    const prefix = inventoryKeys.all('b1');
    for (const k of [
      countKeys.list('b1', {}),
      countKeys.detail('b1', 'c1'),
      countKeys.variance('b1', {}),
      countKeys.wastage('b1', {}),
    ]) {
      expect(k.slice(0, prefix.length)).toEqual([...prefix]);
    }
  });
});
