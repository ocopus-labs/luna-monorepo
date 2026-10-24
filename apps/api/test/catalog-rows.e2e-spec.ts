// CAT-1 acceptance (foundations plan §3.3/§3.4), against a REAL database
// (pos_test): the relational catalog tables' SQL-only constraints, which
// schema.prisma can't express, and the CatalogScope CTE.
//
// - catalogs: exactly one owner (business XOR franchise), price policy and
//   band checks, one catalog per business / per franchise.
// - catalog_items: live barcodes/SKUs unique per catalog, archived ones free
//   theirs; ids are composite per catalog (same id in two catalogs is fine).
// - catalog_option_groups: legacy slot CHECK and one inline group per slot.
// - CatalogScope: a franchise member reads its local + brand catalog, an
//   unrelated business only its own; the scoped statement really runs.
//
// Opt-in, and it refuses any database but pos_test:
//
//   DATABASE_URL=<pos_test url> pnpm --filter api exec jest \
//     --config ./test/jest-e2e.json test/catalog-rows.e2e-spec.ts
import { Logger } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { randomUUID } from 'crypto';
import { PrismaService } from 'src/modules/prisma/prisma.service';
import { withCatalogScope } from 'src/modules/catalog';

const url = process.env.DATABASE_URL ?? '';
const enabled = /\/pos_test(\?|$)/.test(url);
const d = enabled ? describe : describe.skip;

d('relational catalog tables (CAT-1) on pos_test', () => {
  let prisma: PrismaService;
  const run = randomUUID().slice(0, 8);
  const ownerId = randomUUID();
  const franchiseId = randomUUID();
  const memberId = randomUUID(); // business in the franchise
  const otherId = randomUUID(); // unrelated business
  const brandCatalog = randomUUID();
  const memberCatalog = randomUUID();
  const otherCatalog = randomUUID();

  /** The Postgres error a statement fails with (constraint name / code). */
  const failure = async (p: Promise<unknown>) => {
    try {
      await p;
    } catch (e) {
      const meta = (e as { meta?: Record<string, unknown> }).meta ?? {};
      return JSON.stringify(meta) + String((e as Error).message);
    }
    throw new Error('expected the statement to fail');
  };

  const business = (id: string, inFranchise: boolean) =>
    prisma.business.create({
      data: {
        id,
        name: `Cat1 ${run}`,
        slug: `cat1-${id.slice(0, 8)}-${run}`,
        ownerId,
        address: {},
        contact: {},
        businessInfo: {},
        settings: {},
        ...(inFranchise ? { franchiseId } : {}),
      },
    });

  beforeAll(async () => {
    Logger.overrideLogger(['error']);
    prisma = new PrismaService();
    await prisma.$connect();
    await prisma.user.create({
      data: { id: ownerId, email: `cat1-${run}@example.test`, name: 'Owner' },
    });
    await prisma.franchise.create({
      data: {
        id: franchiseId,
        name: `Brand ${run}`,
        slug: `brand-${run}`,
        ownerId,
      },
    });
    await business(memberId, true);
    await business(otherId, false);
    await prisma.catalog.createMany({
      data: [
        { id: brandCatalog, franchiseId, currency: 'INR' },
        { id: memberCatalog, businessId: memberId },
        { id: otherCatalog, businessId: otherId },
      ],
    });
    for (const c of [brandCatalog, memberCatalog, otherCatalog]) {
      await prisma.catalogCategory.create({
        data: { catalogId: c, id: 'cat-1', name: 'Mains' },
      });
    }
  });

  afterAll(async () => {
    if (!prisma) return;
    // Business delete cascades its catalog; the brand catalog blocks the
    // franchise delete (RESTRICT), so it goes first.
    await prisma.catalog.deleteMany({ where: { id: brandCatalog } });
    await prisma.business.deleteMany({
      where: { id: { in: [memberId, otherId] } },
    });
    await prisma.franchise.deleteMany({ where: { id: franchiseId } });
    await prisma.user.deleteMany({ where: { id: ownerId } });
    await prisma.$disconnect();
  });

  describe('catalogs', () => {
    it('needs exactly one owner', async () => {
      expect(await failure(prisma.catalog.create({ data: {} }))).toContain(
        'catalogs_owner_check',
      );
      expect(
        await failure(
          prisma.$executeRaw`INSERT INTO catalogs (id, business_id, franchise_id, currency, updated_at)
            VALUES (${randomUUID()}, ${otherId}, ${franchiseId}, 'INR', now())`,
        ),
      ).toContain('catalogs_owner_check');
      // LOC-1: a brand catalog needs its currency.
      expect(
        await failure(
          prisma.$executeRaw`UPDATE catalogs SET currency = NULL WHERE id = ${brandCatalog}`,
        ),
      ).toContain('catalogs_brand_currency_check');
    });

    it('is one per business and one per franchise', async () => {
      expect(
        await failure(
          prisma.catalog.create({ data: { businessId: memberId } }),
        ),
      ).toMatch(/P2002|Unique constraint/);
      expect(
        await failure(prisma.catalog.create({ data: { franchiseId } })),
      ).toMatch(/P2002|Unique constraint/);
    });

    it('checks the price policy and band', async () => {
      const set = (policy: string, pct: number | null) =>
        prisma.$executeRaw`UPDATE catalogs SET price_policy = ${policy},
          price_band_pct = ${pct} WHERE id = ${brandCatalog}`;
      expect(await failure(set('loose', null))).toContain(
        'catalogs_price_policy_check',
      );
      expect(await failure(set('band', null))).toContain(
        'catalogs_price_band_pct_check',
      );
      expect(await failure(set('band', 150))).toContain(
        'catalogs_price_band_pct_check',
      );
      await expect(set('band', 10)).resolves.toBe(1);
      await expect(set('locked', null)).resolves.toBe(1);
      await expect(set('free', null)).resolves.toBe(1);
    });
  });

  describe('catalog_items', () => {
    const item = (catalogId: string, id: string, extra: object = {}) =>
      prisma.catalogItem.create({
        data: {
          catalogId,
          id,
          categoryId: 'cat-1',
          name: id,
          price: '10.5',
          ...extra,
        },
      });

    it('keys ids per catalog, keeps money exact and needs a real category', async () => {
      await item(memberCatalog, 'same-id', { price: '199.9999' });
      await item(otherCatalog, 'same-id');
      const row = await prisma.catalogItem.findUniqueOrThrow({
        where: { catalogId_id: { catalogId: memberCatalog, id: 'same-id' } },
      });
      expect(row.price.toString()).toBe('199.9999');
      expect(
        await failure(item(memberCatalog, 'orphan', { categoryId: 'nope' })),
      ).toMatch(/catalog_items_catalog_id_category_id_fkey|P2003|Foreign key/);
    });

    it('keeps live barcodes and SKUs unique per catalog; archive frees them', async () => {
      await item(memberCatalog, 'bc-1', { barcode: '8901', sku: 'SKU-1' });
      expect(
        await failure(item(memberCatalog, 'bc-2', { barcode: '8901' })),
      ).toMatch(/catalog_items_catalog_id_barcode_key|P2002|Unique/);
      expect(
        await failure(item(memberCatalog, 'bc-3', { sku: 'SKU-1' })),
      ).toMatch(/catalog_items_catalog_id_sku_key|P2002|Unique/);
      // Same code in another catalog is fine.
      await item(otherCatalog, 'bc-1', { barcode: '8901', sku: 'SKU-1' });
      // Archived rows free their codes.
      await prisma.catalogItem.update({
        where: { catalogId_id: { catalogId: memberCatalog, id: 'bc-1' } },
        data: { archivedAt: new Date() },
      });
      await item(memberCatalog, 'bc-4', { barcode: '8901', sku: 'SKU-1' });
    });
  });

  describe('catalog_option_groups', () => {
    it('checks the legacy slot and keeps one inline group per slot', async () => {
      await prisma.catalogItem.create({
        data: {
          catalogId: memberCatalog,
          id: 'dosa',
          categoryId: 'cat-1',
          name: 'Dosa',
          price: 80,
        },
      });
      const group = (id: string, slot: string | null, owner: string | null) =>
        prisma.catalogOptionGroup.create({
          data: {
            catalogId: memberCatalog,
            id,
            name: id,
            legacySlot: slot,
            ownerItemId: owner,
          },
        });
      await group('inl:dosa:sizes', 'sizes', 'dosa');
      expect(await failure(group('dup', 'sizes', 'dosa'))).toMatch(
        /catalog_option_groups_catalog_id_owner_item_id_legacy_slot_key|P2002|Unique/,
      );
      expect(await failure(group('bad-slot', 'toppings', 'dosa'))).toContain(
        'catalog_option_groups_legacy_slot_check',
      );
      expect(await failure(group('no-owner', 'addOns', null))).toContain(
        'catalog_option_groups_legacy_slot_check',
      );
      // Library groups: no owner, no slot, any number.
      await group('lib-1', null, null);
      await group('lib-2', null, null);
    });
  });

  describe('outlet rows', () => {
    it('checks override target kinds, POS tab types and code scopes', async () => {
      expect(
        await failure(
          prisma.catalogOutletOverride.create({
            data: {
              businessId: memberId,
              catalogId: brandCatalog,
              targetKind: 'category',
              targetId: 'x',
            },
          }),
        ),
      ).toContain('catalog_outlet_overrides_target_kind_check');
      expect(
        await failure(
          prisma.catalogPosTab.create({
            data: {
              businessId: memberId,
              id: 't1',
              catalogId: memberCatalog,
              type: 'shelf',
              referenceId: 'cat-1',
            },
          }),
        ),
      ).toContain('catalog_pos_tabs_type_check');
      expect(
        await failure(
          prisma.catalogCode.create({
            data: {
              scopeKey: memberId,
              kind: 'sku',
              code: 'A',
              catalogId: memberCatalog,
              targetKind: 'item',
              targetId: 'bc-4',
            },
          }),
        ),
      ).toContain('catalog_codes_scope_key_check');
      await prisma.catalogCode.create({
        data: {
          scopeKey: `b:${memberId}`,
          kind: 'sku',
          code: 'A',
          catalogId: memberCatalog,
          targetKind: 'item',
          targetId: 'bc-4',
        },
      });
    });
  });

  describe('outlet service rows', () => {
    it('only take a staff member or resource of the same business', async () => {
      await prisma.catalogItem.create({
        data: {
          catalogId: memberCatalog,
          id: 'cut',
          categoryId: 'cat-1',
          name: 'Cut',
          price: 300,
        },
      });
      const otherMember = await prisma.businessUser.create({
        data: { businessId: otherId, userId: ownerId, role: 'staff' },
      });
      const ownMember = await prisma.businessUser.create({
        data: { businessId: memberId, userId: ownerId, role: 'staff' },
      });
      const otherChair = await prisma.resource.create({
        data: { businessId: otherId, name: `Chair ${run}` },
      });
      const ownChair = await prisma.resource.create({
        data: { businessId: memberId, name: `Chair ${run}` },
      });
      const staff = (businessUserId: string) =>
        prisma.catalogItemServiceStaff.create({
          data: {
            businessId: memberId,
            catalogId: memberCatalog,
            itemId: 'cut',
            businessUserId,
          },
        });
      const resource = (resourceId: string) =>
        prisma.catalogItemServiceResource.create({
          data: {
            businessId: memberId,
            catalogId: memberCatalog,
            itemId: 'cut',
            resourceId,
          },
        });
      expect(await failure(staff(otherMember.id))).toMatch(
        /catalog_item_service_staff_business_user_id_business_id_fkey|P2003|Foreign key/,
      );
      expect(await failure(resource(otherChair.id))).toMatch(
        /catalog_item_service_resources_resource_id_business_id_fkey|P2003|Foreign key/,
      );
      await staff(ownMember.id);
      await resource(ownChair.id);
    });
  });

  describe('CatalogScope', () => {
    const scoped = (businessId: string) =>
      prisma.$queryRaw<{ id: string }[]>(
        withCatalogScope(
          businessId,
          Prisma.sql`SELECT s.id FROM catalog_scope s ORDER BY s.id`,
        ),
      );

    it('a franchise member reads its local and the brand catalog', async () => {
      const ids = (await scoped(memberId)).map((r) => r.id).sort();
      expect(ids).toEqual([brandCatalog, memberCatalog].sort());
    });

    it('an unrelated business reads only its own', async () => {
      expect((await scoped(otherId)).map((r) => r.id)).toEqual([otherCatalog]);
    });

    it('scopes a real item read', async () => {
      const read = (businessId: string) =>
        prisma.$queryRaw<{ catalog_id: string }[]>(
          withCatalogScope(
            businessId,
            Prisma.sql`SELECT i.catalog_id FROM catalog_items i
              JOIN catalog_scope s ON s.id = i.catalog_id
              WHERE i.id = ${'same-id'}`,
          ),
        );
      expect((await read(memberId)).map((r) => r.catalog_id)).toEqual([
        memberCatalog,
      ]);
      expect((await read(otherId)).map((r) => r.catalog_id)).toEqual([
        otherCatalog,
      ]);
      expect(await read(randomUUID())).toEqual([]);
    });
  });
});
