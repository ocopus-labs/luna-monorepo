import { describe, expect, it } from 'vitest';
import { sizesMissingBase } from '@ocopus/domain';
import { absoluteFromSizes, sizesFromAbsolute } from '../src';

describe('sizesFromAbsolute (CQ-1)', () => {
  it('makes the cheapest size the base and the rest extras', () => {
    expect(sizesFromAbsolute(['230', '380'], 'INR')).toEqual({
      base: '230.00',
      extras: ['0.00', '150.00'],
    });
    // Order is kept: the cheaper size need not come first.
    expect(sizesFromAbsolute(['380', '230'], 'INR')).toEqual({
      base: '230.00',
      extras: ['150.00', '0.00'],
    });
  });

  it('is exact to the paise', () => {
    expect(sizesFromAbsolute(['229.50', '380', '99.99'], 'INR')).toEqual({
      base: '99.99',
      extras: ['129.51', '280.01', '0.00'],
    });
  });

  it('keeps ties at the base as several zero extras', () => {
    expect(sizesFromAbsolute(['150', '150', '200'], 'INR')).toEqual({
      base: '150.00',
      extras: ['0.00', '0.00', '50.00'],
    });
    expect(sizesFromAbsolute(['99', '99'], 'INR')?.extras).toEqual(['0.00', '0.00']);
  });

  it('always leaves a size at the base, so the API accepts it', () => {
    for (const prices of [['230', '380'], ['10.10', '10.01'], ['0', '5'], ['7']]) {
      const split = sizesFromAbsolute(prices, 'INR')!;
      expect(sizesMissingBase(split.extras.map((price) => ({ price })))).toBe(false);
    }
  });

  it('follows the currency digits', () => {
    expect(sizesFromAbsolute(['1500', '1200'], 'JPY')).toEqual({
      base: '1200',
      extras: ['300', '0'],
    });
    expect(sizesFromAbsolute(['1.250', '1.5'], 'KWD')).toEqual({
      base: '1.250',
      extras: ['0.000', '0.250'],
    });
  });

  it('waits for valid prices: nothing, blank, negative or too precise', () => {
    expect(sizesFromAbsolute([], 'INR')).toBeNull();
    expect(sizesFromAbsolute(['230', ''], 'INR')).toBeNull();
    expect(sizesFromAbsolute(['-150', '380'], 'INR')).toBeNull();
    expect(sizesFromAbsolute(['12.345'], 'INR')).toBeNull();
    expect(sizesFromAbsolute(['12.'], 'INR')).toBeNull();
  });
});

describe('absoluteFromSizes (CQ-1)', () => {
  it('adds each extra to the base', () => {
    expect(absoluteFromSizes('230', ['0', '150'], 'INR')).toEqual(['230.00', '380.00']);
    expect(absoluteFromSizes('99.99', ['0', '0.01'], 'INR')).toEqual(['99.99', '100.00']);
  });

  it('shows an item saved before CQ-1 (no size at the base) as it bills', () => {
    // The R-1 bug: Half typed as -150 was stored as +150 on a ₹380 base.
    expect(absoluteFromSizes('380', ['150', '0'], 'INR')).toEqual(['530.00', '380.00']);
    expect(absoluteFromSizes('100', ['20', '50'], 'INR')).toEqual(['120.00', '150.00']);
  });

  it('is null when a stored amount is not valid', () => {
    expect(absoluteFromSizes('', ['0'], 'INR')).toBeNull();
    expect(absoluteFromSizes('10', ['x'], 'INR')).toBeNull();
  });

  it('round-trips: open, save unchanged, open again shows the same prices', () => {
    const cases: [string, string[]][] = [
      ['230', ['0', '150']],
      ['99.99', ['0', '0.01', '0']],
      ['150', ['0', '0', '50']],
      ['100', ['20', '50']], // normalised once (base 120), then stable
    ];
    for (const [base, extras] of cases) {
      const shown = absoluteFromSizes(base, extras, 'INR')!;
      const saved = sizesFromAbsolute(shown, 'INR')!;
      const reopened = absoluteFromSizes(saved.base, saved.extras, 'INR');
      expect(reopened).toEqual(shown);
      expect(sizesFromAbsolute(reopened!, 'INR')).toEqual(saved);
    }
  });
});
