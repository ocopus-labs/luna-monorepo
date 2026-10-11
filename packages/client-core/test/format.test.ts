import { describe, expect, it, vi } from 'vitest';
import {
  currencyMinorDigits,
  dateKey,
  formatDate,
  formatDateKey,
  formatDateTime,
  formatMoney,
  fromMinorUnits,
  toMinorUnits,
} from '../src';

describe('formatMoney (FND-FR-81)', () => {
  it('drops a zero fraction only when asked (list prices)', () => {
    expect(formatMoney('299.00', 'INR', { trimZeroFraction: true })).toBe('₹299');
    expect(formatMoney('2990.00', 'INR', { trimZeroFraction: true })).toBe('₹2,990');
    expect(formatMoney('249.50', 'INR', { trimZeroFraction: true })).toBe('₹249.50');
    expect(formatMoney('299.00', 'INR')).toBe('₹299.00');
  });

  it('uses lakh grouping for INR under en-IN', () => {
    expect(formatMoney(100000, 'INR')).toBe('₹1,00,000.00');
    expect(formatMoney('124500', 'INR')).toBe('₹1,24,500.00');
  });

  it('formats decimal strings exactly (no float rounding)', () => {
    expect(formatMoney('0.30', 'INR')).toBe('₹0.30');
    expect(formatMoney('12345678901234567.89', 'INR')).toBe('₹12,34,56,78,90,12,34,567.89');
  });

  it('uses the currency’s own minor digits', () => {
    expect(formatMoney('1500', 'JPY', { locale: 'en' })).toBe('¥1,500');
    expect(formatMoney('10.5', 'EUR', { locale: 'en' })).toBe('€10.50');
  });

  it('never substitutes USD for an invalid code', () => {
    const onError = vi.fn();
    expect(formatMoney('10', 'XX1', { onError })).toBe('10 XX1');
    expect(onError).toHaveBeenCalledOnce();
  });

  it('rejects NaN and junk amounts', () => {
    const onError = vi.fn();
    expect(formatMoney(Number.NaN, 'INR', { onError })).toBe('—');
    expect(formatMoney('1e3', 'INR', { onError })).toBe('—');
    expect(onError).toHaveBeenCalledTimes(2);
  });
});

describe('minor units (FND-FR-56)', () => {
  it('scales by the currency’s minor digits with bigint', () => {
    expect(currencyMinorDigits('INR')).toBe(2);
    expect(currencyMinorDigits('JPY')).toBe(0);
    expect(currencyMinorDigits('KWD')).toBe(3);
    expect(toMinorUnits('0.1', 'INR') + toMinorUnits('0.2', 'INR')).toBe(30n);
    expect(fromMinorUnits(30n, 'INR')).toBe('0.30');
    expect(toMinorUnits('-12.5', 'INR')).toBe(-1250n);
    expect(fromMinorUnits(-1250n, 'INR')).toBe('-12.50');
    expect(toMinorUnits('1500', 'JPY')).toBe(1500n);
    expect(fromMinorUnits(1500n, 'JPY')).toBe('1500');
  });

  it('refuses more precision than the currency has', () => {
    expect(() => toMinorUnits('1.234', 'INR')).toThrow(RangeError);
    expect(toMinorUnits('1.230', 'INR')).toBe(123n);
    expect(() => toMinorUnits('abc', 'INR')).toThrow(TypeError);
  });
});

describe('dates in the business zone (FND-FR-83)', () => {
  const instant = '2026-10-06T20:00:00Z'; // 01:30 on 7 Oct in Kolkata

  it('defaults to Asia/Kolkata, not the runtime zone', () => {
    expect(dateKey(instant)).toBe('2026-10-07');
    expect(formatDateTime(instant)).toBe('7 Oct 2026, 01:30');
    expect(formatDate(instant)).toBe('7 Oct 2026');
  });

  it('formats in another zone, including DST', () => {
    expect(dateKey(instant, { timeZone: 'America/Los_Angeles' })).toBe('2026-10-06');
    expect(formatDateTime('2026-03-29T01:30:00Z', { timeZone: 'Europe/London' })).toBe(
      '29 Mar 2026, 02:30',
    );
  });

  it('formats a date key without shifting the day', () => {
    expect(formatDateKey('2026-11-01')).toBe('1 Nov 2026');
    expect(() => formatDateKey('2026-11-1')).toThrow(RangeError);
  });
});

describe('user display preferences (BE-36)', () => {
  const at = '2026-10-06T09:05:00.000Z';
  it('formats the date in each allowed pattern and zone', async () => {
    const { formatUserDate, formatUserDateTime } = await import('../src');
    const ist = { timeZone: 'Asia/Kolkata', dateFormat: 'DD/MM/YYYY', timeFormat: '12h' };
    expect(formatUserDate(at, ist)).toBe('06/10/2026');
    expect(formatUserDate(at, { ...ist, dateFormat: 'MM/DD/YYYY' })).toBe('10/06/2026');
    expect(formatUserDate(at, { ...ist, dateFormat: 'YYYY-MM-DD' })).toBe('2026-10-06');
    expect(formatUserDateTime(at, ist)).toBe('06/10/2026, 2:35 pm');
    expect(formatUserDateTime(at, { ...ist, timeFormat: '24h' })).toBe('06/10/2026, 14:35');
  });
});
