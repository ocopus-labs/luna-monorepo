import { describe, expect, it } from 'vitest';
import { partialVoidProblem, splitLineForVoid, withSplitLine } from '../src';

describe('CQ-8 splitLineForVoid', () => {
  const naan = {
    id: 'n',
    quantity: 4,
    totalPrice: 180,
    kotRound: 2,
    status: 'preparing',
  };

  it('keeps the id at the rest, the part on the new id, gross amounts add up to the paisa', () => {
    const { kept, part } = splitLineForVoid(naan, 1, 'p');
    expect(kept).toEqual({ ...naan, quantity: 3, totalPrice: 135 });
    expect(part).toEqual({
      ...naan,
      id: 'p',
      quantity: 1,
      totalPrice: 45,
      splitFrom: 'n',
    });
  });

  it('an amount that does not divide evenly: the part takes the remainder, nothing lost', () => {
    const { kept, part } = splitLineForVoid({ id: 'x', quantity: 3, totalPrice: 100 }, 1, 'p');
    expect(kept.totalPrice + part.totalPrice).toBeCloseTo(100, 10);
    expect(kept.totalPrice).toBe(66.66);
    expect(part.totalPrice).toBe(33.34);
  });

  it('a fixed line discount scales from its basis; a percentage stays a percentage', () => {
    const fixed = splitLineForVoid(
      {
        ...naan,
        lineDiscount: { type: 'fixed' as const, value: 40, amount: 40 },
      },
      1,
      'p',
    );
    expect(fixed.kept.lineDiscount).toMatchObject({
      value: 30,
      basis: { value: 40, quantity: 4 },
    });
    expect(fixed.part.lineDiscount).toMatchObject({
      value: 10,
      basis: { value: 40, quantity: 4 },
    });
    const pct = splitLineForVoid({ ...naan, lineDiscount: { type: 'percentage' as const, value: 10 } }, 2, 'p');
    expect(pct.kept.lineDiscount).toEqual({ type: 'percentage', value: 10 });
    expect(pct.part.lineDiscount).toEqual({ type: 'percentage', value: 10 });
  });

  it('refuses 0, a fraction, or the whole line', () => {
    expect(partialVoidProblem(4, 1)).toBeNull();
    for (const q of [0, 1.5, 4, 5]) {
      expect(partialVoidProblem(4, q)).not.toBeNull();
      expect(() => splitLineForVoid(naan, q, 'p')).toThrow(RangeError);
    }
  });

  it('places the part right after the kept line', () => {
    const { kept, part } = splitLineForVoid(naan, 1, 'p');
    expect(withSplitLine([{ ...naan, id: 'a' }, naan, { ...naan, id: 'z' }], kept, part).map((l) => l.id)).toEqual([
      'a',
      'n',
      'p',
      'z',
    ]);
  });
});
