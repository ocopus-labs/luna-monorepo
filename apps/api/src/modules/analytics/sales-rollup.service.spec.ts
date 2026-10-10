/**
 * The rollup's processor and nightly repair (analytics-brief §9, BE-ANA-10):
 *
 *  - due days are read with the 30 s quiet / 5 min max-wait debounce, each
 *    recomputed once in a transaction that deletes exactly the events it saw
 *    (so 50 completions of one day in a minute are one recompute);
 *  - a failed recompute keeps its events and never throws;
 *  - the nightly repair recomputes yesterday and the day before only for
 *    businesses whose own clock reads 04:xx;
 *  - an unmigrated database is a quiet no-op.
 */
import type { Prisma } from '@prisma/client';
import {
  REPAIR_HOUR,
  ROLLUP_QUIET_MS,
  SalesRollupService,
  localHour,
} from './sales-rollup.service';

jest.mock('src/lib/locks', () => ({
  CronLock: () => (_t: unknown, _k: unknown, d: PropertyDescriptor) => d,
}));

const NOW = new Date('2026-10-10T08:00:00Z');

function harness() {
  const statements: Prisma.Sql[] = [];
  const tx = {
    $queryRaw: jest.fn((q: Prisma.Sql) => {
      statements.push(q);
      return Promise.resolve([]);
    }),
    $executeRaw: jest.fn((q: Prisma.Sql) => {
      statements.push(q);
      return Promise.resolve(1);
    }),
  };
  const prisma = {
    $queryRaw: jest.fn(),
    $transaction: jest.fn((fn: (t: typeof tx) => unknown) =>
      Promise.resolve(fn(tx)),
    ),
    restaurant: { findMany: jest.fn() },
  };
  const service = new SalesRollupService(prisma as never);
  return { prisma, tx, statements, service };
}

describe('processDue', () => {
  it('reads due days with the debounce and recomputes each once, deleting the events it saw', async () => {
    const h = harness();
    h.prisma.$queryRaw.mockResolvedValue([
      {
        restaurant_id: 'r-1',
        day: '2026-10-09',
        // 50 completions in the last minute, one due day.
        ids: Array.from({ length: 50 }, (_, i) => String(i + 1)),
        timezone: 'Asia/Kolkata',
      },
    ]);
    await expect(h.service.processDue(NOW)).resolves.toBe(1);
    expect(h.prisma.$transaction).toHaveBeenCalledTimes(1);

    const [[poll]] = h.prisma.$queryRaw.mock.calls as [[Prisma.Sql]];
    expect(poll.text).toMatch(
      /HAVING MAX\(e\.created_at\) < \$\d+\s+OR MIN\(e\.created_at\) < \$\d+/,
    );
    expect(poll.values).toContainEqual(
      new Date(NOW.getTime() - ROLLUP_QUIET_MS),
    );

    const [del] = h.statements.filter((s) =>
      s.text.includes('DELETE FROM sales_daily_events'),
    );
    expect(del.values[0]).toBe('r-1');
    expect(del.values.slice(1)).toEqual(
      Array.from({ length: 50 }, (_, i) => String(i + 1)),
    );
    // Recompute writes are tenant-scoped.
    for (const s of h.statements.filter((x) =>
      /DELETE FROM sales_daily(_items)? /.test(x.text),
    )) {
      expect(s.text).toContain('restaurant_id = $1');
      expect(s.values[0]).toBe('r-1');
    }
  });

  it('today is never recomputed (always read live); closed days go oldest first', async () => {
    const h = harness();
    h.prisma.$queryRaw.mockResolvedValue([
      {
        restaurant_id: 'r-1',
        day: '2026-10-10',
        ids: ['1'],
        timezone: 'Asia/Kolkata',
      },
    ]);
    await expect(h.service.processDue(NOW)).resolves.toBe(0);
    expect(h.prisma.$transaction).not.toHaveBeenCalled();
    const [[poll]] = h.prisma.$queryRaw.mock.calls as [[Prisma.Sql]];
    expect(poll.text).toContain('ORDER BY e.business_day ASC');
  });

  it('a failing day backs off instead of being retried every tick', async () => {
    const h = harness();
    h.prisma.$queryRaw.mockResolvedValue([
      { restaurant_id: 'r-1', day: '2026-10-08', ids: ['7'], timezone: 'UTC' },
    ]);
    h.prisma.$transaction.mockRejectedValue(new Error('deadlock'));
    await h.service.processDue(NOW);
    await h.service.processDue(new Date(NOW.getTime() + 15_000));
    expect(h.prisma.$transaction).toHaveBeenCalledTimes(1);
    await h.service.processDue(new Date(NOW.getTime() + 61_000));
    expect(h.prisma.$transaction).toHaveBeenCalledTimes(2);
  });

  it('a failed recompute keeps its events (no delete) and does not throw', async () => {
    const h = harness();
    h.prisma.$queryRaw.mockResolvedValue([
      { restaurant_id: 'r-1', day: '2026-10-09', ids: ['7'], timezone: 'UTC' },
    ]);
    h.prisma.$transaction.mockRejectedValue(new Error('deadlock'));
    await expect(h.service.processDue(NOW)).resolves.toBe(0);
  });

  it('an unmigrated database is a no-op', async () => {
    const h = harness();
    h.prisma.$queryRaw.mockRejectedValue(
      new Error('relation "sales_daily_events" does not exist'),
    );
    await expect(h.service.processDue(NOW)).resolves.toBe(0);
    expect(h.prisma.$transaction).not.toHaveBeenCalled();
  });
});

describe('nightlyRepair', () => {
  it('recomputes yesterday and the day before for businesses at 04:xx on their clock', async () => {
    const h = harness();
    // 22:35 UTC = 04:05 IST on 11 Oct; 18:35 in New York.
    const now = new Date('2026-10-10T22:35:00Z');
    expect(localHour(now, 'Asia/Kolkata')).toBe(REPAIR_HOUR);
    h.prisma.restaurant.findMany.mockResolvedValue([
      { id: 'r-in', timezone: 'Asia/Kolkata' },
      { id: 'r-ny', timezone: 'America/New_York' },
    ]);
    const spy = jest.spyOn(h.service, 'recompute');
    await expect(h.service.nightlyRepair(now)).resolves.toBe(2);
    expect(spy.mock.calls.map((c) => [c[0], c[1]])).toEqual([
      ['r-in', '2026-10-10'],
      ['r-in', '2026-10-09'],
    ]);
  });
});
