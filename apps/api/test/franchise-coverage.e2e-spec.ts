// RX-36 "F4 Enterprise coverage" acceptance, against a REAL database
// (pos_test), with the real coverage rules over real subscription and grant
// rows:
//
// - HQ reads report covered outlets and those in their read-only grace; an
//   uncovered outlet is listed as "Not on Enterprise" with no figures.
// - HQ writes need a covered outlet: with only grace left HQ is read-only
//   (403 FEATURE_NOT_IN_PLAN, `details.outlets`). Removing an outlet never
//   needs coverage, and nothing is deleted.
// - The outlet sees its own coverage in Settings › Brand.
// - The grant script (dry run, then apply) covers every outlet of the brand
//   and is idempotent; it never touches a business outside `--only`.
//
// Opt-in, and it refuses any database but pos_test:
//
//   DATABASE_URL=<pos_test url> pnpm --filter api exec jest \
//     --config ./test/jest-e2e.json test/franchise-coverage.e2e-spec.ts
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

import { HttpException, Logger } from '@nestjs/common';
import { randomUUID } from 'crypto';
import { PrismaService } from 'src/modules/prisma/prisma.service';
import { FranchiseService } from 'src/modules/franchise/franchise.service';
import { OutletLifecycleService } from 'src/modules/franchise/outlet-lifecycle.service';
import { CatalogRepository } from 'src/modules/catalog';
import { hqScope } from 'src/lib/franchise';
import {
  DAY_MS,
  FRANCHISE_COVERAGE_ACTOR,
  outletCoverage,
  runCoverageGrants,
} from 'src/lib/billing';
import { purgeBusinesses } from './helpers/golden-cleanup';
import {
  deleteTestAuditRows,
  deleteTestFranchiseAuditRows,
} from './helpers/audit-maintenance';

const url = process.env.DATABASE_URL ?? '';
const enabled = /\/pos_test(\?|$)/.test(url);
const d = enabled ? describe : describe.skip;

async function refusal(p: Promise<unknown>): Promise<Record<string, unknown>> {
  try {
    await p;
  } catch (e) {
    if (e instanceof HttpException) {
      return e.getResponse() as Record<string, unknown>;
    }
    throw e;
  }
  return { code: 'resolved' };
}

d('RX-36 franchise coverage on pos_test', () => {
  jest.setTimeout(120_000);
  let prisma: PrismaService;
  let franchises: FranchiseService;
  let lifecycle: OutletLifecycleService;
  const run = randomUUID().slice(0, 8);
  const hq = randomUUID();
  const ent = randomUUID(); // covered by a franchise comp grant
  const grace = randomUUID(); // franchise grant ended 2 days ago
  const free = randomUUID(); // nothing
  const outsider = randomUUID(); // not in the brand: the script never touches it
  const all = [ent, grace, free, outsider];
  let franchiseId = '';
  const now = () => new Date();

  beforeAll(async () => {
    Logger.overrideLogger(['error']);
    prisma = new PrismaService();
    await prisma.$connect();
    const emitter = { emit: () => true };
    franchises = new FranchiseService(
      prisma,
      {} as never,
      {
        checkMultiLocationAccess: () => Promise.resolve({ allowed: true }),
      } as never,
      {} as never,
      undefined,
      emitter as never,
      new CatalogRepository(prisma),
    );
    lifecycle = new OutletLifecycleService(
      prisma,
      franchises,
      {} as never,
      undefined,
      undefined,
      emitter as never,
      undefined,
    );
    await prisma.user.create({
      data: { id: hq, email: `rx36-hq-${run}@example.test`, name: 'HQ' },
    });
    for (const [i, id] of all.entries()) {
      await prisma.business.create({
        data: {
          id,
          name: `RX36 ${i} ${run}`,
          slug: `rx36-${i}-${run}`,
          type: 'retail',
          ownerId: hq,
          address: {},
          contact: {},
          businessInfo: {},
          settings: {},
        },
      });
      await prisma.businessUser.create({
        data: { businessId: id, userId: hq, role: 'restaurant_owner' },
      });
    }
    const t = Date.now();
    await prisma.businessFeatureGrant.createMany({
      data: [
        {
          businessId: ent,
          slug: 'franchise',
          source: 'comp',
          expiresAt: new Date(t + 30 * DAY_MS),
          createdBy: 'test:rx36',
        },
        {
          businessId: grace,
          slug: 'franchise',
          source: 'comp',
          expiresAt: new Date(t - 2 * DAY_MS),
          createdBy: 'test:rx36',
        },
      ],
    });
    const f = await franchises.create({ name: `Kappa ${run}` }, hq);
    franchiseId = f.id;
    // The covered outlet first: adding it is what makes HQ writable.
    await franchises.addBusiness(franchiseId, { businessId: ent }, hq);
    await franchises.addBusiness(franchiseId, { businessId: grace }, hq);
    await franchises.addBusiness(franchiseId, { businessId: free }, hq);
  });

  afterAll(async () => {
    if (!prisma) return;
    await prisma.business.updateMany({
      where: { id: { in: all } },
      data: {
        franchiseId: null,
        franchiseRelation: null,
        hqAccess: null,
        franchiseJoinedAt: null,
      },
    });
    await deleteTestAuditRows(prisma, all);
    await purgeBusinesses(prisma, all);
    if (franchiseId) {
      await deleteTestFranchiseAuditRows(prisma, [franchiseId]);
      await prisma.franchise.deleteMany({ where: { id: franchiseId } });
    }
    await prisma.user.deleteMany({ where: { id: hq } });
    await prisma.$disconnect();
  });

  it('coverage is read from the real rows: covered, grace, uncovered', async () => {
    const c = await outletCoverage(prisma, [ent, grace, free], now());
    expect(c.get(ent)).toMatchObject({ state: 'covered', via: 'grant' });
    expect(c.get(grace)?.state).toBe('grace');
    expect(c.get(free)?.state).toBe('uncovered');
  });

  it('HQ reads: the uncovered outlet is named, never reported', async () => {
    const scope = await hqScope(prisma, franchiseId, hq);
    expect(scope.coverage).toEqual({
      covered: 1,
      grace: 1,
      uncovered: 1,
      writable: true,
    });
    const a = await franchises.getAggregatedAnalytics(franchiseId, hq, {
      period: 'today',
    });
    expect(a.outlets.map((o) => o.businessId).sort()).toEqual(
      [ent, grace].sort(),
    );
    expect(a.notCovered.map((o) => o.businessId)).toEqual([free]);
    const cmp = await franchises.getLocationComparison(franchiseId, hq, {
      period: 'today',
    });
    expect(cmp.notCovered.map((o) => o.businessId)).toEqual([free]);
  });

  it('the outlet sees its own coverage in Settings › Brand', async () => {
    const b = await lifecycle.getOutletBrand(free, hq);
    expect(b.coverage).toEqual({ state: 'uncovered', graceUntil: null });
    const g = await lifecycle.getOutletBrand(grace, hq);
    expect(g.coverage?.state).toBe('grace');
  });

  it('once the last coverage is revoked HQ is read-only, and still reads', async () => {
    await prisma.businessFeatureGrant.updateMany({
      where: { businessId: ent, slug: 'franchise' },
      data: { endedAt: now(), endReason: 'revoked', endedBy: 'test:rx36' },
    });
    const body = await refusal(
      franchises.update(franchiseId, { name: `Kappa 2 ${run}` }, hq),
    );
    expect(body).toMatchObject({
      code: 'FEATURE_NOT_IN_PLAN',
      details: { feature: 'franchise' },
    });
    const outlets = (body.details as { outlets: Array<{ coverage: string }> })
      .outlets;
    expect(outlets.map((o) => o.coverage).sort()).toEqual([
      'grace',
      'grace',
      'uncovered',
    ]);
    expect(
      (await refusal(lifecycle.createJoinCode(franchiseId, hq))).code,
    ).toBe('FEATURE_NOT_IN_PLAN');
    // Reads keep working through the grace.
    const a = await franchises.getAggregatedAnalytics(franchiseId, hq, {
      period: 'today',
    });
    expect(a.coverage.writable).toBe(false);
    expect(a.outlets).toHaveLength(2);
    // The brand row was not changed.
    const row = await prisma.franchise.findUniqueOrThrow({
      where: { id: franchiseId },
    });
    expect(row.name).toBe(`Kappa ${run}`);
  });

  it('removing an outlet never needs coverage; nothing is deleted', async () => {
    await franchises.removeBusiness(franchiseId, free, hq);
    const b = await prisma.business.findUniqueOrThrow({ where: { id: free } });
    expect(b.franchiseId).toBeNull();
    expect(b.status).not.toBe('deleted');
    // Back in for the script test (coverage of `ent` is gone, so the
    // bootstrap rule doesn't apply: the brand still has outlets).
    expect(
      (
        await refusal(
          franchises.addBusiness(franchiseId, { businessId: free }, hq),
        )
      ).code,
    ).toBe('FEATURE_NOT_IN_PLAN');
  });

  it('the grant script: dry run writes nothing, apply covers the brand once', async () => {
    const before = await prisma.businessFeatureGrant.count({
      where: { businessId: { in: all } },
    });
    const dry = await runCoverageGrants(prisma, {
      apply: false,
      onlyFranchiseIds: [franchiseId],
    });
    expect(dry).toMatchObject({ dryRun: true, outlets: 2, covered: 0 });
    expect(dry.grantCounts).toEqual({ 'franchise|grandfather': 2 });
    expect(
      await prisma.businessFeatureGrant.count({
        where: { businessId: { in: all } },
      }),
    ).toBe(before);

    const applied = await runCoverageGrants(prisma, {
      apply: true,
      onlyFranchiseIds: [franchiseId],
    });
    expect(applied.inserted).toBe(2);
    expect(applied.failed).toEqual([]);
    const rows = await prisma.businessFeatureGrant.findMany({
      where: { createdBy: FRANCHISE_COVERAGE_ACTOR, businessId: { in: all } },
    });
    expect(rows.map((r) => r.businessId).sort()).toEqual([ent, grace].sort());
    const audits = await prisma.auditLog.count({
      where: {
        businessId: { in: [ent, grace] },
        action: 'billing.feature_grant',
      },
    });
    expect(audits).toBe(2);
    await expect(
      franchises.assertHqWritable(franchiseId, hq),
    ).resolves.toBeUndefined();

    const again = await runCoverageGrants(prisma, {
      apply: true,
      onlyFranchiseIds: [franchiseId],
    });
    expect(again.inserted).toBe(0);
    // A business outside the brand is never touched.
    expect(
      await prisma.businessFeatureGrant.count({
        where: { businessId: outsider },
      }),
    ).toBe(0);
  });
});
