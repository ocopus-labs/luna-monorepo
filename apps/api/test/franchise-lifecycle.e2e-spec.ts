// RX-35 "F3 outlet lifecycle" acceptance, against a REAL database (pos_test):
//
// - A join code is stored only as a keyed hash; the franchisee previews the
//   consent, joins with the HQ access it chose, the code can't be used twice,
//   HQ gets nothing at a console outlet and MANAGER once the owner opts in,
//   the brand catalog enters the outlet's menu (revision bump), and every
//   step is audited on both sides.
// - Leaving is immediate: HQ's mapping is gone, the brand items leave the
//   menu with a revision bump.
// - A new outlet created under the brand copies nothing from a sibling
//   (never-copy list: GSTIN / tax registration, invoice prefix and counters,
//   gateway credentials).
// - A self-serve ownership transfer of a company outlet to a franchisee:
//   owner, relation and HQ access move, the previous owner is removed, the
//   code is single use.
//
// Opt-in, and it refuses any database but pos_test:
//
//   DATABASE_URL=<pos_test url> pnpm --filter api exec jest \
//     --config ./test/jest-e2e.json test/franchise-lifecycle.e2e-spec.ts
import { HttpException, Logger } from '@nestjs/common';
import { createHash, randomUUID } from 'crypto';
import { PrismaService } from 'src/modules/prisma/prisma.service';
import { MenuService } from 'src/modules/menu/menu.service';
import {
  BrandCatalogRepository,
  CatalogReader,
  CatalogRepository,
} from 'src/modules/catalog';
import { loadHeads } from 'src/modules/catalog/catalog-rows.store';
import { BusinessService } from 'src/modules/business/business.service';
import { FranchiseService } from 'src/modules/franchise/franchise.service';
import { BrandCatalogService } from 'src/modules/franchise/brand-catalog.service';
import { OutletLifecycleService } from 'src/modules/franchise/outlet-lifecycle.service';
import { resolveBusinessMembership } from 'src/lib/common/utils/business-membership.util';
import { hqScope } from 'src/lib/franchise';
import { purgeBusinesses } from './helpers/golden-cleanup';
import { deleteTestFranchiseAuditRows } from './helpers/audit-maintenance';
import { coverOutlets } from './helpers/franchise-coverage';

const url = process.env.DATABASE_URL ?? '';
const enabled = /\/pos_test(\?|$)/.test(url);
const d = enabled ? describe : describe.skip;

async function codeOf(p: Promise<unknown>): Promise<string | undefined> {
  try {
    await p;
  } catch (e) {
    if (e instanceof HttpException) {
      const body = e.getResponse() as { code?: string };
      return typeof body === 'object' ? body.code : undefined;
    }
    throw e;
  }
  return 'resolved';
}

d('RX-35 outlet lifecycle on pos_test', () => {
  jest.setTimeout(120_000);
  let prisma: PrismaService;
  let franchises: FranchiseService;
  let lifecycle: OutletLifecycleService;
  let brand: BrandCatalogService;
  let menu: MenuService;
  const run = randomUUID().slice(0, 8);
  const hq = randomUUID();
  const fran = randomUUID();
  const buyer = randomUUID();
  const franOutlet = randomUUID();
  const sibling = randomUUID();
  const sold = randomUUID();
  const created: string[] = [];
  let franchiseId = '';
  let brandItem = '';
  const email = (who: string) => `rx35-${who}-${run}@example.test`;

  const revisionOf = async (businessId: string) =>
    (await loadHeads(prisma, businessId))[0]?.revision ?? 0;
  const menuIds = async (businessId: string) =>
    (await menu.getMenu(businessId)).items.map((i) => i.id);
  const roleOf = async (user: string, business: string) =>
    (await resolveBusinessMembership(prisma, user, business))?.role ?? null;

  beforeAll(async () => {
    Logger.overrideLogger(['error']);
    prisma = new PrismaService();
    await prisma.$connect();
    const emitter = { emit: () => true };
    const repo = new CatalogRepository(prisma);
    const brandRepo = new BrandCatalogRepository(prisma, repo);
    menu = new MenuService(
      prisma,
      { uploadImage: () => Promise.resolve({ url: 'x' }) } as never,
      {
        saveLegacyIngredients: () => Promise.resolve(undefined),
        deleteForMenuItem: () => Promise.resolve(undefined),
        deleteForOptions: () => Promise.resolve(undefined),
      } as never,
      { create: () => Promise.resolve(undefined) } as never,
      emitter as never,
      repo,
      new CatalogReader(prisma),
      brandRepo,
    );
    const businessService = new BusinessService(
      prisma,
      {} as never,
      {
        startBusinessPlan: () => Promise.resolve({ kind: 'free' }),
      } as never,
      {} as never,
      { del: () => Promise.resolve(undefined) } as never,
      emitter as never,
      repo,
    );
    franchises = new FranchiseService(
      prisma,
      businessService,
      {
        checkMultiLocationAccess: () => Promise.resolve({ allowed: true }),
      } as never,
      {} as never,
      undefined,
      emitter as never,
      repo,
    );
    brand = new BrandCatalogService(
      franchises,
      brandRepo,
      menu,
      emitter as never,
    );
    lifecycle = new OutletLifecycleService(
      prisma,
      franchises,
      { handleOwnershipTransfer: () => Promise.resolve() } as never,
      undefined,
      undefined,
      emitter as never,
      undefined,
    );

    await prisma.user.createMany({
      data: [
        { id: hq, email: email('hq'), name: 'HQ' },
        { id: fran, email: email('fran'), name: 'Franchisee' },
        { id: buyer, email: email('buyer'), name: 'Buyer' },
      ],
    });
    const biz = (id: string, ownerId: string, settings: object = {}) =>
      prisma.business.create({
        data: {
          id,
          name: `RX35 ${run}`,
          slug: `rx35-${id.slice(0, 8)}-${run}`,
          type: 'retail',
          ownerId,
          address: {},
          contact: {},
          businessInfo: {},
          settings,
        },
      });
    await biz(franOutlet, fran);
    await biz(sibling, hq, {
      tax: { gstin: '27AAAPZ1234C1Z5', invoicePrefix: 'ZETA' },
      paymentCredentials: { razorpay: { keyId: 'rzp_test_x' } },
    });
    await biz(sold, hq);
    for (const [b, u] of [
      [franOutlet, fran],
      [sibling, hq],
      [sold, hq],
    ]) {
      await prisma.businessUser.create({
        data: { businessId: b, userId: u, role: 'restaurant_owner' },
      });
    }
    await prisma.invoiceCounter.create({
      data: { businessId: sibling, financialYear: '2026-27', lastNumber: 41 },
    });

    // RX-36: HQ writes need an outlet on Enterprise.
    await coverOutlets(prisma, [sibling]);
    const f = await franchises.create({ name: `Zeta ${run}`, draft: true }, hq);
    franchiseId = f.id;
    await franchises.addBusiness(franchiseId, { businessId: sibling }, hq);
    await franchises.addBusiness(franchiseId, { businessId: sold }, hq);
    await brand.create(franchiseId, 'INR', hq);
    const cat = await brand.createCategory(franchiseId, { name: 'Tees' }, hq);
    brandItem = (
      await brand.createItem(
        franchiseId,
        { name: 'Brand tee', price: 499, categoryId: cat.id },
        hq,
      )
    ).id;
  });

  afterAll(async () => {
    if (!prisma) return;
    const all = [franOutlet, sibling, sold, ...created];
    await prisma.business.updateMany({
      where: { id: { in: all } },
      data: {
        franchiseId: null,
        franchiseRelation: null,
        hqAccess: null,
        franchiseJoinedAt: null,
      },
    });
    await purgeBusinesses(prisma, all);
    if (franchiseId) {
      await deleteTestFranchiseAuditRows(prisma, [franchiseId]);
      await prisma.catalog.deleteMany({ where: { franchiseId } });
      await prisma.franchise.deleteMany({ where: { id: franchiseId } });
    }
    await prisma.user.deleteMany({ where: { id: { in: [hq, fran, buyer] } } });
    await prisma.$disconnect();
  });

  it('a draft brand finishes once it has an outlet', async () => {
    const row = await franchises.complete(franchiseId, hq);
    expect(row.incomplete).toBe(false);
  });

  it('join code → consent → franchisee join (console), single use, audited both sides', async () => {
    const created = await lifecycle.createJoinCode(franchiseId, hq, {
      hqAccess: 'console',
    });
    const raw = created.code.replace('-', '');
    const stored = await prisma.franchiseInvite.findUniqueOrThrow({
      where: { id: created.id },
    });
    expect(stored.codeHash).not.toBe(
      createHash('sha256').update(raw).digest('hex'),
    );
    expect(JSON.stringify(stored)).not.toContain(raw);

    const consent = await lifecycle.previewJoin(fran, created.code);
    expect(consent.businesses.map((b) => b.id)).toEqual([franOutlet]);
    expect(consent.hqNeverSees).toContain('guests');

    const before = await revisionOf(franOutlet);
    expect(await menuIds(franOutlet)).not.toContain(brandItem);
    // HQ can't join a business it doesn't own with the code.
    expect(
      await codeOf(
        lifecycle.acceptJoin(
          hq,
          { code: raw, businessId: franOutlet, hqAccess: 'manager' },
          {},
        ),
      ),
    ).toBe('OUTLET_OWNER_REQUIRED');
    const joined = await lifecycle.acceptJoin(
      fran,
      { code: raw, businessId: franOutlet, hqAccess: 'console' },
      {},
    );
    expect(joined).toMatchObject({
      relation: 'franchisee',
      hqAccess: 'console',
    });
    expect(await revisionOf(franOutlet)).toBeGreaterThan(before);
    expect(await menuIds(franOutlet)).toContain(brandItem);
    // Console: HQ has no outlet role there.
    expect(await roleOf(hq, franOutlet)).toBeNull();
    expect(
      await codeOf(
        lifecycle.acceptJoin(
          fran,
          { code: raw, businessId: franOutlet, hqAccess: 'console' },
          {},
        ),
      ),
    ).toBe('FRANCHISE_JOIN_CODE_INVALID');

    const actions = (
      await prisma.franchiseAuditLog.findMany({
        where: { franchiseId, businessId: franOutlet },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      })
    ).map((r) => r.action);
    expect(actions).toEqual(['franchise.outlet_joined']);
    expect(
      await prisma.auditLog.count({
        where: { businessId: franOutlet, action: 'franchise.outlet_linked' },
      }),
    ).toBe(1);
  });

  it('the franchisee opts HQ in to manager, and HQ reads it through hqScope', async () => {
    await lifecycle.setHqAccess(franOutlet, fran, 'manager');
    expect(await roleOf(hq, franOutlet)).toBe('manager');
    const scope = await hqScope(prisma, franchiseId, hq);
    expect(scope.ids).toContain(franOutlet);
    // HQ (FRANCHISE_OWNER-level through the brand elsewhere) can't flip it.
    expect(await codeOf(lifecycle.setHqAccess(franOutlet, hq, 'console'))).toBe(
      'OUTLET_OWNER_REQUIRED',
    );
  });

  it('a new outlet under the brand copies nothing on the never-copy list', async () => {
    const outlet = await franchises.createBusiness(
      franchiseId,
      {
        name: `RX35 new ${run}`,
        type: 'retail',
        address: { street: '1 MG Road', country: 'IN' },
        contact: { email: email('new-outlet'), phone: '9999999999' },
        settings: { currency: 'INR', timezone: 'Asia/Kolkata' },
      } as never,
      hq,
    );
    created.push(outlet.id);
    const row = await prisma.business.findUniqueOrThrow({
      where: { id: outlet.id },
    });
    const settings = row.settings as Record<string, unknown>;
    expect(JSON.stringify(settings)).not.toMatch(/27AAAPZ1234C1Z5|ZETA|rzp_/);
    expect(settings.paymentCredentials).toBeUndefined();
    expect(
      await prisma.invoiceCounter.count({ where: { businessId: outlet.id } }),
    ).toBe(0);
    expect(row).toMatchObject({
      franchiseId,
      franchiseRelation: 'company',
      hqAccess: 'manager',
    });
    // It sells the brand items (linked, never copied).
    expect(await menuIds(outlet.id)).toContain(brandItem);
    expect(
      await prisma.franchiseAuditLog.count({
        where: { franchiseId, action: 'franchise.outlet_created' },
      }),
    ).toBe(1);
  });

  it('leaving is immediate: HQ loses the outlet and the brand items leave the menu', async () => {
    const before = await revisionOf(franOutlet);
    const out = await lifecycle.leave(franOutlet, fran);
    expect(out).toEqual({ left: true, franchiseId });
    expect(await roleOf(hq, franOutlet)).toBeNull();
    expect((await hqScope(prisma, franchiseId, hq)).ids).not.toContain(
      franOutlet,
    );
    expect(await revisionOf(franOutlet)).toBeGreaterThan(before);
    expect(await menuIds(franOutlet)).not.toContain(brandItem);
    const row = await prisma.business.findUniqueOrThrow({
      where: { id: franOutlet },
    });
    expect(row).toMatchObject({
      franchiseId: null,
      franchiseRelation: null,
      hqAccess: null,
      franchiseJoinedAt: null,
      configSource: 'local',
    });
    expect(
      await prisma.auditLog.count({
        where: { businessId: franOutlet, action: 'franchise.outlet_unlinked' },
      }),
    ).toBe(1);
  });

  it('self-serve transfer: a company outlet becomes the buyer’s franchise outlet; HQ is removed; single use', async () => {
    const t = await lifecycle.startTransfer(sold, hq, email('buyer'));
    // Someone else signed in can't use it.
    expect(await codeOf(lifecycle.previewTransfer(fran, t.code))).toBe(
      'OUTLET_TRANSFER_INVALID',
    );
    const consent = await lifecycle.previewTransfer(buyer, t.code);
    expect(consent.relationAfter).toBe('franchisee');
    const out = await lifecycle.acceptTransfer(
      buyer,
      { code: t.code, hqAccess: 'console' },
      {},
    );
    expect(out).toMatchObject({ relation: 'franchisee', hqAccess: 'console' });
    const row = await prisma.business.findUniqueOrThrow({
      where: { id: sold },
    });
    expect(row).toMatchObject({
      ownerId: buyer,
      franchiseId,
      franchiseRelation: 'franchisee',
      hqAccess: 'console',
    });
    expect(await roleOf(buyer, sold)).toBe('restaurant_owner');
    // HQ's seat is gone and console gives it nothing through the brand.
    expect(await roleOf(hq, sold)).toBeNull();
    expect(
      await codeOf(lifecycle.acceptTransfer(buyer, { code: t.code }, {})),
    ).toBe('OUTLET_TRANSFER_INVALID');
    const audit = await prisma.franchiseAuditLog.findMany({
      where: { franchiseId, businessId: sold },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    });
    expect(audit.map((r) => r.action)).toEqual([
      'franchise.outlet_added',
      'franchise.outlet_transfer_started',
      'franchise.outlet_transferred',
    ]);
    expect(JSON.stringify(audit)).not.toMatch(/example\.test/);
    const tenant = await prisma.auditLog.findMany({
      where: { businessId: sold },
    });
    expect(tenant.map((r) => r.action)).toEqual(
      expect.arrayContaining([
        'business.ownership_transfer_started',
        'business.ownership_transferred',
      ]),
    );
    expect(JSON.stringify(tenant)).not.toMatch(/example\.test/);
  });
});
