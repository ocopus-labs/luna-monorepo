import {
  consumeOrderQuota,
  ONLINE_ORDER_LIMIT_MESSAGE,
  orderQuotaHintOf,
  usableOrderQuotaLimit,
} from './order-quota';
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

/**
 * Perf PR 2: the counter's one-statement fast path. With a plan limit read
 * before the transaction (`hint`) and the timezone known, the common case
 * is a single `UPDATE … RETURNING`; anything else falls through to the full
 * path, which resolves the live plan. Money path: the limit must hold even
 * when the hint is wrong.
 */
describe('consumeOrderQuota: one-statement fast path (perf PR 2)', () => {
  const HINT_100 = { limit: 100, validUntil: null };
  const reads = (db: any) =>
    db.subscription.findMany.mock.calls.length +
    db.subscriptionPlan.findFirst.mock.calls.length +
    db.subscriptionPlan.findUnique.mock.calls.length +
    db.restaurant.findUnique.mock.calls.length;

  it('counts with one UPDATE … RETURNING and no plan, subscription or restaurant read', async () => {
    const db: any = setup('free', 5);
    await expect(
      consumeOrderQuota(db, 'biz-1', {
        now: NOW,
        hint: HINT_100,
        timezone: null,
      }),
    ).resolves.toEqual({ used: 6, limit: 100 });
    expect(db.usageRecord.updateManyAndReturn).toHaveBeenCalledTimes(1);
    expect(db.usageRecord.updateManyAndReturn.mock.calls[0][0].where).toEqual(
      expect.objectContaining({ ordersCount: { lt: 100 } }),
    );
    expect(reads(db)).toBe(0);
    expect(db.usageRecord.updateMany).not.toHaveBeenCalled();
    expect(count(db)).toBe(6);
  });

  it('at the hinted limit it falls through and refuses with PLAN_LIMIT_REACHED, counting nothing', async () => {
    const db: any = setup('free', 100);
    await expect(
      consumeOrderQuota(db, 'biz-1', {
        now: NOW,
        hint: HINT_100,
        timezone: null,
      }),
    ).rejects.toMatchObject({ response: { code: 'PLAN_LIMIT_REACHED' } });
    expect(count(db)).toBe(100);
  });

  it('no row yet this month: the full path creates it (with the carried count)', async () => {
    const db: any = setup('free');
    await expect(
      consumeOrderQuota(db, 'biz-1', {
        now: NOW,
        hint: HINT_100,
        timezone: null,
      }),
    ).resolves.toEqual({ used: 1, limit: 100 });
    expect(db.tables.usageRecord).toHaveLength(1);
  });

  it('the 100th Free order passes on the fast path and the 101st is refused', async () => {
    const db: any = setup('free', 99);
    await expect(
      consumeOrderQuota(db, 'biz-1', {
        now: NOW,
        hint: { limit: 100, validUntil: null },
        timezone: null,
      }),
    ).resolves.toEqual({ used: 100, limit: 100 });
    await expect(
      consumeOrderQuota(db, 'biz-1', {
        now: NOW,
        hint: { limit: 100, validUntil: null },
        timezone: null,
      }),
    ).rejects.toMatchObject({ response: { code: 'PLAN_LIMIT_REACHED' } });
  });

  it('a hint below the live limit (an upgrade not yet seen) still counts under the live plan', async () => {
    const db: any = setup('pro', 100);
    await expect(
      consumeOrderQuota(db, 'biz-1', {
        now: NOW,
        hint: HINT_100,
        timezone: null,
      }),
    ).resolves.toMatchObject({ used: 101 });
  });

  it('accepted bound: a stale hint ABOVE the live limit is trusted until it expires or billing invalidates it', async () => {
    // A downgrade to Free not yet seen by the cached access state: the fast
    // path counts past 100. The hint's validUntil and invalidateBusinessBilling
    // (every plan change) bound this, like the cached tier gate.
    const db: any = setup('free', 100);
    await expect(
      consumeOrderQuota(db, 'biz-1', {
        now: NOW,
        hint: { limit: -1, validUntil: null },
        timezone: null,
      }),
    ).resolves.toEqual({ used: 101, limit: -1 });
  });

  it('an expired hint is ignored: the live plan decides', async () => {
    const db: any = setup('free', 100);
    await expect(
      consumeOrderQuota(db, 'biz-1', {
        now: NOW,
        hint: { limit: -1, validUntil: new Date(NOW.getTime() - 1) },
        timezone: null,
      }),
    ).rejects.toMatchObject({ response: { code: 'PLAN_LIMIT_REACHED' } });
    expect(db.usageRecord.updateManyAndReturn).not.toHaveBeenCalled();
    expect(count(db)).toBe(100);
  });

  it('an unlimited hint counts with no cap in the WHERE', async () => {
    const db: any = setup('pro', 5000);
    await expect(
      consumeOrderQuota(db, 'biz-1', {
        now: NOW,
        hint: { limit: -1, validUntil: null },
        timezone: null,
      }),
    ).resolves.toEqual({ used: 5001, limit: -1 });
    expect(
      db.usageRecord.updateManyAndReturn.mock.calls[0][0].where,
    ).not.toHaveProperty('ordersCount');
  });

  it('allowOver (an offline sale) at the limit still counts and says over', async () => {
    const db: any = setup('free', 100);
    await expect(
      consumeOrderQuota(db, 'biz-1', {
        now: NOW,
        hint: HINT_100,
        timezone: null,
        allowOver: true,
      }),
    ).resolves.toEqual({ used: 101, limit: 100, over: true });
  });
});

describe('orderQuotaHintOf / usableOrderQuotaLimit', () => {
  const now = new Date('2026-10-20T10:00:00Z');
  const base = {
    limits: {
      ordersPerMonth: 300,
      teamMembers: 2,
      aiMessages: 0,
      devices: 1,
      campaignEmails: 0,
    },
    trialEndsAt: null,
    compUntil: null,
    pastDueEndsAt: null,
    periodEnd: null,
    pendingPlanEffectiveAt: null,
  };

  it('holds until the earliest future boundary of the entitlement', () => {
    const hint = orderQuotaHintOf(
      {
        ...base,
        trialEndsAt: new Date('2026-10-25T00:00:00Z'),
        periodEnd: new Date('2026-11-01T00:00:00Z'),
        compUntil: new Date('2026-10-01T00:00:00Z'), // past: ignored
      },
      now,
    );
    expect(hint).toEqual({
      limit: 300,
      validUntil: '2026-10-25T00:00:00.000Z',
    });
    expect(usableOrderQuotaLimit(hint, now)).toBe(300);
    expect(
      usableOrderQuotaLimit(hint, new Date('2026-10-25T00:00:00Z')),
    ).toBeNull();
  });

  it('no boundary: no expiry', () => {
    expect(orderQuotaHintOf(base, now)).toEqual({
      limit: 300,
      validUntil: null,
    });
  });

  it('rejects malformed hints', () => {
    expect(usableOrderQuotaLimit(null, now)).toBeNull();
    expect(
      usableOrderQuotaLimit({ limit: 1.5, validUntil: null }, now),
    ).toBeNull();
    expect(
      usableOrderQuotaLimit({ limit: -2, validUntil: null }, now),
    ).toBeNull();
    expect(
      usableOrderQuotaLimit({ limit: 10, validUntil: 'not a date' }, now),
    ).toBeNull();
  });
});
