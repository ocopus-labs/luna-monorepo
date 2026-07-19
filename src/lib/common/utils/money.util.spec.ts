import {
  isMoneyEmpty,
  mergeMoney,
  moneyByCurrency,
  soleCurrency,
} from './money.util';

describe('money.util', () => {
  describe('moneyByCurrency', () => {
    it('keeps currencies apart instead of summing them', () => {
      // The platform dashboard used to return 421830 here and label it USD.
      expect(
        moneyByCurrency([
          { currency: 'INR', amount: 420000 },
          { currency: 'USD', amount: 1830 },
        ]),
      ).toEqual({ INR: 420000, USD: 1830 });
    });

    it('folds repeated codes together', () => {
      expect(
        moneyByCurrency([
          { currency: 'INR', amount: 100 },
          { currency: 'INR', amount: 50 },
        ]),
      ).toEqual({ INR: 150 });
    });

    it('treats a null _sum as zero', () => {
      expect(moneyByCurrency([{ currency: 'INR', amount: null }])).toEqual({
        INR: 0,
      });
    });

    it('accepts Decimal-like values via their string form', () => {
      // Prisma returns Decimal objects, not numbers.
      const decimalish = { toString: () => '1234.56' };
      expect(
        moneyByCurrency([{ currency: 'USD', amount: decimalish }]),
      ).toEqual({ USD: 1234.56 });
    });

    it('drops non-numeric values rather than producing NaN', () => {
      const result = moneyByCurrency([
        { currency: 'INR', amount: 'not-a-number' },
        { currency: 'INR', amount: 10 },
      ]);
      expect(result).toEqual({ INR: 10 });
      expect(Number.isNaN(result.INR)).toBe(false);
    });

    it('returns an empty map for no rows', () => {
      expect(moneyByCurrency([])).toEqual({});
    });
  });

  describe('mergeMoney', () => {
    it('sums matching codes and preserves the rest', () => {
      expect(mergeMoney({ INR: 100, USD: 5 }, { INR: 50, AED: 7 })).toEqual({
        INR: 150,
        USD: 5,
        AED: 7,
      });
    });

    it('is identity over no parts', () => {
      expect(mergeMoney()).toEqual({});
    });
  });

  describe('isMoneyEmpty', () => {
    it.each([
      [{}, true],
      [{ INR: 0 }, true],
      [{ INR: 0, USD: 0 }, true],
      [{ INR: 1 }, false],
      [{ INR: 0, USD: 1 }, false],
    ])('%p -> %p', (totals, expected) => {
      expect(isMoneyEmpty(totals)).toBe(expected);
    });
  });

  describe('soleCurrency', () => {
    it('names the currency when there is exactly one non-zero', () => {
      expect(soleCurrency({ INR: 420000 })).toBe('INR');
      expect(soleCurrency({ INR: 420000, USD: 0 })).toBe('INR');
    });

    it('returns null when totals genuinely span currencies', () => {
      expect(soleCurrency({ INR: 420000, USD: 1830 })).toBeNull();
    });

    it('returns null when there is nothing at all', () => {
      expect(soleCurrency({})).toBeNull();
      expect(soleCurrency({ INR: 0 })).toBeNull();
    });
  });
});
