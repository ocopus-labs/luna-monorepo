import { Prisma } from '@prisma/client';
import {
  FREQUENCY_BUCKETS,
  RECENCY_BUCKETS,
  activityMonthKeys,
  activityMonthsSql,
  activityRecencySql,
  activitySince,
  foldActivity,
  loadCustomerActivity,
} from './customer-activity';

const IST = 'Asia/Kolkata';
const BIZ = 'b-1';

/** The SQL text with `?` placeholders, and its values. */
function sqlOf(q: Prisma.Sql) {
  return { text: q.sql.replace(/\s+/g, ' '), values: q.values };
}

describe('customer activity (UI-4e)', () => {
  describe('month keys and window', () => {
    it('ends with the business month: 31 Oct 19:00Z is 1 Nov in IST', () => {
      const keys = activityMonthKeys(new Date('2026-10-31T19:00:00Z'), IST);
      expect(keys).toEqual([
        '2026-06',
        '2026-07',
        '2026-08',
        '2026-09',
        '2026-10',
        '2026-11',
      ]);
    });

    it('wraps the year', () => {
      expect(activityMonthKeys(new Date('2026-02-10T06:00:00Z'), IST)).toEqual([
        '2025-09',
        '2025-10',
        '2025-11',
        '2025-12',
        '2026-01',
        '2026-02',
      ]);
    });

    it('starts at local midnight on the 1st of the first month', () => {
      const since = activitySince(['2026-05', '2026-06'], IST);
      expect(since.toISOString()).toBe('2026-04-30T18:30:00.000Z');
    });
  });

  describe('SQL', () => {
    it('months: tenant-scoped on orders and customers, completed only, read as UTC first', () => {
      const since = new Date('2026-04-30T18:30:00Z');
      const { text, values } = sqlOf(activityMonthsSql(BIZ, IST, since));
      expect(text).toContain('o.business_id = ?');
      expect(text).toContain('c.business_id = o.business_id');
      expect(text).toContain("c.status IN ('active', 'inactive')");
      expect(text).toContain("o.status = 'completed'");
      expect(text).toContain('o.deleted_at IS NULL');
      expect(text).toContain("AT TIME ZONE 'UTC') AT TIME ZONE ?");
      expect(values).toContain(BIZ);
      expect(values).toContain(IST);
      expect(values).toContain(since);
    });

    it('recency: listed customers of this business only, no names or contact columns', () => {
      const { text, values } = sqlOf(
        activityRecencySql(BIZ, new Date('2026-10-30T00:00:00Z')),
      );
      expect(text).toContain('c.business_id = ?');
      expect(text).toContain('o.business_id = ?');
      expect(text).toContain("c.status IN ('active', 'inactive')");
      expect(values.filter((v) => v === BIZ)).toHaveLength(2);
      // Counts only: nothing personal is selected.
      for (const col of [
        'name',
        'phone',
        'email',
        'address',
        'tax_id',
        'pricing',
      ])
        expect(text).not.toMatch(new RegExp(`c\\.${col}\\b`));
    });

    it('recency bounds are 30/90/180/365 days before now', () => {
      const now = new Date('2026-10-30T00:00:00Z');
      const { values } = sqlOf(activityRecencySql(BIZ, now));
      const dates = values
        .filter((v): v is Date => v instanceof Date)
        .map((d) => d.toISOString());
      expect(dates).toEqual([
        '2026-09-30T00:00:00.000Z',
        '2026-08-01T00:00:00.000Z',
        '2026-05-03T00:00:00.000Z',
        '2025-10-30T00:00:00.000Z',
      ]);
    });
  });

  describe('fold', () => {
    const keys = [
      '2026-05',
      '2026-06',
      '2026-07',
      '2026-08',
      '2026-09',
      '2026-10',
    ];

    it('fills every month and splits new from returning', () => {
      const out = foldActivity(
        keys,
        [
          { month: '2026-07', visitors: 5n, new_visitors: 2n },
          { month: '2026-10', visitors: 3, new_visitors: 3 },
        ],
        [],
      );
      expect(out.months).toEqual([
        { month: '2026-05', newCustomers: 0, returningCustomers: 0 },
        { month: '2026-06', newCustomers: 0, returningCustomers: 0 },
        { month: '2026-07', newCustomers: 2, returningCustomers: 3 },
        { month: '2026-08', newCustomers: 0, returningCustomers: 0 },
        { month: '2026-09', newCustomers: 0, returningCustomers: 0 },
        { month: '2026-10', newCustomers: 3, returningCustomers: 0 },
      ]);
    });

    it('drops months outside the window', () => {
      const out = foldActivity(
        keys,
        [{ month: '2026-01', visitors: 9, new_visitors: 1 }],
        [],
      );
      expect(
        out.months.every((m) => m.newCustomers + m.returningCustomers === 0),
      ).toBe(true);
    });

    it('never reports more new than visitors', () => {
      const out = foldActivity(
        keys,
        [{ month: '2026-05', visitors: 1, new_visitors: 4 }],
        [],
      );
      expect(out.months[0]).toEqual({
        month: '2026-05',
        newCustomers: 1,
        returningCustomers: 0,
      });
    });

    it('fills the 5 × 4 grid, counts never-visited apart, and withVisits is the grid sum', () => {
      const out = foldActivity(
        keys,
        [],
        [
          { recency: 'none', frequency: 'none', customers: 7n },
          { recency: 'r30', frequency: 'f1', customers: 4n },
          { recency: 'r30', frequency: 'f10', customers: 1n },
          { recency: 'older', frequency: 'f2', customers: 3n },
        ],
      );
      expect(out.recency).toHaveLength(
        RECENCY_BUCKETS.length * FREQUENCY_BUCKETS.length,
      );
      expect(out.neverVisited).toBe(7);
      expect(out.withVisits).toBe(8);
      expect(
        out.recency.find((c) => c.recency === 'r30' && c.frequency === 'f1')
          ?.customers,
      ).toBe(4);
      expect(
        out.recency.find((c) => c.recency === 'r90' && c.frequency === 'f1')
          ?.customers,
      ).toBe(0);
      expect(out.recency.reduce((a, c) => a + c.customers, 0)).toBe(
        out.withVisits,
      );
    });
  });

  it('loads with two statements and returns only counts', async () => {
    const $queryRaw = jest
      .fn()
      .mockResolvedValueOnce([
        { month: '2026-10', visitors: 2n, new_visitors: 1n },
      ])
      .mockResolvedValueOnce([
        { recency: 'r30', frequency: 'f2', customers: 2n },
      ]);
    const out = await loadCustomerActivity(
      { $queryRaw } as never,
      BIZ,
      IST,
      new Date('2026-10-30T06:00:00Z'),
    );
    expect($queryRaw).toHaveBeenCalledTimes(2);
    expect(out.months.at(-1)).toEqual({
      month: '2026-10',
      newCustomers: 1,
      returningCustomers: 1,
    });
    expect(out.withVisits).toBe(2);
    expect(JSON.stringify(out)).not.toMatch(/name|phone|email|amount|spend/i);
  });
});
