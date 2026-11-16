/* eslint-disable @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-argument, @typescript-eslint/require-await, @typescript-eslint/no-unsafe-return -- hand-built Prisma mock */
import {
  FRANCHISE_COVERAGE_ACTOR,
  planCoverageGrant,
  runCoverageGrants,
  type CoverageOutletSnapshot,
} from './franchise-coverage-grants';
import { DAY_MS } from './billing-config';

/**
 * RX-36 grant script (franchise-plan §3.6): never touches covered outlets,
 * keeps the design partners' comp end, never rewrites an existing row.
 */
const NOW = new Date('2026-10-25T10:00:00Z');
const days = (n: number) => new Date(NOW.getTime() + n * DAY_MS);
const PRO_COMP_END = new Date('2027-04-24T00:00:00Z');

const snap = (
  over: Partial<CoverageOutletSnapshot> = {},
): CoverageOutletSnapshot => ({
  businessId: 'b-1',
  franchiseId: 'f-1',
  coverage: 'uncovered',
  proCompUntil: null,
  grantRows: [],
  ...over,
});

describe('planCoverageGrant', () => {
  it('a covered outlet gets nothing', () => {
    expect(
      planCoverageGrant(snap({ coverage: 'covered' }), { now: NOW }),
    ).toMatchObject({
      grants: [],
      skipped: 'covered',
    });
  });

  it('an existing outlet gets a 90-day franchise grandfather grant', () => {
    const p = planCoverageGrant(snap(), { now: NOW });
    expect(p.grants).toEqual([
      {
        slug: 'franchise',
        source: 'grandfather',
        expiresAt: days(90),
        because: 'existing-outlet',
      },
    ]);
  });

  it('an outlet in grace is treated as uncovered (it gets the grant)', () => {
    expect(
      planCoverageGrant(snap({ coverage: 'grace' }), { now: NOW }).grants,
    ).toHaveLength(1);
  });

  it('a design partner keeps its Pro comp end (2027-04-24), as a franchise comp', () => {
    const p = planCoverageGrant(snap({ proCompUntil: PRO_COMP_END }), {
      now: NOW,
    });
    expect(p.grants[0]).toMatchObject({
      slug: 'franchise',
      source: 'comp',
      expiresAt: PRO_COMP_END,
      because: 'design-partner',
    });
  });

  it('the pilot chain gets a tier:ENTERPRISE comp for the pilot months', () => {
    const p = planCoverageGrant(snap({ proCompUntil: PRO_COMP_END }), {
      now: NOW,
      pilotFranchiseIds: new Set(['f-1']),
      pilotMonths: 6,
    });
    expect(p.grants[0]).toMatchObject({
      slug: 'tier:ENTERPRISE',
      source: 'comp',
      expiresAt: new Date('2027-04-25T10:00:00Z'),
      because: 'pilot',
    });
  });

  it('an existing (even ended) row for the same slug and source is left alone', () => {
    const p = planCoverageGrant(
      snap({ grantRows: [{ slug: 'franchise', source: 'grandfather' }] }),
      { now: NOW },
    );
    expect(p).toMatchObject({
      grants: [],
      skipped: 'exists:franchise|grandfather',
    });
  });
});

describe('runCoverageGrants', () => {
  function db() {
    const grants: any[] = [
      // A design partner's Pro comp: kept, never rewritten.
      {
        businessId: 'b-dp',
        slug: 'tier:PRO',
        source: 'comp',
        expiresAt: PRO_COMP_END,
        endedAt: null,
      },
    ];
    const prisma: any = {
      business: {
        findMany: jest.fn(async () => [
          { id: 'b-ent', franchiseId: 'f-1' },
          { id: 'b-dp', franchiseId: 'f-1' },
          { id: 'b-new', franchiseId: 'f-2' },
        ]),
      },
      subscription: {
        findMany: jest.fn(async () => [
          {
            id: 's-1',
            businessId: 'b-ent',
            status: 'active',
            source: 'razorpay',
            razorpaySubscriptionId: 'rzp',
            dodoSubscriptionId: null,
            currentPeriodEnd: days(20),
            cancelAtPeriodEnd: false,
            createdAt: days(-30),
            updatedAt: days(-30),
            plan: { id: 'p', slug: 'enterprise', displayName: 'Enterprise' },
          },
        ]),
      },
      subscriptionPlan: { findUnique: jest.fn(async () => null) },
      // Pricing v4 `companyOutletIds`: no brand owner among these owners,
      // so only Enterprise covers them (the RX-36 rule this pins).
      franchiseUser: { findMany: jest.fn(async () => []) },
      businessFeatureGrant: {
        findMany: jest.fn(async () => grants),
        findUnique: jest.fn(async () => null),
        create: jest.fn(async ({ data }: any) => ({
          id: `g-${data.businessId}`,
          ...data,
        })),
      },
      auditLog: { create: jest.fn(async () => ({})) },
      platformAuditLog: { create: jest.fn(async () => ({})) },
      $executeRaw: jest.fn(async () => 0),
      $transaction: jest.fn(async (cb: any) => cb(prisma)),
    };
    return prisma;
  }

  it('dry run writes nothing and counts what it would insert', async () => {
    const prisma = db();
    const r = await runCoverageGrants(prisma, { apply: false, now: NOW });
    expect(r).toMatchObject({
      dryRun: true,
      franchises: 2,
      outlets: 3,
      covered: 1,
    });
    expect(r.grantCounts).toEqual({
      'franchise|comp': 1,
      'franchise|grandfather': 1,
    });
    expect(prisma.businessFeatureGrant.create).not.toHaveBeenCalled();
    expect(prisma.$transaction).not.toHaveBeenCalled();
    // Only live outlets of live, finished brands are read.
    expect(prisma.business.findMany.mock.calls[0][0].where).toMatchObject({
      status: 'active',
      franchise: { status: 'active', incomplete: false },
    });
  });

  it('apply writes one grant per uncovered outlet, audited, and drops the cache', async () => {
    const prisma = db();
    const afterCommit = jest.fn(async () => undefined);
    const r = await runCoverageGrants(prisma, {
      apply: true,
      now: NOW,
      pilotFranchiseIds: ['f-2', 'f-unknown'],
      afterCommit,
    });
    expect(r.inserted).toBe(2);
    expect(r.unknownPilotIds).toEqual(['f-unknown']);
    const created = prisma.businessFeatureGrant.create.mock.calls.map(
      (c: any) => c[0].data,
    );
    expect(created).toEqual([
      expect.objectContaining({
        businessId: 'b-dp',
        slug: 'franchise',
        source: 'comp',
        expiresAt: PRO_COMP_END,
        createdBy: FRANCHISE_COVERAGE_ACTOR,
      }),
      expect.objectContaining({
        businessId: 'b-new',
        slug: 'tier:ENTERPRISE',
        source: 'comp',
      }),
    ]);
    expect(prisma.auditLog.create).toHaveBeenCalledTimes(2);
    expect(prisma.platformAuditLog.create).toHaveBeenCalledTimes(2);
    expect(afterCommit.mock.calls).toEqual([['b-dp'], ['b-new']]);
    // The Enterprise outlet and the design partner's Pro comp are untouched.
    expect(created.some((g: any) => g.businessId === 'b-ent')).toBe(false);
  });
});
