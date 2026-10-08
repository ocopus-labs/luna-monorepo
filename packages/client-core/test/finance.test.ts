import { describe, expect, it } from 'vitest';
import {
  classifyPeriod,
  formatMoney,
  isValidPeriod,
  paymentsExportPath,
  periodFromParams,
  periodLabel,
  presetPeriod,
  signedMoney,
  stepPeriod,
} from '../src';

const TODAY = '2026-10-08'; // a Thursday

describe('finance periods (D14)', () => {
  it('resolves calendar presets: weeks from Monday, months from the 1st', () => {
    expect(presetPeriod('today', TODAY)).toMatchObject({ from: TODAY, to: TODAY });
    expect(presetPeriod('yesterday', TODAY)).toMatchObject({
      from: '2026-10-07',
      to: '2026-10-07',
    });
    expect(presetPeriod('this_week', TODAY)).toMatchObject({ from: '2026-10-05', to: TODAY });
    expect(presetPeriod('this_month', TODAY)).toMatchObject({ from: '2026-10-01', to: TODAY });
    expect(presetPeriod('last_month', TODAY)).toMatchObject({
      from: '2026-09-01',
      to: '2026-09-30',
    });
  });

  it('reads a URL range back as its preset, and rejects bad ranges', () => {
    const p = periodFromParams(new URLSearchParams('from=2026-10-05&to=2026-10-08'), TODAY);
    expect(p.preset).toBe('this_week');
    expect(periodFromParams(new URLSearchParams('from=2026-10-09&to=2026-10-09'), TODAY).from).toBe(
      TODAY,
    );
    expect(isValidPeriod('2026-10-05', '2026-10-04', TODAY)).toBe(false);
    expect(isValidPeriod('2025-01-01', '2026-01-02', '2026-06-01')).toBe(false);
    expect(isValidPeriod('2026-02-30', '2026-03-01', TODAY)).toBe(false);
    expect(classifyPeriod('2026-10-02', '2026-10-04', TODAY)).toBe('custom');
  });

  it('steps keep their shape and never pass today', () => {
    expect(stepPeriod(presetPeriod('today', TODAY), -1, TODAY)).toMatchObject({
      from: '2026-10-07',
      preset: 'yesterday',
    });
    expect(stepPeriod(presetPeriod('today', TODAY), 1, TODAY)).toBeNull();
    expect(stepPeriod(presetPeriod('this_month', TODAY), -1, TODAY)).toMatchObject({
      from: '2026-09-01',
      to: '2026-09-30',
      preset: 'last_month',
    });
    expect(stepPeriod(presetPeriod('this_week', TODAY), -1, TODAY)).toMatchObject({
      from: '2026-09-28',
      to: '2026-10-04',
    });
    // Stepping forward into the current month clips at today.
    expect(stepPeriod(presetPeriod('last_month', TODAY), 1, TODAY)).toMatchObject({
      from: '2026-10-01',
      to: TODAY,
      preset: 'this_month',
    });
  });

  it('says the period in words', () => {
    expect(periodLabel({ from: TODAY, to: TODAY }, TODAY)).toBe('Today, 8 Oct');
    expect(periodLabel({ from: '2026-10-07', to: '2026-10-07' }, TODAY)).toBe('Yesterday, 7 Oct');
    expect(periodLabel({ from: '2026-10-03', to: '2026-10-03' }, TODAY)).toBe('Sat, 3 Oct');
    expect(periodLabel({ from: '2026-09-01', to: '2026-09-30' }, TODAY)).toBe('September 2026');
    expect(periodLabel({ from: '2026-10-01', to: TODAY }, TODAY)).toBe('This month, October 2026');
    expect(periodLabel({ from: '2026-10-05', to: TODAY }, TODAY)).toBe('This week, 5 – 8 Oct');
    expect(periodLabel({ from: '2026-09-28', to: '2026-10-02' }, TODAY)).toBe('28 Sept – 2 Oct');
  });
});

describe('money (FIN-FR-59)', () => {
  it('formats in the business currency with Intl, no USD fallback', () => {
    expect(formatMoney(1234567, 'INR')).toBe('₹12,34,567.00');
    expect(formatMoney(1500, 'JPY')).toBe('JP¥1,500');
    expect(formatMoney(12.5, 'EUR')).toBe('€12.50');
    expect(formatMoney(12.5, 'GBP')).toBe('£12.50');
  });

  it('uses a true minus and an explicit plus', () => {
    expect(signedMoney(-30, 'INR')).toBe('−₹30.00');
    expect(signedMoney(6420, 'INR', 'always')).toBe('+₹6,420.00');
    expect(signedMoney(0, 'INR', 'always')).toBe('₹0.00');
  });
});

it('builds the payments export path with the range and filters', () => {
  expect(paymentsExportPath('b 1', { from: '2026-10-01', to: '2026-10-08', method: 'upi' })).toBe(
    '/api/v1/business/b%201/payments/export?from=2026-10-01&to=2026-10-08&method=upi',
  );
});
