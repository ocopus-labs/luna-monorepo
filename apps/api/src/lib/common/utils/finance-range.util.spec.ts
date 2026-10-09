import { BadRequestException } from '@nestjs/common';
import {
  businessFinanceContext,
  financeDayRange,
  parseFinanceRange,
  parseOptionalFinanceRange,
} from './finance-range.util';

const IST = 'Asia/Kolkata';
const NY = 'America/New_York';

const inRange = (instant: string, r: { start: Date; end: Date }) => {
  const t = new Date(instant).getTime();
  return t >= r.start.getTime() && t < r.end.getTime();
};

const codeOf = (fn: () => unknown): string | undefined => {
  try {
    fn();
  } catch (e) {
    expect(e).toBeInstanceOf(BadRequestException);
    return ((e as BadRequestException).getResponse() as { code?: string }).code;
  }
  return undefined;
};

describe('parseFinanceRange (BE-FIN-05)', () => {
  it('covers the whole end day in the business zone (Asia/Kolkata)', () => {
    const r = parseFinanceRange('2026-10-05', '2026-10-05', IST);
    // 23:30 IST on 5 Oct is in; 00:15 IST on 6 Oct is not.
    expect(inRange('2026-10-05T23:30:00+05:30', r)).toBe(true);
    expect(inRange('2026-10-06T00:15:00+05:30', r)).toBe(false);
    // 00:00 IST on 5 Oct is the first instant (18:30 UTC on 4 Oct).
    expect(r.start.toISOString()).toBe('2026-10-04T18:30:00.000Z');
    expect(r.end.toISOString()).toBe('2026-10-05T18:30:00.000Z');
  });

  it('uses the zone, not UTC, for America/New_York', () => {
    const r = parseFinanceRange('2026-10-05', '2026-10-05', NY);
    expect(inRange('2026-10-05T23:30:00-04:00', r)).toBe(true);
    expect(inRange('2026-10-06T00:15:00-04:00', r)).toBe(false);
    expect(inRange('2026-10-05T00:15:00-04:00', r)).toBe(true);
  });

  it('includes 31 Oct 23:59 IST in October', () => {
    const r = parseFinanceRange('2026-10-01', '2026-10-31', IST);
    expect(inRange('2026-10-31T23:59:00+05:30', r)).toBe(true);
    expect(inRange('2026-11-01T00:00:00+05:30', r)).toBe(false);
    expect(inRange('2026-10-01T00:00:00+05:30', r)).toBe(true);
  });

  it('echoes the parsed keys and zone', () => {
    const r = parseFinanceRange(' 2026-10-01', '2026-10-02 ', IST);
    expect(r).toMatchObject({
      from: '2026-10-01',
      to: '2026-10-02',
      timeZone: IST,
    });
  });

  it.each([
    ['missing to', '2026-10-01', undefined],
    ['timestamp', '2026-10-01T00:00:00Z', '2026-10-02'],
    ['not a date', 'yesterday', '2026-10-02'],
    ['impossible date', '2026-02-30', '2026-03-01'],
    ['from after to', '2026-10-05', '2026-10-04'],
    ['367 days', '2025-01-01', '2026-01-02'],
  ])('rejects %s with FINANCE_RANGE_INVALID', (_label, from, to) => {
    expect(codeOf(() => parseFinanceRange(from, to, IST))).toBe(
      'FINANCE_RANGE_INVALID',
    );
  });

  it('accepts exactly 366 days', () => {
    expect(() =>
      parseFinanceRange('2024-01-01', '2024-12-31', IST),
    ).not.toThrow();
  });

  it('optional variant: nothing → null, half a range → 400', () => {
    expect(parseOptionalFinanceRange(undefined, undefined, IST)).toBeNull();
    expect(codeOf(() => parseOptionalFinanceRange('2026-10-01', '', IST))).toBe(
      'FINANCE_RANGE_INVALID',
    );
  });

  it('financeDayRange is the business day, not the UTC day', () => {
    // 20:00 UTC on 5 Oct is already 6 Oct in India.
    const r = financeDayRange(IST, new Date('2026-10-05T20:00:00Z'));
    expect(r.from).toBe('2026-10-06');
  });
});

describe('businessFinanceContext', () => {
  const prismaWith = (row: unknown) =>
    ({
      restaurant: { findUnique: jest.fn().mockResolvedValue(row) },
    }) as never;

  it('reads the zone and currency', async () => {
    await expect(
      businessFinanceContext(
        prismaWith({ timezone: IST, currency: 'INR' }),
        'r-1',
      ),
    ).resolves.toEqual({ timeZone: IST, currency: 'INR' });
  });

  it('falls back to UTC for an unknown zone', async () => {
    await expect(
      businessFinanceContext(
        prismaWith({ timezone: 'Mars/Base', currency: 'USD' }),
        'r-1',
      ),
    ).resolves.toEqual({ timeZone: 'UTC', currency: 'USD' });
  });
});
