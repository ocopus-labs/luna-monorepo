import { describe, expect, it } from 'vitest';
import {
  ageingBuckets,
  daysAgo,
  phoneText,
  statementMonths,
  toBillSegments,
} from './purchasing-figures';

describe('purchasing figures (UI-4c)', () => {
  it('daysAgo counts whole business days, never below zero', () => {
    expect(daysAgo('2026-10-29', '2026-09-20')).toBe(39);
    expect(daysAgo('2026-10-29', '2026-10-29')).toBe(0);
    expect(daysAgo('2026-10-29', '2026-11-02')).toBe(0);
    expect(daysAgo(null, '2026-10-01')).toBe(0);
    expect(daysAgo('2026-10-29', 'not a date')).toBe(0);
  });

  it('phoneText spaces an Indian mobile, leaves anything else alone', () => {
    expect(phoneText('+919000030001')).toBe('+91 90000 30001');
    expect(phoneText('9000030001')).toBe('+91 90000 30001');
    expect(phoneText('022 2345 6789')).toBe('022 2345 6789');
  });

  it('statementMonths adds bills (credit) and payments or notes (debit) per month, in order', () => {
    expect(
      statementMonths([
        { date: '2026-09-20', debit: '0.00', credit: '1000.50' },
        { date: '2026-08-15', debit: '0.00', credit: '200.00' },
        { date: '2026-09-29', debit: '300.25', credit: '0.00' },
      ]),
    ).toEqual([
      { month: '2026-08', billed: 200, settled: 0 },
      { month: '2026-09', billed: 1000.5, settled: 300.25 },
    ]);
  });

  it('toBillSegments: this week hatched (still fresh), older in warning, in the given currency', () => {
    const s = toBillSegments({
      currency: 'AED',
      receipts: 3,
      suppliers: 1,
      value: '150000.00',
      oldest: '2026-09-01',
      thisWeek: { receipts: 1, value: '1000.00' },
      thisMonth: { receipts: 1, value: '0.00' },
      older: { receipts: 1, value: '149000.00' },
    });
    expect(s.map((x) => [x.id, x.value, x.hatched ?? false, x.tone])).toEqual([
      ['week', 1000, true, 1],
      ['weeks', 0, false, 1],
      ['older', 149000, false, 'warning'],
    ]);
    expect(s[2]!.display).toContain('AED');
  });

  it('ageingBuckets keeps the order, hatches not-yet-due and carries compact amounts', () => {
    const b = ageingBuckets({
      currency: 'INR',
      ageing: {
        not_due: '856623.60',
        d0_30: '0.00',
        d31_60: '953582.20',
        d61_90: '0',
        d90_plus: '0',
      },
    });
    expect(b.map((x) => x.id)).toEqual(['not_due', 'd0_30', 'd31_60', 'd61_90', 'd90_plus']);
    expect(b[0]).toMatchObject({ hatched: true, value: 856623.6, display: '₹8.6L' });
    expect(b[2]).toMatchObject({ hatched: false, tone: 6 });
  });
});
