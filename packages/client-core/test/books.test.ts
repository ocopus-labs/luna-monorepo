import { describe, expect, it, vi } from 'vitest';
import {
  booksAsOfFromParams,
  booksCurrency,
  booksKeys,
  booksPresetOf,
  booksPresetRange,
  booksRangeFromParams,
  exportDayBookCsv,
  fetchDayBook,
  fetchStatement,
  isMonthEnd,
  setPeriodLock,
} from '../src/finance/books';

const params = (q: Record<string, string>) => new URLSearchParams(q);
const ok = (data: unknown) => ({
  data,
  error: undefined,
  response: new Response(null, { status: 200 }),
});

describe('RX-30 books client', () => {
  it('keys live under finance (class C: never persisted on a device)', () => {
    expect(
      booksKeys.dayBook('b1', { from: '2026-10-01', to: '2026-10-26', currency: 'INR' }),
    ).toEqual(['biz', 'b1', 'finance', 'books', 'day-book', 'INR', '2026-10-01', '2026-10-26', '']);
    expect(
      booksKeys
        .statement('b1', 'a1', {
          from: '2026-10-01',
          to: '2026-10-26',
          currency: 'INR',
          party: { kind: 'walk_in' },
        })
        .at(-1),
    ).toBe('walk_in');
  });

  it('presets on the business calendar with an April financial year', () => {
    const today = '2026-10-26';
    expect(booksPresetRange('this_month', today, 4)).toEqual({ from: '2026-10-01', to: today });
    expect(booksPresetRange('last_month', today, 4)).toEqual({
      from: '2026-09-01',
      to: '2026-09-30',
    });
    expect(booksPresetRange('fy_to_date', today, 4)).toEqual({ from: '2026-04-01', to: today });
    expect(booksPresetRange('last_fy', today, 4)).toEqual({
      from: '2025-04-01',
      to: '2026-03-31',
    });
    // January start (a calendar financial year), and month edges in March.
    expect(booksPresetRange('last_fy', '2026-03-01', 1)).toEqual({
      from: '2025-01-01',
      to: '2025-12-31',
    });
    expect(booksPresetRange('last_month', '2026-03-01', 4)).toEqual({
      from: '2026-02-01',
      to: '2026-02-28',
    });
    expect(booksPresetOf({ from: '2026-09-01', to: '2026-09-30' }, today, 4)).toBe('last_month');
    expect(booksPresetOf({ from: '2026-09-02', to: '2026-09-30' }, today, 4)).toBeNull();
  });

  it('reads ranges, as-of and currency from the URL, falling back safely', () => {
    const today = '2026-10-26';
    expect(booksRangeFromParams(params({ from: '2026-04-01', to: '2026-10-26' }), today)).toEqual({
      from: '2026-04-01',
      to: '2026-10-26',
    });
    // Future, reversed, too long, malformed: this month.
    for (const q of [
      { from: '2026-10-01', to: '2026-10-27' },
      { from: '2026-10-20', to: '2026-10-01' },
      { from: '2025-01-01', to: '2026-10-26' },
      { from: '2026-02-30', to: '2026-10-26' },
    ]) {
      expect(booksRangeFromParams(params(q), today)).toEqual({ from: '2026-10-01', to: today });
    }
    expect(booksAsOfFromParams(params({ asOf: '2026-09-30' }), today)).toBe('2026-09-30');
    expect(booksAsOfFromParams(params({ asOf: '2026-11-01' }), today)).toBe(today);
    const overview = {
      currency: 'INR',
      currencies: [
        { currency: 'INR', entries: 3, firstEntryDate: today, lastEntryDate: today },
        { currency: 'USD', entries: 1, firstEntryDate: today, lastEntryDate: today },
      ],
    };
    expect(booksCurrency(params({ currency: 'USD' }), overview)).toBe('USD');
    expect(booksCurrency(params({ currency: 'EUR' }), overview)).toBe('INR');
    expect(booksCurrency(params({}), null)).toBeNull();
    expect(isMonthEnd('2026-02-28')).toBe(true);
    expect(isMonthEnd('2026-02-27')).toBe(false);
  });

  it('sends the day book filters, the cursor and the party filter', async () => {
    const GET = vi.fn().mockResolvedValue(ok({ currency: 'INR', entries: [], nextCursor: null }));
    const client = { api: { GET } } as never;
    const f = {
      from: '2026-10-01',
      to: '2026-10-26',
      currency: 'INR',
      sourceType: 'expense' as const,
    };
    await fetchDayBook(client, 'b1', f, 'c1', 25);
    expect(GET).toHaveBeenCalledWith('/api/v1/business/{businessId}/ledger/day-book', {
      params: {
        path: { businessId: 'b1' },
        query: { ...f, limit: 25, cursor: 'c1' },
      },
    });
    await fetchStatement(client, 'b1', 'a1', {
      from: '2026-10-01',
      to: '2026-10-26',
      currency: 'INR',
      party: { kind: 'walk_in' },
    });
    expect(GET.mock.calls[1][1].params.query).toEqual({
      from: '2026-10-01',
      to: '2026-10-26',
      currency: 'INR',
      partyType: 'customer',
    });
    await exportDayBookCsv(client, 'b1', { ...f, sourceType: null });
    expect(GET.mock.calls[2][0]).toBe('/api/v1/business/{businessId}/ledger/day-book/export');
    expect(GET.mock.calls[2][1].parseAs).toBe('blob');
    expect(GET.mock.calls[2][1].params.query).not.toHaveProperty('sourceType');
  });

  it('sets the period lock with the date only', async () => {
    const PUT = vi.fn().mockResolvedValue(ok({ lockedThrough: '2026-09-30', updatedAt: 'x' }));
    const client = { api: { PUT } } as never;
    await expect(setPeriodLock(client, 'b1', '2026-09-30')).resolves.toMatchObject({
      lockedThrough: '2026-09-30',
    });
    expect(PUT).toHaveBeenCalledWith('/api/v1/business/{businessId}/ledger/period-lock', {
      params: { path: { businessId: 'b1' } },
      body: { lockedThrough: '2026-09-30' },
    });
  });
});
