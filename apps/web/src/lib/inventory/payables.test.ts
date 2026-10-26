import { describe, expect, it } from 'vitest';
import { absMoney, isNegative, isZero, moneyGt, negateMoney, sumPaise } from './payables';

describe('payables money helpers (display only)', () => {
  it('sums money strings in paise, signed, without floats', () => {
    expect(sumPaise(['0.10', '0.20'])).toBe('0.30');
    expect(sumPaise(['16512.50', '-16512.50'])).toBe('0.00');
    expect(sumPaise(['100', '-100.01'])).toBe('-0.01');
    expect(sumPaise(['', null, undefined, '5.5'])).toBe('5.50');
    // Anything not a plain decimal is skipped, never a crash.
    expect(sumPaise(['1,000.00', '2'])).toBe('2.00');
  });

  it('compares and signs', () => {
    expect(moneyGt('300.01', '300.00')).toBe(true);
    expect(moneyGt('300.00', '300.00')).toBe(false);
    expect(moneyGt('-1', '0')).toBe(false);
    expect(negateMoney('12.50')).toBe('-12.50');
    expect(negateMoney('-12.50')).toBe('12.50');
    expect(isNegative('-0.00')).toBe(false);
    expect(isNegative('-3547.50')).toBe(true);
    expect(isZero('0.00')).toBe(true);
    expect(isZero(null)).toBe(true);
    expect(absMoney('-3547.50')).toBe('3547.50');
  });
});
