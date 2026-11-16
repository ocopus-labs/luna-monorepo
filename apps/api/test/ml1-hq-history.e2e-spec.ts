// ML-1 acceptance, against a REAL database (pos_test): HQ's history window
// at an outlet follows ownership (MULTI-LOCATION-OPTIONS "Decision
// 2026-11-16", PD-23).
//
// - The brand owner's own business joins with `franchise_visible_from` =
//   its `created_at`: HQ's activity trail shows what happened there before
//   the join.
// - Another owner's business (a franchisee) is clipped at its join: its
//   earlier rows never reach HQ, and the history choice can't be written for
//   it.
// - The owner's choice off clips at the join; on reads from the start.
// - Selling the owner's business to someone else re-clips it in the same
//   commit (`transferBusinessOwnership`).
//
// Opt-in, and it refuses any database but pos_test:
//
//   DATABASE_URL=<pos_test url> pnpm --filter api exec jest \
//     --config ./test/jest-e2e.json test/ml1-hq-history.e2e-spec.ts
import { randomUUID } from 'crypto';
import { PrismaService } from 'src/modules/prisma/prisma.service';
import { FranchiseService } from 'src/modules/franchise/franchise.service';
import { hqScope, writeHistoryChoice } from 'src/lib/franchise';
import { transferBusinessOwnership } from 'src/lib/billing';
import {
  deleteTestAuditRows,
  deleteTestFranchiseAuditRows,
} from './helpers/audit-maintenance';
import { coverOutlets } from './helpers/franchise-coverage';

const url = process.env.DATABASE_URL ?? '';
const enabled = /\/pos_test(\?|$)/.test(url);
const d = enabled ? describe : describe.skip;

const DAY = 86_400_000;

d('ML-1 HQ history by ownership on pos_test', () => {
  let prisma: PrismaService;
  let service: FranchiseService;
  const run = randomUUID().slice(0, 8);
  const ownerId = randomUUID();
  const otherId = randomUUID();
  const buyerId = randomUUID();
  const own = randomUUID();
  const theirs = randomUUID();
  const businesses = [own, theirs];
  const created = new Date(Date.now() - 90 * DAY);
  const beforeJoin = new Date(Date.now() - 30 * DAY);
  let franchiseId = '';

  const trailIds = async () => {
    const t = await service.getAuditTrail(franchiseId, ownerId, {
      resource: 'order',
      limit: 100,
    });
    return t.logs.map((l: { businessId: string }) => l.businessId).sort();
  };
  const windowOf = async (id: string) =>
    prisma.business.findUniqueOrThrow({
      where: { id },
      select: {
        createdAt: true,
        franchiseJoinedAt: true,
        franchiseVisibleFrom: true,
      },
    });

  beforeAll(async () => {
    prisma = new PrismaService();
    await prisma.$connect();
    service = new FranchiseService(
      prisma,
      {} as never,
      {
        checkMultiLocationAccess: () => Promise.resolve({ allowed: true }),
      } as never,
      {} as never,
    );
    await prisma.user.createMany({
      data: [
        { id: ownerId, email: `ml1-owner-${run}@example.test`, name: 'Own' },
        { id: otherId, email: `ml1-other-${run}@example.test`, name: 'Oth' },
        { id: buyerId, email: `ml1-buyer-${run}@example.test`, name: 'Buy' },
      ],
    });
    for (const [i, [id, owner]] of [
      [own, ownerId],
      [theirs, otherId],
    ].entries()) {
      await prisma.business.create({
        data: {
          id,
          name: `ML1 ${run} ${i}`,
          slug: `ml1-${run}-${i}`,
          ownerId: owner,
          address: {},
          contact: {},
          businessInfo: {},
          settings: {},
          createdAt: created,
        },
      });
      // Something HQ's activity trail lists, from before either joins.
      await prisma.auditLog.create({
        data: {
          businessId: id,
          userId: owner,
          action: 'order.created',
          resource: 'order',
          resourceId: randomUUID(),
          details: {},
          createdAt: beforeJoin,
        },
      });
    }
    await coverOutlets(prisma, businesses);
    franchiseId = (await service.create({ name: `ML1 ${run}` }, ownerId)).id;
    // The owner's own business ("Add my business").
    await service.addBusiness(franchiseId, { businessId: own }, ownerId);
    // Another owner's business joins as a franchisee (the join-code path).
    await prisma.$transaction((tx) =>
      service.linkOutletInTx(tx, {
        franchiseId,
        businessId: theirs,
        actorUserId: otherId,
        relation: 'franchisee',
        hqAccess: 'console',
        configSource: 'hybrid',
        franchiseAction: 'franchise.outlet_joined',
        expectedOwnerId: otherId,
      }),
    );
  });

  afterAll(async () => {
    if (!prisma) return;
    if (franchiseId) await deleteTestFranchiseAuditRows(prisma, [franchiseId]);
    await deleteTestAuditRows(prisma, businesses);
    await prisma.business.updateMany({
      where: { id: { in: businesses } },
      data: {
        franchiseId: null,
        franchiseRelation: null,
        hqAccess: null,
        franchiseJoinedAt: null,
        franchiseVisibleFrom: null,
      },
    });
    if (franchiseId) {
      await prisma.franchise.deleteMany({ where: { id: franchiseId } });
    }
    await prisma.businessUser.deleteMany({
      where: { businessId: { in: businesses } },
    });
    await prisma.business.deleteMany({ where: { id: { in: businesses } } });
    await prisma.user.deleteMany({
      where: { id: { in: [ownerId, otherId, buyerId] } },
    });
    await prisma.$disconnect();
  });

  it('stamps the window by ownership at the join', async () => {
    const mine = await windowOf(own);
    expect(mine.franchiseVisibleFrom).toEqual(mine.createdAt);
    const other = await windowOf(theirs);
    expect(other.franchiseJoinedAt).toBeInstanceOf(Date);
    expect(other.franchiseVisibleFrom).toEqual(other.franchiseJoinedAt);
  });

  it("HQ reads the owner's own business from its first day, a franchisee's only from its join", async () => {
    const scope = await hqScope(prisma, franchiseId, ownerId);
    const early = new Date(0);
    expect(scope.clip(own, early)).toEqual(created);
    const other = await windowOf(theirs);
    expect(scope.clip(theirs, early)).toEqual(other.franchiseJoinedAt);
    // The pre-join row reaches HQ for its own business only.
    expect(await trailIds()).toEqual([own]);
  });

  it("the history choice can't be written for another owner's business", async () => {
    const n = await prisma.$transaction((tx) =>
      writeHistoryChoice(tx, {
        businessId: theirs,
        franchiseId,
        ownerId: otherId,
        show: true,
      }),
    );
    expect(n).toBe(0);
    const other = await windowOf(theirs);
    expect(other.franchiseVisibleFrom).toEqual(other.franchiseJoinedAt);
    expect(await trailIds()).toEqual([own]);
  });

  it("the owner's choice: off clips at the join, on reads from the start", async () => {
    const write = (show: boolean) =>
      prisma.$transaction((tx) =>
        writeHistoryChoice(tx, {
          businessId: own,
          franchiseId,
          ownerId,
          show,
        }),
      );
    expect(await write(false)).toBe(1);
    const mine = await windowOf(own);
    expect(mine.franchiseVisibleFrom).toEqual(mine.franchiseJoinedAt);
    expect(await trailIds()).toEqual([]);
    expect(await write(true)).toBe(1);
    expect((await windowOf(own)).franchiseVisibleFrom).toEqual(created);
    expect(await trailIds()).toEqual([own]);
  });

  it('selling the business to someone else re-clips it in the same commit', async () => {
    await transferBusinessOwnership(
      {
        prisma,
        subscriptions: { handleOwnershipTransfer: () => Promise.resolve() },
      },
      {
        businessId: own,
        newOwnerId: buyerId,
        previousOwner: 'remove',
        franchiseIds: [franchiseId],
        tenantAudit: {
          userId: ownerId,
          action: 'business.ownership_transferred',
        },
      },
    );
    const sold = await windowOf(own);
    expect(sold.franchiseVisibleFrom).toEqual(sold.franchiseJoinedAt);
    const scope = await hqScope(prisma, franchiseId, ownerId);
    expect(scope.clip(own, new Date(0))).toEqual(sold.franchiseJoinedAt);
    expect(await trailIds()).toEqual([]);
    // The new owner (not the brand's) can't open it again either.
    const n = await prisma.$transaction((tx) =>
      writeHistoryChoice(tx, {
        businessId: own,
        franchiseId,
        ownerId: buyerId,
        show: true,
      }),
    );
    expect(n).toBe(0);
  });
});
