import { Prisma } from '@prisma/client';
import {
  COUPON_USAGE_WEEKS,
  couponUsage,
  foldUsage,
  mondayOf,
  usageWindow,
} from './coupon-usage';

/** The SQL text of a `Prisma.sql` template (values as `?`/`$n`). */
const sqlOf = (q: Prisma.Sql) => q.sql;

describe('coupon usage (UI-4e)', () => {
  it('mondayOf finds the Monday on or before a day', () => {
    expect(mondayOf('2026-10-26')).toBe('2026-10-26'); // a Monday
    expect(mondayOf('2026-10-30')).toBe('2026-10-26'); // Friday
    expect(mondayOf('2026-11-01')).toBe('2026-10-26'); // Sunday
  });

  it('the window is 26 Mondays ending with this week', () => {
    const w = usageWindow('2026-10-30');
    expect(w.mondays).toHaveLength(COUPON_USAGE_WEEKS);
    expect(w.mondays.at(-1)).toBe('2026-10-26');
    expect(w.from).toBe(w.mondays[0]);
    expect(w.from).toBe('2026-05-04');
    expect(w.to).toBe('2026-10-30');
  });

  it('folds grouped rows into every week, zero weeks kept, money to the paisa', () => {
    const w = usageWindow('2026-10-30');
    const out = foldUsage(
      [
        {
          week: '2026-10-19',
          uses: BigInt(3),
          released: BigInt(1),
          discount: new Prisma.Decimal('150.5'),
        },
      ],
      w.mondays,
      'Asia/Kolkata',
      'INR',
    );
    expect(out.weeks).toHaveLength(26);
    expect(out.weeks.find((x) => x.weekStart === '2026-10-19')).toEqual({
      weekStart: '2026-10-19',
      uses: 3,
      released: 1,
      discount: '150.50',
    });
    expect(out.weeks[0]).toEqual({
      weekStart: '2026-05-04',
      uses: 0,
      released: 0,
      discount: '0.00',
    });
    expect(out.currency).toBe('INR');
    expect(out.discount).toBe('150.50');
  });

  it('reads one tenant-scoped aggregate, in the business zone, with no customer column', async () => {
    const prisma = {
      business: {
        findUnique: jest
          .fn()
          .mockResolvedValue({ timezone: 'Asia/Kolkata', currency: 'INR' }),
      },
      $queryRaw: jest.fn().mockResolvedValue([]),
    };
    const out = await couponUsage(
      prisma as never,
      'biz-1',
      'cp-1',
      new Date('2026-10-30T06:00:00Z'),
    );
    expect(prisma.business.findUnique).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 'biz-1' } }),
    );
    const q = (prisma.$queryRaw.mock.calls as unknown as [Prisma.Sql][])[0][0];
    const sql = sqlOf(q);
    expect(sql).toContain('r.business_id =');
    expect(sql).toContain('r.coupon_id =');
    // A use is dated by its order's tax point (as the promotions report),
    // falling back to when the coupon was applied.
    const useTime =
      'COALESCE(o.supplied_at, o.invoiced_at, o.created_at, r.created_at)';
    expect(sql).toContain(`(${useTime} AT TIME ZONE 'UTC') AT TIME ZONE`);
    expect(sql).toContain("date_trunc('week'");
    expect(sql).toContain(
      'COUNT(*) FILTER (WHERE r.released_at IS NULL) AS uses',
    );
    expect(sql).toContain(
      'COUNT(*) FILTER (WHERE r.released_at IS NOT NULL) AS released',
    );
    expect(sql).toContain(
      'SUM(r.discount_amount) FILTER (WHERE r.released_at IS NULL)',
    );
    // Half-open window over the 26 weeks, in the business zone.
    expect(sql).toContain(`${useTime} >= ?`);
    expect(sql).toContain(`${useTime} < ?`);
    expect(q.values).toEqual(
      expect.arrayContaining([
        new Date('2026-05-03T18:30:00Z'),
        new Date('2026-10-30T18:30:00Z'),
      ]),
    );
    // One currency only, the business's; soft-deleted orders left out.
    expect(sql).toContain(
      'LEFT JOIN orders o ON o.id = r.order_id AND o.business_id =',
    );
    expect(sql).toContain('AND o.deleted_at IS NULL');
    expect(sql).toMatch(/COALESCE\(o\.currency, \?\) = \?/);
    expect(q.values.filter((v) => v === 'INR')).toHaveLength(2);
    expect(q.values.filter((v) => v === 'biz-1')).toHaveLength(2);
    expect(sql).not.toMatch(/customer|phone|name/i);
    expect(q.values).toEqual(
      expect.arrayContaining(['biz-1', 'cp-1', 'Asia/Kolkata']),
    );
    expect(out.weeks.at(-1)?.weekStart).toBe('2026-10-26');
    expect(out.timeZone).toBe('Asia/Kolkata');
  });

  it('a business in another zone gets its own Monday', async () => {
    const prisma = {
      business: {
        findUnique: jest.fn().mockResolvedValue({
          timezone: 'America/Los_Angeles',
          currency: 'USD',
        }),
      },
      $queryRaw: jest.fn().mockResolvedValue([]),
    };
    // Monday 26 Oct 03:00 UTC is still Sunday 25 Oct in Los Angeles.
    const out = await couponUsage(
      prisma as never,
      'biz-1',
      'cp-1',
      new Date('2026-10-26T03:00:00Z'),
    );
    expect(out.weeks.at(-1)?.weekStart).toBe('2026-10-19');
    expect(out.currency).toBe('USD');
  });
});
