/**
 * An analytics range from a query (BE-ANA-09): `from`/`to` business-day keys
 * through `parseFinanceRange` (400 `FINANCE_RANGE_INVALID` on anything bad),
 * the legacy `startDate`/`endDate` and `period` spellings mapped to keys,
 * and nothing meaning today — the business's today, not the server's.
 */
import { BadRequestException } from '@nestjs/common';
import { resolveAnalyticsRange } from './range';

const IST = 'Asia/Kolkata';
// 01:30 IST on Sat 10 Oct 2026, still 9 Oct in UTC.
const NOW = new Date('2026-10-09T20:00:00.000Z');

/** The 400 body `parseFinanceRange` throws. */
function rangeError(run: () => unknown): { code?: string } {
  try {
    run();
  } catch (e) {
    expect(e).toBeInstanceOf(BadRequestException);
    return (e as BadRequestException).getResponse() as { code?: string };
  }
  throw new Error('expected a 400');
}

describe('resolveAnalyticsRange', () => {
  it('neither from nor to → today in the business timezone', () => {
    const r = resolveAnalyticsRange({}, IST, NOW);
    expect(r).toMatchObject({
      from: '2026-10-10',
      to: '2026-10-10',
      timeZone: IST,
    });
    // IST midnight to IST midnight.
    expect(r.start.toISOString()).toBe('2026-10-09T18:30:00.000Z');
    expect(r.end.toISOString()).toBe('2026-10-10T18:30:00.000Z');
  });

  it('a blank period is today too', () => {
    expect(resolveAnalyticsRange({ period: '  ' }, IST, NOW)).toMatchObject({
      from: '2026-10-10',
      to: '2026-10-10',
    });
  });

  it('from without to → 400 FINANCE_RANGE_INVALID (never "everything")', () => {
    expect(
      rangeError(() => resolveAnalyticsRange({ from: '2026-10-01' }, IST, NOW)),
    ).toMatchObject({ code: 'FINANCE_RANGE_INVALID' });
    expect(
      rangeError(() => resolveAnalyticsRange({ to: '2026-10-01' }, IST, NOW)),
    ).toMatchObject({ code: 'FINANCE_RANGE_INVALID' });
  });

  it('366 days is allowed; 367 → 400', () => {
    const ok = resolveAnalyticsRange(
      { from: '2025-10-10', to: '2026-10-10' },
      IST,
      NOW,
    );
    expect(ok.from).toBe('2025-10-10');
    expect(
      rangeError(() =>
        resolveAnalyticsRange(
          { from: '2025-10-09', to: '2026-10-10' },
          IST,
          NOW,
        ),
      ),
    ).toMatchObject({ code: 'FINANCE_RANGE_INVALID' });
  });

  it('a reversed or malformed range → 400', () => {
    for (const q of [
      { from: '2026-10-07', to: '2026-10-01' },
      { from: '2026-02-30', to: '2026-03-01' },
      { from: '01/10/2026', to: '07/10/2026' },
    ]) {
      expect(
        rangeError(() => resolveAnalyticsRange(q, IST, NOW)),
      ).toMatchObject({
        code: 'FINANCE_RANGE_INVALID',
      });
    }
  });

  it("period 'week' → the 7 business days ending today", () => {
    const r = resolveAnalyticsRange({ period: 'week' }, IST, NOW);
    expect(r).toMatchObject({ from: '2026-10-04', to: '2026-10-10' });
  });

  it.each([
    ['today', '2026-10-10', '2026-10-10'],
    ['yesterday', '2026-10-09', '2026-10-09'],
    ['month', '2026-09-11', '2026-10-10'],
    ['quarter', '2026-07-13', '2026-10-10'],
    ['year', '2025-10-11', '2026-10-10'],
  ])("period '%s' → %s..%s", (period, from, to) => {
    expect(resolveAnalyticsRange({ period }, IST, NOW)).toMatchObject({
      from,
      to,
    });
  });

  it('unknown period → 400 FINANCE_RANGE_INVALID', () => {
    expect(
      rangeError(() =>
        resolveAnalyticsRange({ period: 'fortnight' }, IST, NOW),
      ),
    ).toMatchObject({ code: 'FINANCE_RANGE_INVALID' });
  });

  it('legacy startDate/endDate as ISO strings are read as day keys', () => {
    const r = resolveAnalyticsRange(
      {
        startDate: '2026-10-01T00:00:00.000Z',
        endDate: '2026-10-07T23:59:59.999Z',
      },
      IST,
      NOW,
    );
    expect(r).toMatchObject({
      from: '2026-10-01',
      to: '2026-10-07',
      timeZone: IST,
    });
    expect(r.start.toISOString()).toBe('2026-09-30T18:30:00.000Z');
    // Plain keys work too.
    expect(
      resolveAnalyticsRange(
        { startDate: '2026-10-01', endDate: '2026-10-07' },
        IST,
        NOW,
      ),
    ).toMatchObject({ from: '2026-10-01', to: '2026-10-07' });
  });

  it('legacy startDate without endDate → 400', () => {
    expect(
      rangeError(() =>
        resolveAnalyticsRange({ startDate: '2026-10-01' }, IST, NOW),
      ),
    ).toMatchObject({ code: 'FINANCE_RANGE_INVALID' });
  });

  it('from/to win over the legacy spellings and the period', () => {
    const r = resolveAnalyticsRange(
      {
        from: '2026-10-02',
        to: '2026-10-03',
        startDate: '2026-01-01',
        endDate: '2026-01-31',
        period: 'year',
      },
      IST,
      NOW,
    );
    expect(r).toMatchObject({ from: '2026-10-02', to: '2026-10-03' });
  });
});
