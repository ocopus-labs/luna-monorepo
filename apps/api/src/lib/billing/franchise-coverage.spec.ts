/* eslint-disable @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-argument, @typescript-eslint/require-await, @typescript-eslint/no-unsafe-return -- hand-built Prisma mock */
import { featureGranted } from '@ocopus/domain';
import {
  coverageOf,
  franchiseCoverageRefusal,
  grantLapsedAt,
  outletCoverage,
  subscriptionLapsedAt,
  summarizeCoverage,
  type CoverageGrantRow,
} from './franchise-coverage';
import { resolveEntitlement, type PlanRef } from './entitlement';
import { DAY_MS } from './billing-config';

/**
 * RX-36 (franchise-plan §3): Enterprise coverage per outlet. Billing-adjacent:
 * this decides which outlets HQ reports and whether HQ may write.
 */
const NOW = new Date('2026-10-25T10:00:00Z');
const days = (n: number) => new Date(NOW.getTime() + n * DAY_MS);
const GRACE_MS = 7 * DAY_MS;

const plan = (slug: string) => ({
  id: `plan-${slug}`,
  slug,
  displayName: slug,
  maxTeamMembers: 5,
  maxOrdersPerMonth: -1,
  aiMessagesPerPeriod: 0,
  aiTrialMessages: 0,
  maxDevices: -1,
  campaignEmailsPerPeriod: 0,
});
const FREE: PlanRef = plan('free');

let seq = 0;
const sub = (over: Record<string, unknown> = {}) =>
  ({
    id: `sub-${++seq}`,
    businessId: 'b-1',
    status: 'active',
    source: 'razorpay',
    trialEnd: null,
    compUntil: null,
    pastDueEndsAt: null,
    cancelAtPeriodEnd: false,
    canceledAt: null,
    endedAt: null,
    currentPeriodStart: days(-10),
    currentPeriodEnd: days(20),
    dodoSubscriptionId: null,
    razorpaySubscriptionId: 'rzp_1',
    dodoCustomerId: null,
    billingUserId: 'u-1',
    pendingPlan: null,
    pendingPlanEffectiveAt: null,
    metadata: null,
    createdAt: days(-30),
    updatedAt: days(-10),
    plan: plan('enterprise'),
    ...over,
  }) as any;

const grant = (
  slug: string,
  over: Partial<CoverageGrantRow> = {},
): CoverageGrantRow => ({
  businessId: 'b-1',
  slug,
  expiresAt: days(90),
  endedAt: null,
  ...over,
});

type Case = [string, any[], CoverageGrantRow[], string, string | null];

const CASES: Case[] = [
  ['no row at all', [], [], 'uncovered', null],
  ['Enterprise, paid', [sub()], [], 'covered', 'plan'],
  [
    'Enterprise versioned plan slug',
    [sub({ plan: plan('enterprise-v3') })],
    [],
    'covered',
    'plan',
  ],
  ['Pro, paid', [sub({ plan: plan('pro') })], [], 'uncovered', null],
  [
    'Pro + a franchise comp grant',
    [sub({ plan: plan('pro') })],
    [grant('franchise')],
    'covered',
    'grant',
  ],
  [
    'Free + a tier:ENTERPRISE grant',
    [sub({ source: 'free', plan: plan('free'), razorpaySubscriptionId: null })],
    [grant('tier:ENTERPRISE')],
    'covered',
    'grant',
  ],
  [
    'design partner: tier:PRO comp only',
    [sub({ source: 'free', plan: plan('free'), razorpaySubscriptionId: null })],
    [grant('tier:PRO')],
    'uncovered',
    null,
  ],
  [
    'Enterprise admin comp running',
    [
      sub({
        source: 'admin',
        compUntil: days(30),
        razorpaySubscriptionId: null,
      }),
    ],
    [],
    'covered',
    'plan',
  ],
  [
    'Enterprise trial running',
    [
      sub({
        status: 'trialing',
        source: 'trial',
        trialEnd: days(5),
        razorpaySubscriptionId: null,
      }),
    ],
    [],
    'covered',
    'plan',
  ],
  [
    'Enterprise past due inside its grace',
    [sub({ status: 'past_due', pastDueEndsAt: days(3) })],
    [],
    'covered',
    'plan',
  ],
  [
    'Enterprise cancelled by the gateway, still inside the paid period',
    [
      sub({
        status: 'canceled',
        currentPeriodEnd: days(4),
        canceledAt: days(-1),
      }),
    ],
    [],
    'covered',
    'plan',
  ],
  [
    'Enterprise comp ended 3 days ago: read-only grace',
    [
      sub({
        source: 'comp',
        compUntil: days(-3),
        razorpaySubscriptionId: null,
      }),
    ],
    [],
    'grace',
    null,
  ],
  [
    'Enterprise comp ended 10 days ago: uncovered',
    [
      sub({
        source: 'comp',
        compUntil: days(-10),
        razorpaySubscriptionId: null,
      }),
    ],
    [],
    'uncovered',
    null,
  ],
  [
    'Enterprise row closed by a downgrade to Pro 2 days ago',
    [
      sub({ status: 'expired', endedAt: days(-2), createdAt: days(-60) }),
      sub({ plan: plan('pro'), createdAt: days(-2) }),
    ],
    [],
    'grace',
    null,
  ],
  [
    'franchise grant expired 2 days ago',
    [],
    [grant('franchise', { expiresAt: days(-2) })],
    'grace',
    null,
  ],
  [
    'franchise grant revoked yesterday (before its end)',
    [],
    [grant('franchise', { expiresAt: days(60), endedAt: days(-1) })],
    'grace',
    null,
  ],
  [
    'a lapsed Pro grant never opens a franchise grace',
    [],
    [grant('tier:PRO', { expiresAt: days(-1) })],
    'uncovered',
    null,
  ],
  [
    'Enterprise on hold (lapsed at its last update)',
    [sub({ status: 'on_hold', updatedAt: days(-1) })],
    [],
    'grace',
    null,
  ],
];

describe('coverageOf: every way an outlet is (not) covered', () => {
  it.each(CASES)('%s', (_name, subs, grants, state, via) => {
    const c = coverageOf('b-1', subs, grants, FREE, NOW, GRACE_MS);
    expect(c.state).toBe(state);
    expect(c.via).toBe(via);
    if (state === 'grace') {
      expect(c.graceUntil?.getTime()).toBeGreaterThan(NOW.getTime());
    } else {
      expect(c.graceUntil).toBeNull();
    }
  });

  it('grace runs exactly BILLING_FEATURE_GRACE_DAYS from the lapse', () => {
    const c = coverageOf(
      'b-1',
      [
        sub({
          source: 'comp',
          compUntil: days(-3),
          razorpaySubscriptionId: null,
        }),
      ],
      [],
      FREE,
      NOW,
      GRACE_MS,
    );
    expect(c.graceUntil).toEqual(days(4));
  });

  it('a zero-day grace means a lapse is uncovered at once', () => {
    const c = coverageOf(
      'b-1',
      [],
      [grant('franchise', { expiresAt: days(-0.01) })],
      FREE,
      NOW,
      0,
    );
    expect(c.state).toBe('uncovered');
  });

  it('a lapse in the future is not a lapse (covered rows win anyway)', () => {
    const c = coverageOf(
      'b-1',
      [],
      [grant('franchise', { expiresAt: days(1) })],
      FREE,
      NOW,
      GRACE_MS,
    );
    expect(c.state).toBe('covered');
  });
});

/**
 * Parity: "covered" is exactly `featureGranted(tier, 'franchise', …)` over
 * the entitlement the one resolver gives for the same rows.
 */
describe('coverage agrees with resolveEntitlement', () => {
  const resolverDb = (subs: any[], grants: CoverageGrantRow[]) => ({
    subscription: {
      findMany: jest.fn(async () =>
        subs
          .filter(
            (r) =>
              ['trialing', 'active', 'past_due', 'on_hold'].includes(
                r.status,
              ) ||
              (r.status === 'canceled' &&
                ['dodo', 'razorpay'].includes(r.source) &&
                r.currentPeriodEnd > NOW),
          )
          .sort((a, b) => b.createdAt - a.createdAt)
          .slice(0, 2),
      ),
    },
    subscriptionPlan: {
      findUnique: jest.fn(async () => FREE),
      findFirst: jest.fn(async () => plan('enterprise')),
    },
    businessFeatureGrant: {
      findMany: jest.fn(async () =>
        grants.filter((g) => !g.endedAt && (!g.expiresAt || g.expiresAt > NOW)),
      ),
    },
  });

  it.each(CASES)('%s', async (_name, subs, grants) => {
    const ent = await resolveEntitlement(
      resolverDb(subs, grants) as any,
      'b-1',
      NOW,
    );
    const c = coverageOf('b-1', subs, grants, FREE, NOW, GRACE_MS);
    expect(c.state === 'covered').toBe(
      featureGranted(ent.tier, 'franchise', undefined, ent.grants),
    );
  });
});

describe('lapse instants', () => {
  it('endedAt wins over the row kind', () => {
    expect(
      subscriptionLapsedAt(
        sub({ source: 'comp', compUntil: days(5), endedAt: days(-1) }),
      ),
    ).toEqual(days(-1));
  });
  it('a grant revoked before its end lapses at the revoke', () => {
    expect(grantLapsedAt({ expiresAt: days(10), endedAt: days(-2) })).toEqual(
      days(-2),
    );
    expect(grantLapsedAt({ expiresAt: days(-3), endedAt: days(-1) })).toEqual(
      days(-3),
    );
    expect(grantLapsedAt({ expiresAt: null, endedAt: null })).toBeNull();
  });
});

describe('outletCoverage (batched reads)', () => {
  const db = (subs: any[], grants: CoverageGrantRow[]) => ({
    subscription: { findMany: jest.fn(async () => subs) },
    subscriptionPlan: { findUnique: jest.fn(async () => FREE) },
    businessFeatureGrant: { findMany: jest.fn(async () => grants) },
  });

  it('answers every id from three reads, each scoped to those ids', async () => {
    const prisma = db(
      [
        sub({ businessId: 'b-1' }),
        sub({ businessId: 'b-2', plan: plan('pro') }),
      ],
      [grant('franchise', { businessId: 'b-3' })],
    );
    const out = await outletCoverage(
      prisma as any,
      ['b-1', 'b-2', 'b-3', 'b-1'],
      NOW,
      7,
    );
    expect([...out.keys()]).toEqual(['b-1', 'b-2', 'b-3']);
    expect(out.get('b-1')?.state).toBe('covered');
    expect(out.get('b-2')?.state).toBe('uncovered');
    expect(out.get('b-3')).toMatchObject({ state: 'covered', via: 'grant' });
    expect(prisma.subscription.findMany).toHaveBeenCalledTimes(1);
    expect(prisma.businessFeatureGrant.findMany).toHaveBeenCalledTimes(1);
    const subWhere = (prisma.subscription.findMany.mock.calls[0] as any)[0]
      .where;
    expect(subWhere.businessId).toEqual({ in: ['b-1', 'b-2', 'b-3'] });
    const grantWhere = (
      prisma.businessFeatureGrant.findMany.mock.calls[0] as any
    )[0].where;
    expect(grantWhere.businessId).toEqual({ in: ['b-1', 'b-2', 'b-3'] });
  });

  it('a row of another business never covers this one', async () => {
    const prisma = db([sub({ businessId: 'b-other' })], []);
    const out = await outletCoverage(prisma as any, ['b-1'], NOW, 7);
    expect(out.get('b-1')?.state).toBe('uncovered');
  });

  it('no ids: no queries', async () => {
    const prisma = db([], []);
    expect((await outletCoverage(prisma as any, [], NOW, 7)).size).toBe(0);
    expect(prisma.subscription.findMany).not.toHaveBeenCalled();
  });
});

describe('summary and refusal', () => {
  it('writable only with a covered outlet; grace is read-only', () => {
    expect(
      summarizeCoverage([{ state: 'grace' }, { state: 'uncovered' }]),
    ).toEqual({
      covered: 0,
      grace: 1,
      uncovered: 1,
      writable: false,
    });
    expect(summarizeCoverage([{ state: 'covered' }]).writable).toBe(true);
    expect(summarizeCoverage([]).writable).toBe(false);
  });

  it('403 FEATURE_NOT_IN_PLAN names each outlet with ids and names only', () => {
    const err = franchiseCoverageRefusal([
      {
        businessId: 'b-1',
        name: 'Andheri',
        state: 'grace',
        graceUntil: days(2),
      },
      { businessId: 'b-2', name: 'Bandra', state: 'uncovered' },
    ]);
    expect(err.getStatus()).toBe(403);
    expect(err.getResponse()).toMatchObject({
      code: 'FEATURE_NOT_IN_PLAN',
      details: {
        feature: 'franchise',
        requiredTier: 'ENTERPRISE',
        outlets: [
          {
            businessId: 'b-1',
            name: 'Andheri',
            coverage: 'grace',
            graceUntil: days(2).toISOString(),
          },
          {
            businessId: 'b-2',
            name: 'Bandra',
            coverage: 'uncovered',
            graceUntil: null,
          },
        ],
      },
    });
  });
});
