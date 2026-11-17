/* eslint-disable @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-argument, @typescript-eslint/require-await, @typescript-eslint/no-unsafe-return -- hand-built Prisma mock */
import { featureGranted } from '@ocopus/domain';
import {
  companyOutletIds,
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
    const c = coverageOf(
      { businessId: 'b-1' },
      { subscriptions: subs, grantRows: grants },
      FREE,
      { now: NOW, graceMs: GRACE_MS },
    );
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
      { businessId: 'b-1' },
      {
        subscriptions: [
          sub({
            source: 'comp',
            compUntil: days(-3),
            razorpaySubscriptionId: null,
          }),
        ],
        grantRows: [],
      },
      FREE,
      { now: NOW, graceMs: GRACE_MS },
    );
    expect(c.graceUntil).toEqual(days(4));
  });

  it('a zero-day grace means a lapse is uncovered at once', () => {
    const c = coverageOf(
      { businessId: 'b-1' },
      {
        subscriptions: [],
        grantRows: [grant('franchise', { expiresAt: days(-0.01) })],
      },
      FREE,
      { now: NOW, graceMs: 0 },
    );
    expect(c.state).toBe('uncovered');
  });

  it('a lapse in the future is not a lapse (covered rows win anyway)', () => {
    const c = coverageOf(
      { businessId: 'b-1' },
      {
        subscriptions: [],
        grantRows: [grant('franchise', { expiresAt: days(1) })],
      },
      FREE,
      { now: NOW, graceMs: GRACE_MS },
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
    const c = coverageOf(
      { businessId: 'b-1' },
      { subscriptions: subs, grantRows: grants },
      FREE,
      { now: NOW, graceMs: GRACE_MS },
    );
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

/** Business rows and brand owners for `companyOutletIds`. */
interface OutletRow {
  id: string;
  ownerId: string;
  franchiseId: string | null;
  franchiseRelation: string | null;
}
/** A brand and its founder (`franchises.owner_id`, the ML-1 rule). */
interface BrandRow {
  id: string;
  ownerId: string;
}

/** A Prisma stub that honours the `where` of the two ownership reads. */
const ownershipDb = (outlets: OutletRow[] = [], brands: BrandRow[] = []) => ({
  business: {
    findMany: jest.fn(async ({ where }: any) =>
      outlets.filter((o) => where.id.in.includes(o.id)),
    ),
  },
  franchise: {
    findMany: jest.fn(async ({ where }: any) =>
      brands.filter((b) => where.id.in.includes(b.id)),
    ),
  },
});

describe('outletCoverage (batched reads)', () => {
  const db = (
    subs: any[],
    grants: CoverageGrantRow[],
    outlets: OutletRow[] = [],
    brands: BrandRow[] = [],
  ) => ({
    subscription: { findMany: jest.fn(async () => subs) },
    subscriptionPlan: { findUnique: jest.fn(async () => FREE) },
    businessFeatureGrant: { findMany: jest.fn(async () => grants) },
    ...ownershipDb(outlets, brands),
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
    expect(prisma.business.findMany).not.toHaveBeenCalled();
  });

  // Pricing v4 (DECISIONS #7): one owner's company on Growth, a franchisee
  // on Growth beside it, and a company outlet whose owner left the brand.
  const growth = (businessId: string) =>
    sub({ businessId, plan: plan('growth') });
  const brandOutlets: OutletRow[] = [
    {
      id: 'own-1',
      ownerId: 'u-owner',
      franchiseId: 'f-1',
      franchiseRelation: 'company',
    },
    {
      id: 'legacy',
      ownerId: 'u-owner',
      franchiseId: 'f-1',
      franchiseRelation: null,
    },
    {
      id: 'fz-1',
      ownerId: 'u-franchisee',
      franchiseId: 'f-1',
      franchiseRelation: 'franchisee',
    },
    {
      id: 'gone',
      ownerId: 'u-left',
      franchiseId: 'f-1',
      franchiseRelation: 'company',
    },
  ];
  const brandOwners: BrandRow[] = [
    { id: 'f-1', ownerId: 'u-owner' },
    // The franchisee founded another brand: that never makes its outlet in
    // f-1 a company outlet.
    { id: 'f-2', ownerId: 'u-franchisee' },
  ];

  it('a same-owner company outlet on Growth is covered (scope company)', async () => {
    const ids = ['own-1', 'legacy'];
    const prisma = db(ids.map(growth), [], brandOutlets, brandOwners);
    const out = await outletCoverage(prisma as any, ids, NOW, 7);
    for (const id of ids) {
      expect(out.get(id)).toMatchObject({
        state: 'covered',
        via: 'plan',
        scope: 'company',
      });
    }
  });

  it('a franchisee outlet on Growth or Pro is NOT covered: franchise networks stay Enterprise', async () => {
    const prisma = db(
      [growth('fz-1'), sub({ businessId: 'fz-2', plan: plan('pro') })],
      [],
      [
        ...brandOutlets,
        {
          id: 'fz-2',
          ownerId: 'u-franchisee',
          franchiseId: 'f-1',
          franchiseRelation: 'franchisee',
        },
      ],
      brandOwners,
    );
    const out = await outletCoverage(prisma as any, ['fz-1', 'fz-2'], NOW, 7);
    expect(out.get('fz-1')?.state).toBe('uncovered');
    expect(out.get('fz-2')?.state).toBe('uncovered');
  });

  it('a franchisee outlet on Enterprise is covered (scope franchise)', async () => {
    const prisma = db(
      [sub({ businessId: 'fz-1' })],
      [],
      brandOutlets,
      brandOwners,
    );
    const out = await outletCoverage(prisma as any, ['fz-1'], NOW, 7);
    expect(out.get('fz-1')).toMatchObject({
      state: 'covered',
      scope: 'franchise',
    });
  });

  it('M1: a co-owner (not the founder) with a company-relation outlet is priced as a franchise outlet', async () => {
    const prisma = db(
      [growth('co')],
      [],
      [
        {
          id: 'co',
          ownerId: 'u-coowner',
          franchiseId: 'f-1',
          franchiseRelation: 'company',
        },
      ],
      brandOwners,
    );
    const out = await outletCoverage(prisma as any, ['co'], NOW, 7);
    expect(out.get('co')).toMatchObject({ state: 'uncovered', company: false });
  });

  it('a company-relation outlet owned by someone other than the founder is not a company outlet', async () => {
    const prisma = db([growth('gone')], [], brandOutlets, brandOwners);
    const out = await outletCoverage(prisma as any, ['gone'], NOW, 7);
    expect(out.get('gone')?.state).toBe('uncovered');
  });

  it("L5: a business in no brand is its owner's own: Growth covers it (transfers between one owner's outlets)", async () => {
    const prisma = db(
      [growth('solo')],
      [],
      [
        {
          id: 'solo',
          ownerId: 'u-owner',
          franchiseId: null,
          franchiseRelation: null,
        },
      ],
      brandOwners,
    );
    const out = await outletCoverage(prisma as any, ['solo'], NOW, 7);
    expect(out.get('solo')).toMatchObject({
      state: 'covered',
      scope: 'company',
    });
  });

  it('a Free company outlet with a tier:PRO comp (a design partner) is covered', async () => {
    const prisma = db(
      [],
      [grant('tier:PRO', { businessId: 'own-1' })],
      brandOutlets,
      brandOwners,
    );
    const out = await outletCoverage(prisma as any, ['own-1'], NOW, 7);
    expect(out.get('own-1')).toMatchObject({
      state: 'covered',
      via: 'grant',
      scope: 'company',
    });
  });

  it('an outlet joining as company is checked against the brand it joins', async () => {
    const solo: OutletRow = {
      id: 'solo',
      ownerId: 'u-owner',
      franchiseId: null,
      franchiseRelation: null,
    };
    const prisma = db([growth('solo')], [], [solo], brandOwners);
    const joined = await outletCoverage(prisma as any, ['solo'], NOW, 7, {
      joining: { businessId: 'solo', franchiseId: 'f-1' },
    });
    expect(joined.get('solo')).toMatchObject({
      state: 'covered',
      scope: 'company',
    });
    // Joining a brand its owner does not own: not a company outlet.
    const other = await outletCoverage(prisma as any, ['solo'], NOW, 7, {
      joining: { businessId: 'solo', franchiseId: 'f-2' },
    });
    expect(other.get('solo')?.state).toBe('uncovered');
  });
});

describe('company coverage grace (pure)', () => {
  it('a company outlet whose Growth comp ended 2 days ago is in read-only grace; a franchisee one is not', () => {
    const lapsed = sub({
      businessId: 'own-1',
      plan: plan('growth'),
      status: 'canceled',
      source: 'comp',
      compUntil: days(-2),
      endedAt: days(-2),
      razorpaySubscriptionId: null,
    });
    expect(
      coverageOf(
        { businessId: 'own-1', company: true },
        { subscriptions: [lapsed], grantRows: [] },
        FREE,
        { now: NOW, graceMs: GRACE_MS },
      ).state,
    ).toBe('grace');
    expect(
      coverageOf(
        { businessId: 'own-1', company: false },
        { subscriptions: [lapsed], grantRows: [] },
        FREE,
        { now: NOW, graceMs: GRACE_MS },
      ).state,
    ).toBe('uncovered');
  });

  it('an ended company grant opens grace only for a company outlet', () => {
    const ended = grant('company', { endedAt: days(-1) });
    expect(
      coverageOf(
        { businessId: 'b-1', company: true },
        { subscriptions: [], grantRows: [ended] },
        FREE,
        { now: NOW, graceMs: GRACE_MS },
      ).state,
    ).toBe('grace');
    expect(
      coverageOf(
        { businessId: 'b-1', company: false },
        { subscriptions: [], grantRows: [ended] },
        FREE,
        { now: NOW, graceMs: GRACE_MS },
      ).state,
    ).toBe('uncovered');
  });
});

describe('companyOutletIds', () => {
  it('reads relation and ownership from the database, scoped to the ids passed', async () => {
    const prisma = ownershipDb(
      [
        {
          id: 'a',
          ownerId: 'u-1',
          franchiseId: 'f-1',
          franchiseRelation: 'company',
        },
        {
          id: 'b',
          ownerId: 'u-2',
          franchiseId: 'f-1',
          franchiseRelation: 'franchisee',
        },
      ],
      [{ id: 'f-1', ownerId: 'u-1' }],
    );
    expect([...(await companyOutletIds(prisma as any, ['a', 'b']))]).toEqual([
      'a',
    ]);
    const where = (prisma.business.findMany.mock.calls[0] as any)[0].where;
    expect(where).toEqual({ id: { in: ['a', 'b'] } });
  });

  it('only the founder: a co-owner or anyone else with a company outlet is not one', async () => {
    const prisma = ownershipDb(
      [
        {
          id: 'a',
          ownerId: 'u-coowner',
          franchiseId: 'f-1',
          franchiseRelation: 'company',
        },
        {
          id: 'f',
          ownerId: 'u-founder',
          franchiseId: 'f-1',
          franchiseRelation: 'franchisee',
        },
      ],
      [{ id: 'f-1', ownerId: 'u-founder' }],
    );
    // Even the founder's franchisee-relation outlet stays a franchisee.
    expect((await companyOutletIds(prisma as any, ['a', 'f'])).size).toBe(0);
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
      // Pricing v4: an HQ write needs a company outlet on Growth or above.
      details: {
        feature: 'company',
        requiredTier: 'GROWTH',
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

describe('franchise-network refusal', () => {
  it('names the franchise feature and Enterprise', () => {
    const err = franchiseCoverageRefusal(
      [{ businessId: 'b-1', state: 'uncovered' }],
      { network: true },
    );
    expect(err.getResponse()).toMatchObject({
      code: 'FEATURE_NOT_IN_PLAN',
      details: { feature: 'franchise', requiredTier: 'ENTERPRISE' },
    });
  });
});
