import { describe, expect, it } from 'vitest';
import {
  DEFAULT_FIXTURE_SIZES,
  FLOOR_FIXTURE_KINDS,
  FLOOR_LIMITS,
  TABLE_SHAPES,
  boxOutsideCanvas,
  defaultSeatLayout,
  defaultTableSize,
  normalizeRotation,
  seatLayoutError,
  seatLayoutTotal,
  seatsAround,
} from '../src';

describe('defaultTableSize', () => {
  it('follows the design brief bands', () => {
    expect(defaultTableSize('square', 2)).toEqual({ width: 80, height: 80 });
    expect(defaultTableSize('square', 4)).toEqual({ width: 100, height: 100 });
    expect(defaultTableSize('square', 6)).toEqual({ width: 120, height: 120 });
    expect(defaultTableSize('rectangle', 4)).toEqual({ width: 140, height: 90 });
    expect(defaultTableSize('rectangle', 6)).toEqual({ width: 180, height: 90 });
    expect(defaultTableSize('rectangle', 8)).toEqual({ width: 220, height: 100 });
    expect(defaultTableSize('round', 2)).toEqual({ width: 80, height: 80 });
    expect(defaultTableSize('round', 6)).toEqual({ width: 120, height: 120 });
    expect(defaultTableSize('oval', 6)).toEqual(defaultTableSize('rectangle', 6));
  });

  it('grows with capacity, so a 12-seat table is not a 4-seat one', () => {
    for (const shape of TABLE_SHAPES) {
      const small = defaultTableSize(shape, 2);
      const big = defaultTableSize(shape, 12);
      expect(big.width * big.height).toBeGreaterThan(small.width * small.height);
    }
    expect(defaultTableSize('rectangle', 12)).toEqual({ width: 300, height: 110 });
  });

  it('keeps every size within bounds, for any input', () => {
    for (const shape of [...TABLE_SHAPES, 'unknown']) {
      for (const seats of [-3, 0, 1, 7, 50, 999, Number.NaN]) {
        const { width, height } = defaultTableSize(shape, seats);
        for (const n of [width, height]) {
          expect(n).toBeGreaterThanOrEqual(FLOOR_LIMITS.tableSizeMin);
          expect(n).toBeLessThanOrEqual(FLOOR_LIMITS.tableSizeMax);
          expect(Number.isInteger(n)).toBe(true);
        }
      }
    }
  });

  it('makes booths and high-tops their own size', () => {
    expect(defaultTableSize('booth', 4)).toEqual({ width: 120, height: 80 });
    expect(defaultTableSize('high_top', 2)).toEqual({ width: 60, height: 60 });
  });
});

describe('defaultSeatLayout', () => {
  it('returns null for shapes that seat round the edge', () => {
    expect(defaultSeatLayout('round', 6)).toBeNull();
    expect(defaultSeatLayout('oval', 6)).toBeNull();
    expect(defaultSeatLayout('high_top', 4)).toBeNull();
    expect(seatsAround('round')).toBe(true);
    expect(seatsAround('square')).toBe(false);
  });

  it('distributes square seats round-robin', () => {
    expect(defaultSeatLayout('square', 4)).toEqual({ top: 1, right: 1, bottom: 1, left: 1 });
    expect(defaultSeatLayout('square', 2)).toEqual({ top: 1, right: 0, bottom: 1, left: 0 });
    expect(defaultSeatLayout('square', 6)).toEqual({ top: 2, right: 1, bottom: 2, left: 1 });
  });

  it('puts rectangle seats on the long sides, with head seats from 5', () => {
    expect(defaultSeatLayout('rectangle', 4)).toEqual({ top: 2, right: 0, bottom: 2, left: 0 });
    expect(defaultSeatLayout('rectangle', 5)).toEqual({ top: 2, right: 0, bottom: 2, left: 1 });
    expect(defaultSeatLayout('rectangle', 8)).toEqual({ top: 3, right: 1, bottom: 3, left: 1 });
  });

  it('gives booths two facing benches', () => {
    expect(defaultSeatLayout('booth', 5)).toEqual({
      top: 3,
      right: 0,
      bottom: 2,
      left: 0,
      benchSides: ['top', 'bottom'],
    });
    expect(defaultSeatLayout('booth', 1)?.benchSides).toEqual(['top']);
  });

  it('always adds up to the capacity and passes its own validation', () => {
    for (const shape of TABLE_SHAPES) {
      for (let seats = 1; seats <= 50; seats++) {
        const layout = defaultSeatLayout(shape, seats);
        if (layout) expect(seatLayoutTotal(layout)).toBe(seats);
        expect(seatLayoutError(shape, seats, layout)).toBeNull();
      }
    }
  });
});

describe('seatLayoutError', () => {
  it('accepts null for any shape', () => {
    for (const shape of TABLE_SHAPES) expect(seatLayoutError(shape, 4, null)).toBeNull();
  });

  it('rejects a layout that does not match the capacity', () => {
    expect(seatLayoutError('square', 4, { top: 1, right: 1, bottom: 1, left: 0 })).toMatch(
      /add up/,
    );
  });

  it('rejects a per-side layout on a round table', () => {
    expect(seatLayoutError('round', 4, { top: 1, right: 1, bottom: 1, left: 1 })).toMatch(/null/);
  });

  it('rejects negative, fractional and oversized sides', () => {
    expect(seatLayoutError('square', 4, { top: -1, right: 3, bottom: 1, left: 1 })).toMatch(/top/);
    expect(seatLayoutError('square', 4, { top: 1.5, right: 1.5, bottom: 1, left: 0 })).toMatch(
      /top/,
    );
    expect(seatLayoutError('rectangle', 50, { top: 26, right: 0, bottom: 24, left: 0 })).toMatch(
      /top/,
    );
  });

  it('allows benches only on booths, on one side or two opposite sides', () => {
    const base = { top: 2, right: 0, bottom: 2, left: 0 };
    expect(seatLayoutError('rectangle', 4, { ...base, benchSides: ['top'] })).toMatch(/booth/);
    expect(seatLayoutError('booth', 4, base)).toMatch(/one or two/);
    expect(seatLayoutError('booth', 4, { ...base, benchSides: ['top'] })).toBeNull();
    expect(seatLayoutError('booth', 4, { ...base, benchSides: ['top', 'bottom'] })).toBeNull();
    expect(seatLayoutError('booth', 4, { ...base, benchSides: ['top', 'left'] })).toMatch(
      /opposite/,
    );
    expect(seatLayoutError('booth', 4, { ...base, benchSides: ['top', 'top'] })).toMatch(/twice/);
  });
});

describe('placement helpers', () => {
  const canvas = { width: 1200, height: 800 };
  it('accepts a box inside the canvas, edges included', () => {
    expect(boxOutsideCanvas({ x: 0, y: 0, width: 1200, height: 800 }, canvas)).toBeNull();
  });
  it('rejects a box past an edge or at a negative origin', () => {
    expect(boxOutsideCanvas({ x: 1150, y: 0, width: 100, height: 100 }, canvas)).toMatch(/width/);
    expect(boxOutsideCanvas({ x: 0, y: 750, width: 100, height: 100 }, canvas)).toMatch(/height/);
    expect(boxOutsideCanvas({ x: -1, y: 0, width: 10, height: 10 }, canvas)).toMatch(/0 or more/);
  });
  it('wraps rotation into 0–359', () => {
    expect(normalizeRotation(360)).toBe(0);
    expect(normalizeRotation(-90)).toBe(270);
    expect(normalizeRotation(45.4)).toBe(45);
    expect(normalizeRotation(Number.NaN)).toBe(0);
  });
  it('has a default size for every fixture kind', () => {
    expect(Object.keys(DEFAULT_FIXTURE_SIZES).sort()).toEqual([...FLOOR_FIXTURE_KINDS].sort());
  });
});
