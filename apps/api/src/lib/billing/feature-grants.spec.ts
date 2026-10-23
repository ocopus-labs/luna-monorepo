import { Prisma } from '@prisma/client';
import { featureGranted } from '@ocopus/domain';
import {
  applyGrants,
  entitlementFromRow,
  FALLBACK_FREE_PLAN_REF,
  resolveEntitlement,
  toPlanRef,
} from './entitlement';
import {
  liveGrantsOf,
  liveGrantWhere,
  loadEndingGrants,
  loadLiveGrants,
} from './feature-grants';
import { orderQuotaHintOf } from './order-quota';

/**
 * Pricing v3 §2.2: per-business grants on top of the subscription. A
 * feature grant rides along in `grants`; a `tier:` grant raises the tier and
 * lends that tier's plan limits. Money path: these decide bill limits.
 */
const NOW = new Date('2026-10-23T10:00:00Z');
const IN_6_MONTHS = new Date('2027-04-23T10:00:00Z');
const NEXT_WEEK = new Date('2026-10-30T10:00:00Z');

const planRow = (slug: string, over: Record<string, unknown> = {}) => ({
  id: `plan-${slug}`,
  slug,
  name: slug.toUpperCase(),
  displayName: slug[0].toUpperCase() + slug.slice(1),
  priceMonthly: new Prisma.Decimal(0),
  maxTeamMembers: slug === 'free' ? 2 : -1,
  maxOrdersPerMonth: slug === 'free' ? 300 : -1,
  maxDevices: slug === 'free' ? 1 : slug === 'starter' ? 3 : -1,
  campaignEmailsPerPeriod: slug === 'pro' ? 2000 : 0,
  aiMessagesPerPeriod: slug === 'pro' ? 1000 : slug === 'growth' ? 50 : 0,
  aiTrialMessages: slug === 'pro' ? 150 : 0,
  status: 'active',
  isPublic: true,
  version: 1,
  ...over,
});

function prismaWith(opts: {
  subscriptionPlan?: ReturnType<typeof planRow> | null;
  grants?: { slug: string; expiresAt: Date | null }[];
  tierPlan?: ReturnType<typeof planRow> | null;
}) {
  return {
    subscription: {
      findMany: jest.fn().mockResolvedValue(
        opts.subscriptionPlan
          ? [
              {
                id: 's-1',
                restaurantId: 'biz-1',
                status: 'active',
                source: opts.subscriptionPlan.slug === 'free' ? 'free' : 'razorpay',
                razorpaySubscriptionId:
                  opts.subscriptionPlan.slug === 'free' ? null : 'sub_r1',
                dodoSubscriptionId: null,
                cancelAtPeriodEnd: false,
                currentPeriodEnd: IN_6_MONTHS,
                plan: opts.subscriptionPlan,
                pendingPlan: null,
              },
            ]
          : [],
      ),
    },
    subscriptionPlan: {
      findUnique: jest.fn().mockResolvedValue(planRow('free')),
      findFirst: jest.fn().mockResolvedValue(opts.tierPlan ?? null),
    },
    businessFeatureGrant: {
      findMany: jest.fn().mockResolvedValue(opts.grants ?? []),
    },
  };
}

describe('liveGrantsOf / liveGrantWhere', () => {
  it('dedupes and sorts slugs and finds the earliest end', () => {
    const g = liveGrantsOf([
      { slug: 'tier:PRO', expiresAt: IN_6_MONTHS },
      { slug: 'attendance', expiresAt: NEXT_WEEK },
      { slug: 'attendance', expiresAt: null },
    ]);
    expect(g.slugs).toEqual(['attendance', 'tier:PRO']);
    expect(g.validUntil).toEqual(NEXT_WEEK);
    expect(liveGrantsOf([{ slug: 'lan-hub', expiresAt: null }]).validUntil).toBeNull();
  });

  it('a live grant is not ended and not past its end, in this business only', () => {
    expect(liveGrantWhere('biz-1', NOW)).toEqual({
      restaurantId: 'biz-1',
      endedAt: null,
      OR: [{ expiresAt: null }, { expiresAt: { gt: NOW } }],
    });
  });

  it('a client without the table has no grants', async () => {
    await expect(loadLiveGrants({}, 'biz-1', NOW)).resolves.toEqual({
      slugs: [],
      validUntil: null,
    });
  });
});

describe('applyGrants', () => {
  const free = entitlementFromRow('biz-1', null, toPlanRef(planRow('free')), NOW);

  it('feature grants ride along without moving the tier or limits', () => {
    const e = applyGrants(free, { slugs: ['attendance'], validUntil: NEXT_WEEK }, null);
    expect(e.tier).toBe('FREE');
    expect(e.grants).toEqual(['attendance']);
    expect(e.grantedTier).toBeNull();
    expect(e.grantsValidUntil).toEqual(NEXT_WEEK);
    expect(e.limits.ordersPerMonth).toBe(300);
    expect(featureGranted(e.tier, 'attendance', [], e.grants)).toBe(true);
  });

  it('a tier:PRO grant raises Free to Pro with Pro limits; the billed plan stays Free', () => {
    const e = applyGrants(
      free,
      { slugs: ['tier:PRO'], validUntil: IN_6_MONTHS },
      toPlanRef(planRow('pro')),
    );
    expect(e.tier).toBe('PRO');
    expect(e.grantedTier).toBe('PRO');
    expect(e.plan.slug).toBe('pro');
    expect(e.rowPlan.slug).toBe('free');
    expect(e.entitled).toBe('free');
    expect(e.limits).toEqual({
      teamMembers: -1,
      ordersPerMonth: -1,
      aiMessages: 1000,
      devices: -1,
      campaignEmails: 2000,
    });
  });

  it('never lowers: a tier:GROWTH grant on Pro changes nothing', () => {
    const pro = entitlementFromRow(
      'biz-1',
      {
        id: 's-1',
        status: 'active',
        source: 'razorpay',
        razorpaySubscriptionId: 'sub_r1',
        currentPeriodEnd: IN_6_MONTHS,
        cancelAtPeriodEnd: false,
        plan: planRow('pro'),
      } as never,
      toPlanRef(planRow('free')),
      NOW,
    );
    const e = applyGrants(pro, { slugs: ['tier:GROWTH'], validUntil: null }, null);
    expect(e.tier).toBe('PRO');
    expect(e.grantedTier).toBeNull();
    expect(e.plan.slug).toBe('pro');
  });

  it('without the tier plan row only the tier moves (limits stay)', () => {
    const e = applyGrants(free, { slugs: ['tier:STARTER'], validUntil: null }, null);
    expect(e.tier).toBe('STARTER');
    expect(e.limits.ordersPerMonth).toBe(300);
  });
});

describe('resolveEntitlement with grants', () => {
  it('reads only this business\'s live grants', async () => {
    const prisma = prismaWith({ subscriptionPlan: planRow('free') });
    await resolveEntitlement(prisma as never, 'biz-1', NOW);
    expect(prisma.businessFeatureGrant.findMany).toHaveBeenCalledWith({
      where: liveGrantWhere('biz-1', NOW),
      select: { slug: true, expiresAt: true },
    });
    expect(prisma.subscriptionPlan.findFirst).not.toHaveBeenCalled();
  });

  it('a live tier:PRO comp on a Free business answers Pro with Pro limits', async () => {
    const prisma = prismaWith({
      subscriptionPlan: planRow('free'),
      grants: [{ slug: 'tier:PRO', expiresAt: IN_6_MONTHS }],
      tierPlan: planRow('pro'),
    });
    const e = await resolveEntitlement(prisma as never, 'biz-1', NOW);
    expect(e.tier).toBe('PRO');
    expect(e.limits.ordersPerMonth).toBe(-1);
    expect(e.limits.devices).toBe(-1);
    expect(e.grantsValidUntil).toEqual(IN_6_MONTHS);
    // The family's active plan, the public version first.
    expect(prisma.subscriptionPlan.findFirst).toHaveBeenCalledWith({
      where: {
        status: 'active',
        OR: [{ slug: 'pro' }, { slug: { startsWith: 'pro-v' } }],
      },
      orderBy: [{ isPublic: 'desc' }, { version: 'desc' }],
    });
  });

  it('a paid Pro business with a tier:PRO grant skips the plan lookup', async () => {
    const prisma = prismaWith({
      subscriptionPlan: planRow('pro'),
      grants: [{ slug: 'tier:PRO', expiresAt: IN_6_MONTHS }],
    });
    const e = await resolveEntitlement(prisma as never, 'biz-1', NOW);
    expect(e.tier).toBe('PRO');
    expect(e.grantedTier).toBeNull();
    expect(prisma.subscriptionPlan.findFirst).not.toHaveBeenCalled();
  });

  it('no Free plan row and no grants keeps the built-in device limit of 1', async () => {
    expect(FALLBACK_FREE_PLAN_REF.maxDevices).toBe(1);
    const e = entitlementFromRow('biz-1', null, FALLBACK_FREE_PLAN_REF, NOW);
    expect(e.limits.devices).toBe(1);
    expect(e.limits.campaignEmails).toBe(0);
  });

  it('the order-quota hint expires when a grant ends (the comp running out)', () => {
    const free = entitlementFromRow('biz-1', null, toPlanRef(planRow('free')), NOW);
    const e = applyGrants(
      free,
      { slugs: ['tier:PRO'], validUntil: IN_6_MONTHS },
      toPlanRef(planRow('pro')),
    );
    expect(orderQuotaHintOf(e, NOW)).toEqual({
      limit: -1,
      validUntil: IN_6_MONTHS.toISOString(),
    });
  });
});

describe('loadEndingGrants (pricing v3 P3 notice)', () => {
  it('reads only this business’s live grandfather / comp grants that end', async () => {
    const now = new Date('2026-10-24T00:00:00Z');
    const end = new Date('2027-01-22T00:00:00Z');
    const created = new Date('2026-10-23T00:00:00Z');
    const findMany = jest.fn().mockResolvedValue([
      {
        slug: 'reviews',
        source: 'grandfather',
        expiresAt: end,
        createdAt: created,
      },
      { slug: 'odd', source: 'comp', expiresAt: null, createdAt: created },
    ]);
    const out = await loadEndingGrants(
      { businessFeatureGrant: { findMany } } as never,
      'biz-1',
      now,
    );
    expect(out).toEqual([
      {
        slug: 'reviews',
        source: 'grandfather',
        expiresAt: end,
        createdAt: created,
      },
    ]);
    expect(findMany.mock.calls[0][0].where).toEqual({
      restaurantId: 'biz-1',
      endedAt: null,
      source: { in: ['grandfather', 'comp'] },
      expiresAt: { gt: now },
    });
  });

  it('no business id or no table: nothing (never an unscoped read)', async () => {
    const findMany = jest.fn();
    expect(
      await loadEndingGrants(
        { businessFeatureGrant: { findMany } } as never,
        '',
        new Date(),
      ),
    ).toEqual([]);
    expect(await loadEndingGrants({}, 'biz-1', new Date())).toEqual([]);
    expect(findMany).not.toHaveBeenCalled();
  });
});
