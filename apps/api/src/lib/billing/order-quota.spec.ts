import { consumeOrderQuota, ONLINE_ORDER_LIMIT_MESSAGE } from './order-quota';
import {
  businessMonthRange,
  platformMonthRange,
  usageTimeZone,
} from './period';
import {
  createFakeBillingDb,
  PLANS,
  seedBusiness,
} from '../../../test/helpers/fake-billing-db';

/**
 * The Free order limit, counted inside the order transaction (BE-PA-08,
 * BE-PA-20). Money path: mandatory tests.
 */
const NOW = new Date('2026-10-20T10:00:00Z');

function setup(plan: 'free' | 'pro' | null, used = 0) {
  const db = createFakeBillingDb({
    subscriptionPlan: [PLANS.free, PLANS.pro],
    restaurant: [seedBusiness('biz-1')],
    subscription: plan
      ? [
          {
            id: 's1',
            restaurantId: 'biz-1',
            billingUserId: 'u',
            planId: `plan-${plan}`,
            status: 'active',
            source: plan === 'free' ? 'free' : 'dodo',
            dodoSubscriptionId: plan === 'free' ? null : 'sub_1',
            currentPeriodEnd: new Date('2026-11-20'),
            createdAt: NOW,
          },
        ]
      : [],
  });
  if (used) {
    const { start, end } = platformMonthRange(NOW);
    db.tables.usageRecord.push({
      id: 'u1',
      restaurantId: 'biz-1',
      periodStart: start,
      periodEnd: end,
      ordersCount: used,
    });
  }
  return db;
}

const count = (db: ReturnType<typeof setup>) =>
  db.tables.usageRecord.reduce((n: number, r: any) => n + r.ordersCount, 0);

describe('consumeOrderQuota', () => {
  it('counts an order and creates the month row on first use', async () => {
    const db = setup('free');
    await expect(
      consumeOrderQuota(db as any, 'biz-1', { now: NOW }),
    ).resolves.toEqual({ used: 1, limit: 100 });
    expect(db.tables.usageRecord).toHaveLength(1);
  });

  it('the 101st Free order is refused with PLAN_LIMIT_REACHED and nothing is counted', async () => {
    const db = setup('free', 100);
    await expect(
      consumeOrderQuota(db as any, 'biz-1', { now: NOW }),
    ).rejects.toMatchObject({
      response: {
        code: 'PLAN_LIMIT_REACHED',
        details: {
          metric: 'ordersPerMonth',
          limit: 100,
          used: 100,
          businessId: 'biz-1',
        },
      },
    });
    expect(count(db)).toBe(100);
  });

  it('with no subscription row the Free limit applies (it used to allow everything)', async () => {
    const db = setup(null, 100);
    await expect(
      consumeOrderQuota(db as any, 'biz-1', { now: NOW }),
    ).rejects.toMatchObject({
      response: { code: 'PLAN_LIMIT_REACHED' },
    });
  });

  it('concurrent 100th and 101st orders on Free: exactly one succeeds', async () => {
    const db = setup('free', 99);
    const results = await Promise.allSettled([
      consumeOrderQuota(db as any, 'biz-1', { now: NOW }),
      consumeOrderQuota(db as any, 'biz-1', { now: NOW }),
      consumeOrderQuota(db as any, 'biz-1', { now: NOW }),
    ]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(results.filter((r) => r.status === 'rejected')).toHaveLength(2);
    expect(count(db)).toBe(100);
    // The guard is the conditional UPDATE, not a read-then-write.
    expect(db.usageRecord.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ ordersCount: { lt: 100 } }),
      }),
    );
  });

  it('an unlimited plan (-1) still counts, with no limit in the WHERE', async () => {
    const db = setup('pro', 5000);
    await expect(
      consumeOrderQuota(db as any, 'biz-1', { now: NOW }),
    ).resolves.toEqual({ used: 5001, limit: -1 });
    const where = db.usageRecord.updateMany.mock.calls[0][0].where;
    expect(where.ordersCount).toBeUndefined();
  });

  it('online and QR callers get the customer-safe copy, without plan details', async () => {
    const db = setup('free', 100);
    const err = await consumeOrderQuota(db as any, 'biz-1', {
      now: NOW,
      channel: 'online',
    }).catch((e) => e);
    expect(err.response).toEqual({
      code: 'PLAN_LIMIT_REACHED',
      message: ONLINE_ORDER_LIMIT_MESSAGE,
    });
  });

  it('the month turns at 00:00 IST, not UTC or server time', async () => {
    // 31 Oct 18:29:59Z = 23:59:59 IST (October); 18:30:00Z = 00:00 IST 1 Nov.
    const oct = platformMonthRange(new Date('2026-10-31T18:29:59Z'));
    const nov = platformMonthRange(new Date('2026-10-31T18:30:00Z'));
    expect(oct.start.toISOString()).toBe('2026-09-30T18:30:00.000Z');
    expect(oct.end.toISOString()).toBe('2026-10-31T18:30:00.000Z');
    expect(nov.start.toISOString()).toBe('2026-10-31T18:30:00.000Z');

    const db = setup('free', 100);
    // A full October doesn't block the first order of November.
    await expect(
      consumeOrderQuota(db as any, 'biz-1', {
        now: new Date('2026-10-31T18:30:00Z'),
      }),
    ).resolves.toEqual({ used: 1, limit: 100 });
  });
});

/**
 * Plans v2: Free is 300 bills a month, counted in the business's own
 * timezone (IST when it has none). Paid plans are unlimited.
 */
describe('consumeOrderQuota: plans v2 Free (300 a month, business timezone)', () => {
  const FREE_V2 = { ...PLANS.free, maxOrdersPerMonth: 300 };

  function setupV2(timezone: string, used = 0, usedAt = NOW) {
    const db = createFakeBillingDb({
      subscriptionPlan: [FREE_V2, PLANS.pro],
      restaurant: [seedBusiness('biz-1', 'u-owner', { timezone })],
      subscription: [
        {
          id: 's1',
          restaurantId: 'biz-1',
          billingUserId: 'u',
          planId: 'plan-free',
          status: 'active',
          source: 'free',
          dodoSubscriptionId: null,
          createdAt: NOW,
        },
      ],
    });
    if (used) {
      const { start, end } = businessMonthRange(usedAt, timezone);
      db.tables.usageRecord.push({
        id: 'u1',
        restaurantId: 'biz-1',
        periodStart: start,
        periodEnd: end,
        ordersCount: used,
      });
    }
    return db;
  }

  it('the 300th bill passes and the 301st is refused', async () => {
    const db = setupV2('Asia/Kolkata', 299);
    await expect(
      consumeOrderQuota(db as any, 'biz-1', { now: NOW }),
    ).resolves.toEqual({ used: 300, limit: 300 });
    await expect(
      consumeOrderQuota(db as any, 'biz-1', { now: NOW }),
    ).rejects.toMatchObject({
      response: {
        code: 'PLAN_LIMIT_REACHED',
        details: { metric: 'ordersPerMonth', limit: 300, used: 300 },
      },
    });
    expect(count(db)).toBe(300);
  });

  it('the month turns at local midnight in the business timezone', async () => {
    // Asia/Dubai is UTC+4: 1 Nov 00:00 local = 31 Oct 20:00Z. At 19:59:59Z
    // it is still October there (and already November in IST).
    const lastOct = new Date('2026-10-31T19:59:59Z');
    const firstNov = new Date('2026-10-31T20:00:00Z');
    const oct = businessMonthRange(lastOct, 'Asia/Dubai');
    expect(oct.start.toISOString()).toBe('2026-09-30T20:00:00.000Z');
    expect(oct.end.toISOString()).toBe('2026-10-31T20:00:00.000Z');

    const full = setupV2('Asia/Dubai', 300, lastOct);
    await expect(
      consumeOrderQuota(full as any, 'biz-1', { now: lastOct }),
    ).rejects.toMatchObject({ response: { code: 'PLAN_LIMIT_REACHED' } });
    await expect(
      consumeOrderQuota(full as any, 'biz-1', { now: firstNov }),
    ).resolves.toEqual({ used: 1, limit: 300 });
  });

  it('a business left on the UTC column default counts in IST', async () => {
    expect(usageTimeZone('UTC')).toBe('Asia/Kolkata');
    expect(usageTimeZone(null)).toBe('Asia/Kolkata');
    expect(usageTimeZone('Not/AZone')).toBe('Asia/Kolkata');
    expect(usageTimeZone('Asia/Dubai')).toBe('Asia/Dubai');
    expect(businessMonthRange(NOW, 'UTC')).toEqual(platformMonthRange(NOW));
  });
});

describe('consumeOrderQuota: the count survives a key change (plans v2)', () => {
  const FREE_V2 = { ...PLANS.free, maxOrdersPerMonth: 300 };
  const MID_OCT = new Date('2026-10-20T10:00:00Z');

  function setupKeyed(
    timezone: string,
    rows: { zone: string; count: number }[],
  ) {
    const db = createFakeBillingDb({
      subscriptionPlan: [FREE_V2],
      restaurant: [seedBusiness('biz-1', 'u-owner', { timezone })],
      subscription: [
        {
          id: 's1',
          restaurantId: 'biz-1',
          billingUserId: 'u',
          planId: 'plan-free',
          status: 'active',
          source: 'free',
          dodoSubscriptionId: null,
          createdAt: MID_OCT,
        },
      ],
    });
    rows.forEach((r, i) => {
      const { start, end } = businessMonthRange(MID_OCT, r.zone);
      db.tables.usageRecord.push({
        id: `u${i}`,
        restaurantId: 'biz-1',
        periodStart: start,
        periodEnd: end,
        ordersCount: r.count,
      });
    });
    return db;
  }

  it('a non-IST business keeps its pre-v2 IST count at deploy', async () => {
    // Before v2 every business counted under the IST month key.
    const db = setupKeyed('Asia/Dubai', [{ zone: 'Asia/Kolkata', count: 299 }]);
    await expect(
      consumeOrderQuota(db as any, 'biz-1', { now: MID_OCT }),
    ).resolves.toEqual({ used: 300, limit: 300 });
    await expect(
      consumeOrderQuota(db as any, 'biz-1', { now: MID_OCT }),
    ).rejects.toMatchObject({ response: { code: 'PLAN_LIMIT_REACHED' } });
  });

  it('changing the business timezone mid-month does not reset the count', async () => {
    const db = setupKeyed('Asia/Singapore', [
      { zone: 'Asia/Dubai', count: 300 },
    ]);
    await expect(
      consumeOrderQuota(db as any, 'biz-1', { now: MID_OCT }),
    ).rejects.toMatchObject({ response: { code: 'PLAN_LIMIT_REACHED' } });
  });

  it('last month’s row is not carried into a new month', async () => {
    const db = setupKeyed('Asia/Dubai', [{ zone: 'Asia/Dubai', count: 300 }]);
    await expect(
      consumeOrderQuota(db as any, 'biz-1', {
        now: new Date('2026-11-05T10:00:00Z'),
      }),
    ).resolves.toEqual({ used: 1, limit: 300 });
  });
});
