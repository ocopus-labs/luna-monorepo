import {
  currencyMinorExponent,
  fromCurrencyMinorUnits,
  toCurrencyMinorUnits,
} from './currency-minor-unit.util';

/** CH-2b: gateway smallest units follow the ISO 4217 exponent, not ×100. */
describe('currency minor units (CH-2b)', () => {
  it.each([
    ['INR', 2],
    ['USD', 2],
    ['EUR', 2],
    ['JPY', 0],
    ['KRW', 0],
    ['VND', 0],
    ['KWD', 3],
    ['BHD', 3],
    ['OMR', 3],
    ['CLF', 4],
  ])('%s has exponent %i', (currency, exponent) => {
    expect(currencyMinorExponent(currency)).toBe(exponent);
  });

  it('is case-insensitive; an unknown or missing code is 2 (the INR default)', () => {
    expect(currencyMinorExponent('jpy')).toBe(0);
    expect(currencyMinorExponent('XYZ')).toBe(2);
    expect(currencyMinorExponent(null)).toBe(2);
    expect(currencyMinorExponent(undefined)).toBe(2);
  });

  it('INR in paise, half-up, without float dust', () => {
    expect(toCurrencyMinorUnits(123.456, 'INR')).toBe(12346);
    // 1.005 * 100 is 100.49999… in floats; decimal gives 101.
    expect(toCurrencyMinorUnits(1.005, 'INR')).toBe(101);
    expect(toCurrencyMinorUnits(120.5, 'INR')).toBe(12050);
  });

  it('a zero-decimal currency is charged in whole units (was 100× too much)', () => {
    expect(toCurrencyMinorUnits(1200, 'JPY')).toBe(1200);
    expect(toCurrencyMinorUnits(1199.5, 'JPY')).toBe(1200);
  });

  it('a three-decimal currency is charged in fils (was 10× too little)', () => {
    expect(toCurrencyMinorUnits(3.25, 'KWD')).toBe(3250);
    expect(toCurrencyMinorUnits(0.1, 'BHD')).toBe(100);
  });

  it('a non-number is 0', () => {
    expect(toCurrencyMinorUnits(Number.NaN, 'INR')).toBe(0);
  });

  it('back to major units with the same exponent', () => {
    expect(fromCurrencyMinorUnits(12346, 'INR')).toBe(123.46);
    expect(fromCurrencyMinorUnits(1200, 'JPY')).toBe(1200);
    expect(fromCurrencyMinorUnits(3250, 'KWD')).toBe(3.25);
    expect(fromCurrencyMinorUnits(100, 'KWD')).toBe(0.1);
  });

  it('round-trips every exponent', () => {
    for (const [amount, currency] of [
      [450.75, 'INR'],
      [9800, 'JPY'],
      [12.345, 'KWD'],
    ] as const) {
      expect(
        fromCurrencyMinorUnits(
          toCurrencyMinorUnits(amount, currency),
          currency,
        ),
      ).toBe(amount);
    }
  });
});
