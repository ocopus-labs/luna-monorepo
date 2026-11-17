/* eslint-disable @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-argument, @typescript-eslint/require-await, @typescript-eslint/no-unsafe-return -- hand-built Prisma mock */
jest.mock('@thallesp/nestjs-better-auth', () => {
  const noopDecorator = () => () => undefined;
  return {
    AllowAnonymous: noopDecorator,
    OptionalAuth: noopDecorator,
    Session: noopDecorator,
    Roles: noopDecorator,
    AuthGuard: class {},
    AuthService: class {},
    AuthModule: class {},
  };
});

jest.mock('better-auth/node', () => ({
  fromNodeHeaders: () => new Headers(),
  toNodeHandler: () => () => undefined,
}));

jest.mock('src/lib/reporting', () => {
  const actual: Record<string, unknown> =
    jest.requireActual('src/lib/reporting');
  return { ...actual, rollupPlan: jest.fn(), rolledSalesFigures: jest.fn() };
});

import { FranchiseService } from './franchise.service';
import { BrandCatalogService } from './brand-catalog.service';
import { OutletLifecycleService } from './outlet-lifecycle.service';
import { rollupPlan, rolledSalesFigures } from 'src/lib/reporting';
import { DAY_MS } from 'src/lib/billing';

/**
 * RX-36 (franchise-plan F4, §3): Enterprise coverage per outlet, with the
 * real coverage rules over hand-built subscription and grant rows.
 *
 * - HQ reports covered outlets and those in their read-only grace; the
 *   others are listed as "Not on Enterprise" with no figures.
 * - HQ writes need a covered outlet (grace doesn't count): 403
 *   FEATURE_NOT_IN_PLAN with `details.outlets`.
 * - The exits (remove an outlet or a member, delete, suspend) never are.
 */

const NOW = new Date('2026-10-25T06:30:00Z');
const days = (n: number) => new Date(NOW.getTime() + n * DAY_MS);

// The fixtures are dated around NOW (Bandra's grace ends 5 days after it), and
// some service paths read the clock themselves (`getBusinesses`, the write
// gate inside `update`), so the whole file runs at NOW. Only `Date` is faked:
// timers and microtasks stay real.
beforeAll(() => {
  jest.useFakeTimers({
    now: NOW,
    doNotFake: [
      'hrtime',
      'nextTick',
      'performance',
      'queueMicrotask',
      'requestAnimationFrame',
      'cancelAnimationFrame',
      'requestIdleCallback',
      'cancelIdleCallback',
      'setImmediate',
      'clearImmediate',
      'setInterval',
      'clearInterval',
      'setTimeout',
      'clearTimeout',
    ],
  });
});
afterAll(() => jest.useRealTimers());
const FOUNDER = 'u-founder';
const VIEWER = 'u-viewer';
const F = 'f-1';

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

let seq = 0;
const sub = (businessId: string, over: Record<string, unknown> = {}) => ({
  id: `sub-${++seq}`,
  businessId,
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
  razorpaySubscriptionId: 'rzp',
  dodoCustomerId: null,
  billingUserId: 'u-x',
  pendingPlan: null,
  pendingPlanEffectiveAt: null,
  metadata: null,
  createdAt: days(-30),
  updatedAt: days(-10),
  plan: plan('enterprise'),
  ...over,
});

/** Andheri on Enterprise, Bandra's comp ended 2 days ago, Colaba on Pro. */
const OUTLETS = [
  { id: 'b-ent', name: 'Andheri' },
  { id: 'b-grace', name: 'Bandra' },
  { id: 'b-pro', name: 'Colaba' },
];
const SUBS = [
  sub('b-ent'),
  sub('b-grace', {
    source: 'comp',
    compUntil: days(-2),
    razorpaySubscriptionId: null,
  }),
  sub('b-pro', { plan: plan('pro') }),
];

function makeService(
  opts: {
    outlets?: Array<{
      id: string;
      name: string;
      status?: string;
      ownerId?: string;
      franchiseRelation?: string;
    }>;
    subs?: any[];
    grants?: any[];
    multiLocation?: boolean;
  } = {},
) {
  const outlets = (opts.outlets ?? OUTLETS).map((o) => ({
    franchiseId: F,
    status: 'active',
    slug: o.id,
    currency: 'INR',
    timezone: 'Asia/Kolkata',
    franchiseRelation: 'company',
    hqAccess: 'manager',
    franchiseJoinedAt: days(-100),
    // Pricing v4: owned by someone who isn't a brand owner unless a case
    // says so, so these are not same-owner company outlets and only
    // Enterprise covers them (the RX-36 rules these cases pin).
    ownerId: 'u-elsewhere',
    ...o,
  }));
  const subs = opts.subs ?? SUBS;
  const grants = opts.grants ?? [];
  const members = [
    { id: 'fu-1', userId: FOUNDER, role: 'franchise_owner', status: 'active' },
    { id: 'fu-2', userId: VIEWER, role: 'viewer', status: 'active' },
  ];
  const inFranchise = (where: any) =>
    outlets.filter(
      (b) =>
        (!where.franchiseId || b.franchiseId === where.franchiseId) &&
        (where.status === 'active'
          ? b.status === 'active'
          : where.status?.not
            ? b.status !== where.status.not
            : true) &&
        (!where.id?.in || where.id.in.includes(b.id)),
    );
  const prisma: any = {
    franchise: {
      findUnique: jest.fn(async () => ({
        id: F,
        ownerId: FOUNDER,
        status: 'active',
      })),
      // Pricing v4 `companyOutletIds`: the founder of each brand asked.
      findMany: jest.fn(async ({ where }: any) =>
        where.id.in.includes(F) ? [{ id: F, ownerId: FOUNDER }] : [],
      ),
      update: jest.fn(async ({ data }: any) => ({ id: F, ...data })),
    },
    franchiseUser: {
      findFirst: jest.fn(
        async ({ where }: any) =>
          members.find((m) => m.userId === where.userId) ?? null,
      ),
      findUnique: jest.fn(
        async ({ where }: any) =>
          members.find((m) => m.userId === where.franchiseId_userId.userId) ??
          null,
      ),
      count: jest.fn(async () => 2),
      delete: jest.fn(async () => ({})),
      // `companyOutletIds`: the brand's active owners among the ids asked.
      findMany: jest.fn(async ({ where }: any) =>
        members
          .filter(
            (m) =>
              where.franchiseId.in.includes(F) &&
              where.userId.in.includes(m.userId) &&
              m.status === where.status &&
              m.role === where.role,
          )
          .map((m) => ({ franchiseId: F, userId: m.userId })),
      ),
    },
    franchiseUserOutlet: {
      findMany: jest.fn(async () => []),
      deleteMany: jest.fn(async () => ({ count: 0 })),
    },
    franchiseInvite: { updateMany: jest.fn(async () => ({ count: 0 })) },
    franchiseAuditLog: {
      create: jest.fn(async () => ({ id: 'fa' })),
      createMany: jest.fn(async () => ({ count: 1 })),
    },
    business: {
      findMany: jest.fn(async ({ where }: any) => inFranchise(where)),
      count: jest.fn(async ({ where }: any) => inFranchise(where).length),
    },
    subscription: {
      findMany: jest.fn(async ({ where }: any) =>
        subs.filter((s) => where.businessId.in.includes(s.businessId)),
      ),
    },
    subscriptionPlan: { findUnique: jest.fn(async () => plan('free')) },
    businessFeatureGrant: {
      findMany: jest.fn(async ({ where }: any) =>
        grants.filter((g) => where.businessId.in.includes(g.businessId)),
      ),
    },
    auditLog: { create: jest.fn(async () => ({ id: 'al' })) },
    $queryRaw: jest.fn(async () => []),
    $transaction: jest.fn(async (cb: any) => cb(prisma)),
  };
  const subscriptions = {
    checkMultiLocationAccess: jest.fn(async () => ({
      allowed: opts.multiLocation ?? false,
    })),
  };
  const service = new FranchiseService(
    prisma,
    {} as never,
    subscriptions as never,
    {} as never,
  );
  return { service, prisma, subscriptions };
}

const refusal = (p: Promise<unknown>) =>
  p.then(
    () => {
      throw new Error('expected a refusal');
    },
    (e: any) => e.getResponse?.() ?? e,
  );

describe('RX-36 HQ reads report covered outlets (and grace) only', () => {
  beforeEach(() => {
    (rollupPlan as jest.Mock).mockReset();
    (rolledSalesFigures as jest.Mock).mockReset();
    (rollupPlan as jest.Mock).mockResolvedValue({ rolled: [], live: [] });
    (rolledSalesFigures as jest.Mock).mockResolvedValue({
      netSales: 100,
      grossSales: 118,
      refunds: 0,
      tax: 18,
      bills: 1,
      creditNotes: 0,
      averageBill: 100,
      excluded: { count: 0, currencies: [] },
    });
  });

  it('analytics: the uncovered outlet is left out and named, no figures read for it', async () => {
    const { service } = makeService();
    const a = await service.getAggregatedAnalytics(
      F,
      FOUNDER,
      { period: 'today' },
      NOW,
    );
    expect(a.outlets.map((o) => [o.businessId, o.coverage])).toEqual([
      ['b-ent', 'covered'],
      ['b-grace', 'grace'],
    ]);
    expect(a.outlets[1].graceUntil).toBe(days(5).toISOString());
    expect(a.notCovered).toEqual([{ businessId: 'b-pro', name: 'Colaba' }]);
    expect(a.coverage).toEqual({
      covered: 1,
      grace: 1,
      uncovered: 1,
      writable: true,
    });
    expect(a.totalLocations).toBe(2);
    // No sales read ever names the uncovered outlet.
    const read = (rolledSalesFigures as jest.Mock).mock.calls.map(
      (c) => c[1].businessId,
    );
    expect(read).not.toContain('b-pro');
    expect(a.byCurrency[0]).toMatchObject({ currency: 'INR', outlets: 2 });
  });

  it('compare: the same rows, the uncovered outlet named', async () => {
    const { service } = makeService();
    const c = await service.getLocationComparison(
      F,
      VIEWER,
      { period: 'today' },
      NOW,
    );
    const ids = c.currencies.flatMap((g) => g.outlets.map((o) => o.businessId));
    expect(ids.sort()).toEqual(['b-ent', 'b-grace']);
    expect(c.notCovered.map((o) => o.businessId)).toEqual(['b-pro']);
  });

  it('a brand with no covered outlet still lists every outlet as not covered', async () => {
    const { service } = makeService({
      subs: [sub('b-pro', { plan: plan('pro') })],
    });
    const a = await service.getAggregatedAnalytics(
      F,
      FOUNDER,
      { period: 'today' },
      NOW,
    );
    expect(a.outlets).toEqual([]);
    expect(a.notCovered).toHaveLength(3);
    expect(a.coverage.writable).toBe(false);
  });

  it('the outlet list tags each outlet with its coverage', async () => {
    const { service } = makeService();
    const list = await service.getBusinesses(F, FOUNDER);
    expect(
      Object.fromEntries(list.map((b: any) => [b.id, b.coverage])),
    ).toEqual({ 'b-ent': 'covered', 'b-grace': 'grace', 'b-pro': 'uncovered' });
  });

  it('the brand header gets the counts', async () => {
    const { service } = makeService();
    expect(
      await service.getCoverageSummary(F, FOUNDER, 'franchise_owner', NOW),
    ).toEqual({
      covered: 1,
      grace: 1,
      uncovered: 1,
      writable: true,
    });
  });

  it('an area manager gets counts for its own outlets only; writable stays brand-wide', async () => {
    const { service, prisma } = makeService();
    prisma.franchiseUser.findFirst.mockResolvedValue({
      id: 'fu-area',
      role: 'area_manager',
    });
    prisma.franchiseUserOutlet.findMany.mockResolvedValue([
      { businessId: 'b-pro' },
    ]);
    expect(
      await service.getCoverageSummary(F, 'u-area', 'area_manager', NOW),
    ).toEqual({ covered: 0, grace: 0, uncovered: 1, writable: true });
  });
});

describe('RX-36 HQ writes need a covered outlet', () => {
  const graceOnly = {
    subs: [
      sub('b-grace', {
        source: 'comp',
        compUntil: days(-2),
        razorpaySubscriptionId: null,
      }),
    ],
  };

  it('passes with one covered outlet', async () => {
    const { service } = makeService();
    await expect(
      service.assertHqWritable(F, FOUNDER, { now: NOW }),
    ).resolves.toBeUndefined();
  });

  it('grace is read-only: 403 FEATURE_NOT_IN_PLAN naming each outlet', async () => {
    const { service } = makeService(graceOnly);
    const body = await refusal(
      service.assertHqWritable(F, FOUNDER, { now: NOW }),
    );
    expect(body).toMatchObject({
      code: 'FEATURE_NOT_IN_PLAN',
      details: {
        // Pricing v4 H1: these outlets aren't the founder's own, so the
        // brand is a franchise network: Enterprise.
        feature: 'franchise',
        requiredTier: 'ENTERPRISE',
        outlets: [
          { businessId: 'b-ent', name: 'Andheri', coverage: 'uncovered' },
          { businessId: 'b-grace', name: 'Bandra', coverage: 'grace' },
          { businessId: 'b-pro', name: 'Colaba', coverage: 'uncovered' },
        ],
      },
    });
  });

  it('a franchise comp grant on any outlet makes HQ writable', async () => {
    const { service } = makeService({
      subs: [],
      grants: [
        {
          businessId: 'b-pro',
          slug: 'franchise',
          expiresAt: days(180),
          endedAt: null,
        },
      ],
    });
    await expect(
      service.assertHqWritable(F, FOUNDER, { now: NOW }),
    ).resolves.toBeUndefined();
  });

  it('adding a covered business is how an uncovered brand gets coverage', async () => {
    const { service } = makeService({
      subs: [sub('b-new')],
    });
    await expect(
      service.assertHqWritable(F, FOUNDER, { adding: 'b-new', now: NOW }),
    ).resolves.toBeUndefined();
    await expect(
      refusal(
        service.assertHqWritable(F, FOUNDER, { adding: 'b-other', now: NOW }),
      ),
    ).resolves.toMatchObject({ code: 'FEATURE_NOT_IN_PLAN' });
  });

  it('an empty draft brand follows the create rule (checkMultiLocationAccess)', async () => {
    const ok = makeService({ outlets: [], multiLocation: true });
    await expect(
      ok.service.assertHqWritable(F, FOUNDER, { now: NOW }),
    ).resolves.toBeUndefined();
    expect(ok.subscriptions.checkMultiLocationAccess).toHaveBeenCalledWith(
      FOUNDER,
    );
    const no = makeService({ outlets: [], multiLocation: false });
    await expect(
      refusal(no.service.assertHqWritable(F, FOUNDER, { now: NOW })),
    ).resolves.toMatchObject({
      code: 'FEATURE_NOT_IN_PLAN',
      details: { outlets: [] },
    });
  });

  it('an outlet-level brand write is refused without coverage, nothing written', async () => {
    const { service, prisma } = makeService(graceOnly);
    await expect(
      refusal(service.update(F, { name: 'New name' } as any, FOUNDER)),
    ).resolves.toMatchObject({ code: 'FEATURE_NOT_IN_PLAN' });
    expect(prisma.franchise.update).not.toHaveBeenCalled();
    await expect(
      refusal(
        service.inviteStaff(
          F,
          { email: 'a@x.test', role: 'viewer' } as any,
          FOUNDER,
        ),
      ),
    ).resolves.toMatchObject({ code: 'FEATURE_NOT_IN_PLAN' });
    await expect(refusal(service.complete(F, FOUNDER))).resolves.toMatchObject({
      code: 'FEATURE_NOT_IN_PLAN',
    });
  });

  it('a suspended Enterprise outlet never makes HQ writable', async () => {
    const { service } = makeService({
      outlets: [
        { id: 'b-ent', name: 'Andheri', status: 'suspended' },
        { id: 'b-pro', name: 'Colaba' },
      ],
    });
    const body = await refusal(
      service.assertHqWritable(F, FOUNDER, { now: NOW }),
    );
    expect(body).toMatchObject({
      code: 'FEATURE_NOT_IN_PLAN',
      details: { outlets: [{ businessId: 'b-pro', coverage: 'uncovered' }] },
    });
  });

  it('linking outlets to the brand is gated before any catalog work', async () => {
    const { service } = makeService(graceOnly);
    await expect(
      refusal(service.linkOutletsToBrand(F, FOUNDER)),
    ).resolves.toMatchObject({ code: 'FEATURE_NOT_IN_PLAN' });
  });

  it('a new join code is gated (franchise-network gate, pricing v4); nothing is written', async () => {
    const prisma: any = {
      franchiseInvite: { count: jest.fn(), create: jest.fn() },
    };
    const franchises = {
      validateFranchiseAccess: jest.fn(async () => 'franchise_owner'),
      assertNetworkWritable: jest.fn(async () => {
        throw new Error('gated');
      }),
    };
    const svc = new OutletLifecycleService(
      prisma,
      franchises as never,
      {} as never,
    );
    await expect(svc.createJoinCode(F, FOUNDER)).rejects.toThrow('gated');
    expect(prisma.franchiseInvite.create).not.toHaveBeenCalled();
  });

  it('the brand catalog writes go through the same gate', async () => {
    const franchises = {
      validateFranchiseAccess: jest.fn(async () => 'franchise_owner'),
      assertHqWritable: jest.fn(async () => {
        throw new Error('gated');
      }),
    };
    const menu = { createCategory: jest.fn() };
    const svc = new BrandCatalogService(
      franchises as never,
      {} as never,
      menu as never,
      { emit: jest.fn() } as never,
    );
    await expect(
      svc.createCategory(F, { name: 'Shirts' } as any, FOUNDER),
    ).rejects.toThrow('gated');
    expect(menu.createCategory).not.toHaveBeenCalled();
    expect(franchises.assertHqWritable).toHaveBeenCalledWith(F, FOUNDER);
  });
});

describe('RX-36 exits are never gated (§3.7)', () => {
  const none = { subs: [] as any[] };

  it('suspending the brand needs no coverage', async () => {
    const { service, prisma } = makeService(none);
    const spy = jest.spyOn(service, 'assertHqWritable');
    await service.update(F, { status: 'suspended' }, FOUNDER);
    expect(spy).not.toHaveBeenCalled();
    expect(prisma.franchise.update).toHaveBeenCalled();
  });

  it('deactivating a member and clearing an area scope need no coverage', async () => {
    const { service } = makeService(none);
    const spy = jest.spyOn(service, 'assertHqWritable');
    await service
      .updateStaff(F, VIEWER, { status: 'inactive' } as any, FOUNDER)
      .catch(() => undefined);
    await service
      .setStaffOutlets(F, VIEWER, [], FOUNDER)
      .catch(() => undefined);
    await service.removeStaff(F, VIEWER, FOUNDER).catch(() => undefined);
    await service.removeBusiness(F, 'b-pro', FOUNDER).catch(() => undefined);
    expect(spy).not.toHaveBeenCalled();
  });
});

describe('pricing v4: a same-owner company on Growth or Pro', () => {
  it('HQ writes pass when an outlet the founder owns is on Pro (no Enterprise anywhere)', async () => {
    const { service } = makeService({
      outlets: [{ id: 'b-pro', name: 'Colaba', ownerId: FOUNDER }],
      subs: [sub('b-pro', { plan: plan('pro') })],
    });
    await expect(service.assertHqWritable(F, FOUNDER)).resolves.toBeUndefined();
  });

  it('a Growth outlet owned by a franchisee never makes HQ writable', async () => {
    const { service } = makeService({
      outlets: [
        {
          id: 'b-fz',
          name: 'Dadar',
          ownerId: 'u-franchisee',
          franchiseRelation: 'franchisee',
        },
      ],
      subs: [sub('b-fz', { plan: plan('growth') })],
    });
    const err = await refusal(service.assertHqWritable(F, FOUNDER));
    expect(err).toMatchObject({
      code: 'FEATURE_NOT_IN_PLAN',
      details: { outlets: [{ businessId: 'b-fz', coverage: 'uncovered' }] },
    });
  });

  it('a company outlet relation alone is not enough: the owner must be a brand owner', async () => {
    const { service } = makeService({
      outlets: [{ id: 'b-pro', name: 'Colaba', ownerId: VIEWER }],
      subs: [sub('b-pro', { plan: plan('pro') })],
    });
    await expect(
      refusal(service.assertHqWritable(F, FOUNDER)),
    ).resolves.toMatchObject({ code: 'FEATURE_NOT_IN_PLAN' });
  });

  it('a franchise-network write (join code) needs Enterprise even with a covered company outlet', async () => {
    const { service } = makeService({
      outlets: [{ id: 'b-pro', name: 'Colaba', ownerId: FOUNDER }],
      subs: [sub('b-pro', { plan: plan('pro') })],
    });
    const err = await refusal(
      service.assertHqWritable(F, FOUNDER, { network: true }),
    );
    expect(err).toMatchObject({
      code: 'FEATURE_NOT_IN_PLAN',
      details: { feature: 'franchise', requiredTier: 'ENTERPRISE' },
    });
    // An Enterprise outlet opens it.
    const ent = makeService({
      outlets: [{ id: 'b-ent', name: 'Andheri', ownerId: FOUNDER }],
      subs: [sub('b-ent')],
    });
    await expect(
      ent.service.assertHqWritable(F, FOUNDER, { network: true }),
    ).resolves.toBeUndefined();
  });

  it('a fresh brand with no outlet never passes a franchise-network write on the founding check', async () => {
    const { service, subscriptions } = makeService({
      outlets: [],
      subs: [],
      multiLocation: true,
    });
    await expect(
      refusal(service.assertHqWritable(F, FOUNDER, { network: true })),
    ).resolves.toMatchObject({ code: 'FEATURE_NOT_IN_PLAN' });
    expect(subscriptions.checkMultiLocationAccess).not.toHaveBeenCalled();
  });
});

describe('pricing v4 H1: a Growth brand can never run a franchise network', () => {
  // The exploit: the founder's own outlet on Growth makes a company brand
  // writable; an outlet that isn't the founder's (a franchisee, or a company
  // outlet transferred away / a co-owner's) turns every brand-wide write
  // (catalog, shares, promotions, suppliers, team) into a network write.
  const founders = { id: 'b-own', name: 'Andheri', ownerId: FOUNDER };

  it('founder-only brand on Growth: HQ writes pass', async () => {
    const { service } = makeService({
      outlets: [founders],
      subs: [sub('b-own', { plan: plan('growth') })],
    });
    await expect(service.assertHqWritable(F, FOUNDER)).resolves.toBeUndefined();
  });

  it('the same brand with a franchisee outlet: refused, Enterprise named', async () => {
    const { service } = makeService({
      outlets: [
        founders,
        {
          id: 'b-fz',
          name: 'Bandra',
          ownerId: 'u-franchisee',
          franchiseRelation: 'franchisee',
        },
      ],
      subs: [sub('b-own', { plan: plan('growth') })],
    });
    expect(await refusal(service.assertHqWritable(F, FOUNDER))).toMatchObject({
      code: 'FEATURE_NOT_IN_PLAN',
      details: { feature: 'franchise', requiredTier: 'ENTERPRISE' },
    });
    // The header says so too.
    await expect(
      service.getCoverageSummary(F, FOUNDER, 'franchise_owner'),
    ).resolves.toMatchObject({ writable: false });
  });

  it('a company-relation outlet owned by someone else (transferred away / co-owner) counts the same', async () => {
    const { service } = makeService({
      outlets: [founders, { id: 'b-co', name: 'Colaba', ownerId: 'u-coowner' }],
      subs: [
        sub('b-own', { plan: plan('pro') }),
        sub('b-co', { plan: plan('pro') }),
      ],
    });
    expect(await refusal(service.assertHqWritable(F, FOUNDER))).toMatchObject({
      details: { requiredTier: 'ENTERPRISE' },
    });
  });

  it('Enterprise, then downgraded to Growth: writable, then refused', async () => {
    const outlets = [
      founders,
      {
        id: 'b-fz',
        name: 'Bandra',
        ownerId: 'u-franchisee',
        franchiseRelation: 'franchisee',
      },
    ];
    const ent = makeService({ outlets, subs: [sub('b-own')] });
    await expect(
      ent.service.assertHqWritable(F, FOUNDER),
    ).resolves.toBeUndefined();
    const downgraded = makeService({
      outlets,
      subs: [sub('b-own', { plan: plan('growth') })],
    });
    expect(
      await refusal(downgraded.service.assertHqWritable(F, FOUNDER)),
    ).toMatchObject({ code: 'FEATURE_NOT_IN_PLAN' });
  });

  it('a suspended franchisee still counts (the brand catalog still reaches it)', async () => {
    const { service } = makeService({
      outlets: [
        founders,
        {
          id: 'b-fz',
          name: 'Bandra',
          status: 'suspended',
          ownerId: 'u-franchisee',
          franchiseRelation: 'franchisee',
        },
      ],
      subs: [sub('b-own', { plan: plan('growth') })],
    });
    expect(await refusal(service.assertHqWritable(F, FOUNDER))).toMatchObject({
      code: 'FEATURE_NOT_IN_PLAN',
    });
  });
});
