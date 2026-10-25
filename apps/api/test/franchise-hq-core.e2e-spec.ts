// RX-34 "F2 remainder" acceptance, against a REAL database (pos_test):
//
// - Every franchise mutation writes a franchise_audit_logs row; the table is
//   append-only (UPDATE, in-term DELETE and TRUNCATE refused; a forged seal
//   on insert is cleared), hash-chained per franchise by
//   franchise_audit_chain_seal(), and franchise_audit_chain_verify() names a
//   tampered row.
// - The membership mapping on real rows: a franchise owner is
//   FRANCHISE_OWNER at a company outlet, MANAGER at a franchisee outlet that
//   opted in, nothing at a console one; an area manager MANAGER only at the
//   outlets in its scope; a viewer nothing.
// - hqScope: an owner sees every outlet, an area manager its own; ids are
//   intersected.
//
// Opt-in, and it refuses any database but pos_test:
//
//   DATABASE_URL=<pos_test url> pnpm --filter api exec jest \
//     --config ./test/jest-e2e.json test/franchise-hq-core.e2e-spec.ts
import { randomUUID } from 'crypto';
import { PrismaService } from 'src/modules/prisma/prisma.service';
import { AuditChainService } from 'src/modules/audit-integrity';
import { FranchiseService } from 'src/modules/franchise/franchise.service';
import { resolveBusinessMembership } from 'src/lib/common/utils/business-membership.util';
import { hqScope } from 'src/lib/franchise';
import {
  deleteTestAuditRows,
  deleteTestFranchiseAuditRows,
} from './helpers/audit-maintenance';
import { coverOutlets } from './helpers/franchise-coverage';

const url = process.env.DATABASE_URL ?? '';
const enabled = /\/pos_test(\?|$)/.test(url);
const d = enabled ? describe : describe.skip;

d('RX-34 franchise HQ core on pos_test', () => {
  let prisma: PrismaService;
  let chain: AuditChainService;
  let service: FranchiseService;
  const run = randomUUID().slice(0, 8);
  const ownerId = randomUUID();
  const areaId = randomUUID();
  const viewerId = randomUUID();
  const company = randomUUID();
  const frManager = randomUUID();
  const frConsole = randomUUID();
  const businesses = [company, frManager, frConsole];
  let franchiseId = '';

  beforeAll(async () => {
    prisma = new PrismaService();
    await prisma.$connect();
    chain = new AuditChainService(prisma);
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
        { id: ownerId, email: `hq-owner-${run}@example.test`, name: 'Owner' },
        { id: areaId, email: `hq-area-${run}@example.test`, name: 'Area' },
        { id: viewerId, email: `hq-view-${run}@example.test`, name: 'View' },
      ],
    });
    for (const [i, id] of businesses.entries()) {
      await prisma.business.create({
        data: {
          id,
          name: `HQ ${run} ${i}`,
          slug: `hq-${run}-${i}`,
          ownerId,
          address: {},
          contact: {},
          businessInfo: {},
          settings: {},
        },
      });
    }

    // RX-36: HQ writes and reports need outlets on Enterprise.
    await coverOutlets(prisma, businesses);
    const f = await service.create({ name: `Brand ${run}` }, ownerId);
    franchiseId = f.id;
    for (const id of businesses) {
      await service.addBusiness(franchiseId, { businessId: id }, ownerId);
    }
    // The franchisee flows land in RX-35; set the columns directly.
    await prisma.business.update({
      where: { id: frManager },
      data: { franchiseRelation: 'franchisee', hqAccess: 'manager' },
    });
    await prisma.business.update({
      where: { id: frConsole },
      data: { franchiseRelation: 'franchisee', hqAccess: 'console' },
    });
    await service.inviteStaff(
      franchiseId,
      {
        email: `hq-area-${run}@example.test`,
        role: 'area_manager',
        businessIds: [company, frConsole],
      },
      ownerId,
    );
    await service.inviteStaff(
      franchiseId,
      { email: `hq-view-${run}@example.test`, role: 'viewer' },
      ownerId,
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
      },
    });
    if (franchiseId) {
      await prisma.franchise.deleteMany({ where: { id: franchiseId } });
    }
    await prisma.business.deleteMany({ where: { id: { in: businesses } } });
    await prisma.user.deleteMany({
      where: { id: { in: [ownerId, areaId, viewerId] } },
    });
    await prisma.$disconnect();
  });

  it('wrote one franchise audit row per mutation, PII-free', async () => {
    const rows = await prisma.franchiseAuditLog.findMany({
      where: { franchiseId },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    });
    expect(rows.map((r) => r.action)).toEqual([
      'franchise.created',
      'franchise.outlet_added',
      'franchise.outlet_added',
      'franchise.outlet_added',
      'franchise.member_added',
      'franchise.member_added',
    ]);
    expect(JSON.stringify(rows)).not.toMatch(/example\.test/);
    // Outlet-touching mutations also leave a row on each outlet.
    expect(
      await prisma.auditLog.count({
        where: {
          businessId: { in: businesses },
          action: 'franchise.outlet_linked',
        },
      }),
    ).toBe(3);
  });

  it('maps HQ roles per outlet on real rows', async () => {
    const role = async (user: string, business: string) =>
      (await resolveBusinessMembership(prisma, user, business))?.role ?? null;
    // The owner owns all three businesses directly here, so check the
    // franchise side through the area manager and viewer, and the owner's
    // franchise mapping on a business someone else owns.
    expect(await role(areaId, company)).toBe('manager');
    expect(await role(areaId, frManager)).toBeNull(); // not in its area
    expect(await role(areaId, frConsole)).toBeNull(); // in its area, console
    expect(await role(viewerId, company)).toBeNull();
    expect(await role(viewerId, frManager)).toBeNull();
  });

  it('a franchise owner is MANAGER (never an owner) at a franchisee outlet it does not own', async () => {
    const coOwner = randomUUID();
    await prisma.user.create({
      data: { id: coOwner, email: `hq-co-${run}@example.test`, name: 'Co' },
    });
    try {
      await prisma.franchiseUser.create({
        data: { franchiseId, userId: coOwner, role: 'franchise_owner' },
      });
      const role = async (business: string) =>
        (await resolveBusinessMembership(prisma, coOwner, business))?.role ??
        null;
      expect(await role(company)).toBe('franchise_owner');
      expect(await role(frManager)).toBe('manager');
      expect(await role(frConsole)).toBeNull();
    } finally {
      await prisma.franchiseUser.deleteMany({ where: { userId: coOwner } });
      await prisma.user.deleteMany({ where: { id: coOwner } });
    }
  });

  it('hqScope: the owner sees every outlet, the area manager its own; ids intersected', async () => {
    const all = await hqScope(prisma, franchiseId, ownerId);
    expect([...all.ids].sort()).toEqual([...businesses].sort());
    const area = await hqScope(prisma, franchiseId, areaId);
    expect([...area.ids].sort()).toEqual([company, frConsole].sort());
    const asked = await hqScope(prisma, franchiseId, areaId, {
      businessIds: [frManager, company],
    });
    expect(asked.ids).toEqual([company]);
    expect(area.byId.get(company)?.joinedAt).toBeInstanceOf(Date);
  });

  it('seals the franchise chain and verifies it', async () => {
    expect(await chain.sealFranchise(franchiseId)).toBe(6);
    const report = await chain.verifyFranchise(franchiseId);
    expect(report).toMatchObject({
      chain: `franchise:${franchiseId}`,
      ok: true,
      checked: 6,
      unsealed: 0,
      lastSeq: 6,
    });
  });

  it('refuses UPDATE, in-term DELETE and TRUNCATE; clears a forged seal on insert', async () => {
    const [first] = await prisma.franchiseAuditLog.findMany({
      where: { franchiseId },
      orderBy: { chainSeq: 'asc' },
      take: 1,
    });
    await expect(
      prisma.franchiseAuditLog.update({
        where: { id: first.id },
        data: { action: 'franchise.forged' },
      }),
    ).rejects.toThrow(/AUDIT_APPEND_ONLY/);
    await expect(
      prisma.franchiseAuditLog.delete({ where: { id: first.id } }),
    ).rejects.toThrow(/AUDIT_IN_TERM/);
    await expect(
      prisma.$executeRawUnsafe('TRUNCATE "franchise_audit_logs"'),
    ).rejects.toThrow(/AUDIT_APPEND_ONLY/);

    const forged = await prisma.franchiseAuditLog.create({
      data: {
        franchiseId,
        actorUserId: ownerId,
        action: 'franchise.updated',
        targetType: 'franchise',
        hash: 'forged',
        chainSeq: BigInt(999),
      },
    });
    expect(forged.hash).toBeNull();
    expect(forged.chainSeq).toBeNull();
    expect(await chain.sealFranchise(franchiseId)).toBe(1);
  });

  it('names a tampered row', async () => {
    const [row] = await prisma.franchiseAuditLog.findMany({
      where: { franchiseId },
      orderBy: { chainSeq: 'asc' },
      skip: 2,
      take: 1,
    });
    await prisma.$transaction([
      prisma.$queryRaw`SELECT set_config('luna.audit_maintenance', 'on', true)`,
      prisma.$executeRaw`UPDATE "franchise_audit_logs" SET "action" = 'franchise.forged' WHERE "id" = ${row.id}`,
    ]);
    const report = await chain.verifyFranchise(franchiseId);
    expect(report).toMatchObject({
      ok: false,
      firstBrokenId: row.id,
      reason: 'hash_mismatch',
    });
  });
});
