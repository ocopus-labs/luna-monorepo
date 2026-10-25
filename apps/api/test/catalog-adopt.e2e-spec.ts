// CAT-8b acceptance (foundations plan §3.3, §3.8 "CAT-8"), against a REAL
// database (pos_test):
//
// - adopt into brand: an outlet's own item X → brand item Y, one
//   transaction: X archived (same id, history untouched), recipes (base +
//   option recipes, mapped by name) re-pointed, stock states recomputed,
//   favorites moved, the alias written, the outlet's revision bumped (price
//   book of the new revision has Y, not X);
// - the dry run reports exactly that and writes nothing;
// - reports group X under Y through the alias (item sales live and rolled
//   from sales_daily_items, category sales, report builder) with identical
//   totals; sales_daily rows unchanged;
// - refusals: other currency, Y out of scope (another brand), outlet not in
//   the franchise (404), non-HQ (403), franchisee without manager access
//   (403), unmapped option recipe, combo component: nothing written;
// - deprecated sync-menu / menu-template = "link to brand" (bumps, no copy);
// - F3 "create outlet under the franchise" links it to the brand (no copy);
// - brand POS tabs survive outlet writes, are scoped to their outlet and
//   go when the outlet leaves.
//
// Opt-in, and it refuses any database but pos_test:
//
//   DATABASE_URL=<pos_test url> pnpm --filter api exec jest \
//     --config ./test/jest-e2e.json test/catalog-adopt.e2e-spec.ts --forceExit
import { HttpException, Logger } from '@nestjs/common';
import { randomUUID } from 'crypto';
import { PrismaService } from 'src/modules/prisma/prisma.service';
import { MenuService } from 'src/modules/menu/menu.service';
import type { MenuResponse } from 'src/modules/menu/interfaces';
import {
  BrandCatalogRepository,
  CatalogAdoptRepository,
  CatalogReader,
  CatalogRepository,
} from 'src/modules/catalog';
import {
  loadHeads,
  syncBrandPosTabsInTx,
} from 'src/modules/catalog/catalog-rows.store';
import { FranchiseService } from 'src/modules/franchise/franchise.service';
import { BrandCatalogService } from 'src/modules/franchise/brand-catalog.service';
import { StockAvailabilityService } from 'src/modules/inventory/stock-availability.service';
import type { PriceBook } from 'src/lib/sync/price-book';
import { categorySales, itemSales, recomputeSalesDay } from 'src/lib/reporting';
import {
  totalsSql,
  type BuilderSpec,
} from 'src/modules/analytics/reports/report-builder.sql';
import { purgeBusinesses } from './helpers/golden-cleanup';
import { coverFranchises } from './helpers/franchise-coverage';

const url = process.env.DATABASE_URL ?? '';
const enabled = /\/pos_test(\?|$)/.test(url);
const d = enabled ? describe : describe.skip;

async function codeOf(p: Promise<unknown>): Promise<{
  status: number;
  code?: string;
  details?: Record<string, unknown>;
}> {
  try {
    await p;
  } catch (e) {
    if (e instanceof HttpException) {
      const body = e.getResponse() as {
        code?: string;
        details?: Record<string, unknown>;
      };
      return {
        status: e.getStatus(),
        code: typeof body === 'object' ? body.code : undefined,
        details: typeof body === 'object' ? body.details : undefined,
      };
    }
    throw e;
  }
  throw new Error('expected a rejection');
}

d(
  'CAT-8b adopt into brand, aliases, link to brand, brand POS tabs on pos_test',
  () => {
    jest.setTimeout(300_000);
    let prisma: PrismaService;
    let menu: MenuService;
    let repo: CatalogRepository;
    let brand: BrandCatalogService;
    let franchises: FranchiseService;
    const events: Array<[string, unknown]> = [];
    const run = randomUUID().slice(0, 8);
    const hq = randomUUID();
    const stranger = randomUUID(); // no franchise membership
    const cook = randomUUID(); // a staff member at A with favorites
    const brandF = randomUUID();
    const brandG = randomUUID();
    const outletA = randomUUID(); // company outlet, INR
    const outletB = randomUUID(); // company outlet, INR
    const franchisee = randomUUID(); // franchisee, console access
    const aed = randomUUID(); // member in AED
    const loner = randomUUID(); // not in any franchise
    const gOutlet = randomUUID();
    const created: string[] = [];
    const businesses = [outletA, outletB, franchisee, aed, loner, gOutlet];
    const flour = randomUUID();
    const DAY = '2026-09-10';
    let brandCat: string;
    let burgerY: string;
    let yLarge: string;
    let gItem: string;
    let localCat: string;
    let localX: string;
    let xLarge: string;
    let xRegular: string;
    let comboPart: string;
    let aedLocal: string;

    const business = (
      id: string,
      opts: {
        franchiseId?: string;
        relation?: 'company' | 'franchisee';
        currency?: string;
      } = {},
    ) =>
      prisma.business.create({
        data: {
          id,
          name: `Cat8b ${run}`,
          slug: `cat8b-${id.slice(0, 8)}-${run}`,
          type: 'restaurant',
          ownerId: hq,
          address: {},
          contact: {},
          businessInfo: {},
          settings: {},
          timezone: 'Asia/Kolkata',
          ...(opts.currency && { currency: opts.currency }),
          ...(opts.franchiseId && {
            franchiseId: opts.franchiseId,
            franchiseRelation: opts.relation ?? 'company',
            hqAccess: opts.relation === 'franchisee' ? 'console' : 'manager',
            franchiseJoinedAt: new Date(),
          }),
        },
      });

    const wire = async (businessId: string): Promise<MenuResponse> =>
      JSON.parse(
        JSON.stringify(await menu.getMenu(businessId)),
      ) as MenuResponse;
    const revisionOf = async (businessId: string) =>
      (await loadHeads(prisma, businessId))[0]?.revision ?? 0;
    const priceBook = async (businessId: string, revision: number) => {
      const [row] = await prisma.$queryRaw<{ pricing: PriceBook }[]>`
      SELECT pricing FROM menu_revisions
       WHERE business_id = ${businessId} AND revision = ${revision}`;
      return row?.pricing;
    };
    /** Everything an adopt may touch at A, for "nothing written" checks. */
    const snapshot = async (businessId: string) => ({
      revision: await revisionOf(businessId),
      recipes: await prisma.recipe.findMany({
        where: { businessId },
        orderBy: { id: 'asc' },
        select: { id: true, menuItemId: true, optionId: true, version: true },
      }),
      favorites: await prisma.staffFavorite.findMany({
        where: { businessId },
        orderBy: { id: 'asc' },
        select: { userId: true, menuItemId: true },
      }),
      aliases: await prisma.catalogItemAlias.findMany({
        where: { businessId },
      }),
      stock: await prisma.catalogStockState.findMany({
        where: { businessId },
        orderBy: [{ menuItemId: 'asc' }, { optionId: 'asc' }],
      }),
      items: await prisma.$queryRaw<
        Array<{ id: string; archived: boolean }>
      >`SELECT t.id, t.archived_at IS NOT NULL AS archived FROM catalog_items t
        JOIN catalogs c ON c.id = t.catalog_id WHERE c.business_id = ${businessId}
       ORDER BY t.id`,
    });
    const order = async (
      businessId: string,
      lines: Array<{
        menuItemId: string;
        name: string;
        categoryId: string;
        quantity: number;
        totalPrice: number;
      }>,
      at: Date,
    ) => {
      const total = lines.reduce((s, l) => s + l.totalPrice, 0);
      await prisma.order.create({
        data: {
          orderNumber: `C8B-${randomUUID().slice(0, 8)}`,
          status: 'completed',
          paymentStatus: 'paid',
          businessId,
          orderType: 'takeaway',
          customerInfo: {},
          items: lines,
          pricing: { subtotal: total, total },
          timestamps: {},
          currency: 'INR',
          createdAt: at,
          invoicedAt: at,
        },
      });
    };

    beforeAll(async () => {
      Logger.overrideLogger(['error']);
      prisma = new PrismaService();
      await prisma.$connect();
      const emitter = {
        emit: (name: string, e: unknown) => events.push([name, e]),
      };
      repo = new CatalogRepository(prisma);
      const brandRepo = new BrandCatalogRepository(prisma, repo);
      menu = new MenuService(
        prisma,
        {
          uploadImage: () => Promise.resolve({ url: 'https://cdn/x.webp' }),
        } as never,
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
      // F3: the franchise's "create outlet" reuses BusinessService.create; a
      // minimal stand-in that inserts the row as the real one does.
      const businessService = {
        create: async (
          dto: { name: string },
          ownerId: string,
          ctx: { franchiseId: string; configSource?: string },
        ) => {
          const id = randomUUID();
          created.push(id);
          return prisma.business.create({
            data: {
              id,
              name: dto.name,
              slug: `cat8b-new-${id.slice(0, 8)}-${run}`,
              type: 'restaurant',
              ownerId,
              address: {},
              contact: {},
              businessInfo: {},
              settings: {},
              franchiseId: ctx.franchiseId,
              franchiseRelation: 'company',
              hqAccess: 'manager',
              franchiseJoinedAt: new Date(),
              configSource: ctx.configSource ?? 'hybrid',
            },
          });
        },
      };
      franchises = new FranchiseService(
        prisma,
        businessService as never,
        {
          // RX-36: a brand with no outlet yet follows the create rule.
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
        prisma,
        repo,
        new CatalogAdoptRepository(repo),
        new StockAvailabilityService(prisma),
      );

      for (const [id, name] of [
        [hq, 'HQ'],
        [stranger, 'Stranger'],
        [cook, 'Cook'],
      ]) {
        await prisma.user.create({
          data: {
            id,
            email: `cat8b-${id.slice(0, 8)}-${run}@example.test`,
            name,
          },
        });
      }
      for (const id of [brandF, brandG]) {
        await prisma.franchise.create({
          data: {
            id,
            name: `Brand ${run}`,
            slug: `cat8b-${id.slice(0, 8)}-${run}`,
            ownerId: hq,
          },
        });
        await prisma.franchiseUser.create({
          data: { franchiseId: id, userId: hq, role: 'franchise_owner' },
        });
      }
      await business(outletA, { franchiseId: brandF });
      await business(outletB, { franchiseId: brandF });
      await business(franchisee, {
        franchiseId: brandF,
        relation: 'franchisee',
      });
      await business(aed, { franchiseId: brandF, currency: 'AED' });
      await business(loner);
      await business(gOutlet, { franchiseId: brandG });
      // RX-36: HQ writes need an outlet on Enterprise.
      await coverFranchises(prisma, [brandF, brandG]);

      // Brand catalogs: F has Y (sizes Large/Regular), G has its own item.
      await brand.create(brandF, 'INR', hq);
      await brand.create(brandG, 'INR', hq);
      brandCat = (await brand.createCategory(brandF, { name: 'Burgers' }, hq))
        .id;
      const y = await brand.createItem(
        brandF,
        {
          name: 'Brand burger',
          price: 200,
          categoryId: brandCat,
          modifiers: {
            sizes: [
              { name: 'Large', price: 50, sortOrder: 1 },
              { name: 'Regular', price: 0, sortOrder: 2 },
            ],
          },
        },
        hq,
      );
      burgerY = y.id;
      yLarge = y.modifiers.sizes.find((s) => s.name === 'Large')?.id ?? '';
      const gCat = (await brand.createCategory(brandG, { name: 'G' }, hq)).id;
      gItem = (
        await brand.createItem(
          brandG,
          { name: 'G burger', price: 150, categoryId: gCat },
          hq,
        )
      ).id;

      // Outlet A's own catalog: X (sizes large/regular, names differ in case),
      // a combo part, a quick group holding X.
      localCat = (await menu.createCategory(outletA, { name: 'House' }, hq)).id;
      const x = await menu.createItem(
        outletA,
        {
          name: 'House burger',
          price: 180,
          categoryId: localCat,
          modifiers: {
            sizes: [
              { name: 'large', price: 40, sortOrder: 1 },
              { name: 'Regular', price: 0, sortOrder: 2 },
            ],
          },
        },
        hq,
      );
      localX = x.id;
      xLarge = x.modifiers.sizes.find((s) => s.name === 'large')?.id ?? '';
      xRegular = x.modifiers.sizes.find((s) => s.name === 'Regular')?.id ?? '';
      comboPart = (
        await menu.createItem(
          outletA,
          { name: 'Fries', price: 60, categoryId: localCat },
          hq,
        )
      ).id;
      await menu.createItem(
        outletA,
        {
          name: 'Burger meal',
          price: 220,
          categoryId: localCat,
          isCombo: true,
          comboComponents: [
            { menuItemId: comboPart, quantity: 1, name: 'Fries' },
          ],
        },
        hq,
      );
      await menu.createGroup(
        outletA,
        { name: 'Specials', itemIds: [localX] },
        hq,
      );
      const aedCat = (await menu.createCategory(aed, { name: 'A' }, hq)).id;
      aedLocal = (
        await menu.createItem(
          aed,
          { name: 'AED burger', price: 20, categoryId: aedCat },
          hq,
        )
      ).id;

      // Stock: a flour item, X's base recipe and both size recipes.
      await prisma.inventoryItem.create({
        data: {
          id: flour,
          businessId: outletA,
          name: 'Flour',
          sku: `FL-${run}`,
          category: 'pantry',
          currentStock: 250,
          minimumStock: 0,
          unit: 'g',
          costPerUnit: 1,
          totalValue: 250,
          baseUnit: 'g',
          displayUnit: 'g',
          stockBase: 250,
          avgCostBase: 1,
        },
      });
      const recipe = async (optionId: string | null) => {
        const r = await prisma.recipe.create({
          data: {
            businessId: outletA,
            ownerType: optionId ? 'catalog_option' : 'catalog_item',
            menuItemId: localX,
            optionId,
            mode: optionId ? 'add' : 'base',
          },
        });
        await prisma.recipeLine.create({
          data: {
            businessId: outletA,
            recipeId: r.id,
            inventoryItemId: flour,
            qty: 100,
            unit: 'g',
            qtyBase: 100,
          },
        });
      };
      await recipe(null);
      await recipe(xLarge);
      await recipe(xRegular);
      await prisma.$transaction((tx) =>
        new StockAvailabilityService(prisma).recompute(
          tx,
          outletA,
          { menuItemIds: [localX] },
          5,
        ),
      );
      // Favorites: HQ has X only; the cook has X and Y (merged to one).
      await prisma.staffFavorite.createMany({
        data: [
          { userId: hq, businessId: outletA, menuItemId: localX },
          { userId: cook, businessId: outletA, menuItemId: localX },
          { userId: cook, businessId: outletA, menuItemId: burgerY },
        ],
      });
      // History: X sold on DAY (rolled) and today; Y sold today.
      await order(
        outletA,
        [
          {
            menuItemId: localX,
            name: 'House burger',
            categoryId: localCat,
            quantity: 2,
            totalPrice: 360,
          },
        ],
        new Date(`${DAY}T07:00:00Z`),
      );
      await order(
        outletA,
        [
          {
            menuItemId: localX,
            name: 'House burger',
            categoryId: localCat,
            quantity: 1,
            totalPrice: 180,
          },
          {
            menuItemId: burgerY,
            name: 'Brand burger',
            categoryId: brandCat,
            quantity: 3,
            totalPrice: 600,
          },
        ],
        new Date(),
      );
      await prisma.$transaction((tx) =>
        recomputeSalesDay(tx as never, outletA, DAY, 'Asia/Kolkata'),
      );
    });

    afterAll(async () => {
      if (!prisma) return;
      await purgeBusinesses(prisma, [...businesses, ...created]);
      await prisma.catalog.deleteMany({
        where: { franchiseId: { in: [brandF, brandG] } },
      });
      await prisma.franchise.deleteMany({
        where: { id: { in: [brandF, brandG] } },
      });
      await prisma.user.deleteMany({
        where: { id: { in: [hq, stranger, cook] } },
      });
      await prisma.$disconnect();
    });

    const input = (over: Record<string, unknown> = {}) => ({
      businessId: outletA,
      localItemId: localX,
      brandItemId: burgerY,
      ...over,
    });

    const liveWindow = () => ({
      start: new Date(Date.now() - 6 * 3600_000),
      end: new Date(Date.now() + 3600_000),
    });
    const reports = async () => {
      const live = await itemSales(prisma, {
        businessId: outletA,
        currency: 'INR',
        liveWindows: [liveWindow()],
        rolled: [DAY],
        limit: 50,
      });
      const cats = await categorySales(prisma, {
        businessId: outletA,
        currency: 'INR',
        liveWindows: [liveWindow()],
        rolled: [DAY],
        limit: 50,
      });
      const daily = await prisma.$queryRaw<unknown[]>`
      SELECT item_key, menu_item_id, quantity::text, item_value::text
        FROM sales_daily_items WHERE business_id = ${outletA} ORDER BY item_key`;
      return { live, cats, daily };
    };

    it('refuses non-HQ (403), a non-member outlet (404) and a franchisee without manager access (403)', async () => {
      expect(
        await codeOf(brand.previewAdopt(brandF, input(), stranger)),
      ).toMatchObject({ status: 403, code: 'FRANCHISE_ACCESS_DENIED' });
      expect(
        await codeOf(
          brand.previewAdopt(brandF, input({ businessId: loner }), hq),
        ),
      ).toMatchObject({ status: 404 });
      // G's outlet through F's route: not a member of F.
      expect(
        await codeOf(brand.adopt(brandF, input({ businessId: gOutlet }), hq)),
      ).toMatchObject({ status: 404 });
      expect(
        await codeOf(
          brand.previewAdopt(brandF, input({ businessId: franchisee }), hq),
        ),
      ).toMatchObject({ status: 403, code: 'FRANCHISE_ACCESS_DENIED' });
    });

    it('refuses other currency, out-of-scope, combo parts and unmapped option recipes, writing nothing', async () => {
      const before = await snapshot(outletA);
      const aedBefore = await snapshot(aed);
      const cur = await codeOf(
        brand.adopt(
          brandF,
          { businessId: aed, localItemId: aedLocal, brandItemId: burgerY },
          hq,
        ),
      );
      expect(cur).toMatchObject({ status: 409, code: 'CATALOG_ADOPT_REFUSED' });
      expect(
        (cur.details?.blockers as Array<{ code: string }>).map((b) => b.code),
      ).toContain('currency_mismatch');
      // Y of another brand (G) isn't in A's scope.
      const scope = await brand.previewAdopt(
        brandF,
        input({ brandItemId: gItem }),
        hq,
      );
      expect(scope.ok).toBe(false);
      expect(scope.plan.blockers.map((b) => b.code)).toEqual([
        'brand_item_out_of_scope',
      ]);
      expect(
        await codeOf(brand.adopt(brandF, input({ brandItemId: gItem }), hq)),
      ).toMatchObject({ status: 409, code: 'CATALOG_ADOPT_REFUSED' });
      // A combo component can't be adopted.
      const combo = await brand.previewAdopt(
        brandF,
        input({ localItemId: comboPart }),
        hq,
      );
      expect(combo.plan.blockers.map((b) => b.code)).toContain(
        'local_item_in_combo',
      );
      // An explicit mapping to a non-option, and an option with no match.
      const bad = await codeOf(
        brand.adopt(
          brandF,
          input({ optionMap: { [xRegular]: 'no-such-option' } }),
          hq,
        ),
      );
      expect(bad.status).toBe(409);
      const codes = (bad.details?.blockers as Array<{ code: string }>).map(
        (b) => b.code,
      );
      expect(codes).toEqual(
        expect.arrayContaining([
          'option_map_invalid',
          'option_recipe_unmapped',
        ]),
      );
      // Brand item hidden at A refuses too.
      const brandCatalogId =
        (
          await prisma.catalog.findUnique({
            where: { franchiseId: brandF },
          })
        )?.id ?? '';
      await prisma.$executeRaw`
        INSERT INTO catalog_outlet_overrides
          (business_id, catalog_id, target_kind, target_id, hidden, version, updated_at)
        VALUES (${outletA}, ${brandCatalogId}, 'item', ${burgerY}, true, 1, now())`;
      const hidden = await brand.previewAdopt(brandF, input(), hq);
      expect(hidden.plan.blockers.map((b) => b.code)).toEqual([
        'brand_item_hidden',
      ]);
      await prisma.$executeRaw`
        DELETE FROM catalog_outlet_overrides
         WHERE business_id = ${outletA} AND target_id = ${burgerY}`;
      // Outlet B's own item can't be adopted at A (A's write scope only).
      const bItemCat = (
        await menu.createCategory(outletB, { name: 'B side' }, hq)
      ).id;
      const bItem = (
        await menu.createItem(
          outletB,
          { name: 'B fries', price: 50, categoryId: bItemCat },
          hq,
        )
      ).id;
      const cross = await brand.previewAdopt(
        brandF,
        input({ localItemId: bItem }),
        hq,
      );
      expect(cross.plan.blockers.map((b) => b.code)).toEqual([
        'local_item_not_found',
      ]);
      expect(cross.plan.localItem).toBeNull();
      // A brand POS tab can only name the outlet's own brand catalog.
      const gCatalogId =
        (
          await prisma.catalog.findUnique({
            where: { franchiseId: brandG },
          })
        )?.id ?? '';
      await expect(
        prisma.$transaction((tx) =>
          syncBrandPosTabsInTx(
            tx,
            outletA,
            [],
            [
              {
                businessId: outletA,
                id: 'tab-foreign',
                catalogId: gCatalogId,
                type: 'category',
                referenceId: 'x',
                sortOrder: 0,
              },
            ],
            'upsert',
          ),
        ),
      ).rejects.toThrow(/outside the brand scope/);
      expect(
        await prisma.catalogPosTab.count({ where: { id: 'tab-foreign' } }),
      ).toBe(0);
      expect(await snapshot(outletA)).toEqual(before);
      expect(await snapshot(aed)).toEqual(aedBefore);
    });

    it('the dry run reports the adopt and writes nothing', async () => {
      const before = await snapshot(outletA);
      const reportBefore = await reports();
      const { ok, plan } = await brand.previewAdopt(brandF, input(), hq);
      expect(ok).toBe(true);
      expect(plan.blockers).toEqual([]);
      expect(plan.localItem).toMatchObject({
        id: localX,
        name: 'House burger',
      });
      expect(plan.brandItem).toMatchObject({
        id: burgerY,
        name: 'Brand burger',
      });
      expect(plan.revision).toEqual({
        current: before.revision,
        next: before.revision + 1,
      });
      // Base recipe as is; "large" → "Large" (same list, name match); the
      // Regular size has no Y option of that id, matched by name too.
      expect(
        plan.recipes.map((r) => [r.fromOptionId, r.toOptionId]).sort(),
      ).toEqual(
        [
          [null, null],
          [xLarge, yLarge],
          [xRegular, expect.any(String)],
        ].sort(),
      );
      expect(plan.favorites).toEqual({ moved: 1, merged: 1 });
      // What guests pay before and after, and the option names moved.
      expect(Number(plan.localItem?.price)).toBe(180);
      expect(Number(plan.brandItem?.price)).toBe(200);
      expect(
        plan.recipes
          .filter((r) => r.fromOptionId)
          .map((r) => [r.fromOptionName, r.toOptionName])
          .sort(),
      ).toEqual([
        ['Regular', 'Regular'],
        ['large', 'Large'],
      ]);
      expect(plan.openOrdersWithItem).toBe(0);
      expect(plan.groups).toHaveLength(1);
      expect(plan.stockStateItemIds).toEqual([localX, burgerY]);
      expect(await snapshot(outletA)).toEqual(before);
      expect(await reports()).toEqual(reportBefore);
    });

    it('adopts in one transaction: X archived with history kept, recipes/stock/favorites on Y, alias, revision bumped', async () => {
      const before = await snapshot(outletA);
      const reportBefore = await reports();
      const ordersBefore = await prisma.order.findMany({
        where: { businessId: outletA },
        orderBy: { id: 'asc' },
        select: { id: true, items: true },
      });
      expect(before.stock.some((s) => s.menuItemId === localX)).toBe(true);
      const yRegular = (await wire(outletA)).items
        .find((i) => i.id === burgerY)
        ?.modifiers?.sizes?.find((s) => s.name === 'Regular')?.id;
      events.length = 0;

      const out = await brand.adopt(brandF, input(), hq);
      expect(out.revision).toBe(before.revision + 1);

      const after = await snapshot(outletA);
      expect(after.revision).toBe(before.revision + 1);
      // X: same id, archived (never deleted).
      expect(after.items.find((i) => i.id === localX)).toEqual({
        id: localX,
        archived: true,
      });
      const m = await wire(outletA);
      expect(m.items.some((i) => i.id === localX)).toBe(false);
      expect(m.items.some((i) => i.id === burgerY)).toBe(true);
      expect((m.groups ?? [])[0].itemIds ?? []).not.toContain(localX);
      // Price book of the new revision: Y, not X; the old one still has X.
      const book = await priceBook(outletA, after.revision);
      const oldBook = await priceBook(outletA, before.revision);
      expect(JSON.stringify(book)).toContain(burgerY);
      expect(JSON.stringify(book)).not.toContain(localX);
      expect(JSON.stringify(oldBook)).toContain(localX);
      // Recipes re-pointed (same rows, version + 1), none left on X.
      const recipes = await prisma.recipe.findMany({
        where: { businessId: outletA },
        orderBy: { id: 'asc' },
      });
      expect(recipes.map((r) => r.id)).toEqual(before.recipes.map((r) => r.id));
      expect(recipes.every((r) => r.menuItemId === burgerY)).toBe(true);
      expect(recipes.map((r) => r.optionId).sort()).toEqual(
        [null, yLarge, yRegular].sort(),
      );
      expect(recipes.every((r) => r.version === 2)).toBe(true);
      // Stock states: X's gone, Y's computed (250 g / 100 g per portion).
      expect(after.stock.some((s) => s.menuItemId === localX)).toBe(false);
      const yBase = after.stock.find(
        (s) => s.menuItemId === burgerY && s.optionId === '',
      );
      expect(yBase && String(yBase.portions)).toMatch(/^2(\.0+)?$/);
      // Favorites: one per person, on Y.
      expect(
        after.favorites.map((f) => [f.userId, f.menuItemId]).sort(),
      ).toEqual(
        [
          [hq, burgerY],
          [cook, burgerY],
        ].sort(),
      );
      // Alias.
      expect(after.aliases).toEqual([
        expect.objectContaining({
          businessId: outletA,
          aliasId: localX,
          itemId: burgerY,
          createdBy: hq,
        }),
      ]);
      // History untouched.
      expect(
        await prisma.order.findMany({
          where: { businessId: outletA },
          orderBy: { id: 'asc' },
          select: { id: true, items: true },
        }),
      ).toEqual(ordersBefore);
      // catalog:changed for A after commit.
      expect(
        events.some(
          ([n, e]) =>
            n === 'catalog.changed' &&
            (e as { businessId: string }).businessId === outletA,
        ),
      ).toBe(true);

      // Reports group X under Y with identical totals; sales_daily untouched.
      const r = await reports();
      expect(r.daily).toEqual(reportBefore.daily);
      expect(r.live.totalQuantity).toBe(reportBefore.live.totalQuantity);
      expect(r.live.totalValue).toBe(reportBefore.live.totalValue);
      expect(r.live.items.map((i) => i.menuItemId)).toEqual([burgerY]);
      expect(r.live.items[0]).toMatchObject({ quantity: 6, value: 1140 });
      expect(reportBefore.live.items).toHaveLength(2);
      expect(r.cats.totalValue).toBe(reportBefore.cats.totalValue);
      expect(r.cats.categories.map((c) => c.categoryId)).toEqual([brandCat]);

      // Report builder: under the brand category filter, bill figures and
      // line figures both include X's history and reconcile.
      const spec = {
        businessId: outletA,
        currency: 'INR',
        timeZone: 'Asia/Kolkata',
        window: {
          start: new Date(`${DAY}T00:00:00Z`),
          end: new Date(Date.now() + 3600_000),
        },
        dimensions: [],
        metrics: ['grossSales', 'itemSales'],
        filters: { category: brandCat },
        sort: [],
        limit: 10,
      } as unknown as BuilderSpec;
      const [tot] = await prisma.$queryRaw<
        Array<{ gross: string; item_value: string }>
      >(totalsSql(spec));
      expect(Number(tot.item_value)).toBe(1140);
      expect(Number(tot.item_value)).toBeLessThanOrEqual(Number(tot.gross));
      expect(Number(tot.gross)).toBe(1140);

      // X can't come back as a live own item while its id is aliased.
      const revived = await codeOf(
        repo.write(outletA, (draft) => {
          draft.items.push({
            id: localX,
            name: 'House burger',
            price: 180,
            categoryId: localCat,
          } as never);
        }),
      );
      expect(revived).toMatchObject({
        status: 409,
        code: 'CATALOG_ID_COLLISION',
      });

      // Adopting again is refused (X archived and aliased).
      const again = await brand.previewAdopt(brandF, input(), hq);
      expect(again.plan.blockers.map((b) => b.code)).toEqual(
        expect.arrayContaining(['local_item_not_found', 'already_adopted']),
      );
    });

    it('brand POS tabs: an outlet lays out brand categories, they survive its writes, stay its own and go when it leaves', async () => {
      const own = (await menu.createCategory(outletB, { name: 'B own' }, hq))
        .id;
      await menu.savePOSLayout(
        outletB,
        {
          tabs: [
            { id: 'tab-own', type: 'category', referenceId: own, sortOrder: 1 },
            {
              id: 'tab-brand',
              type: 'category',
              referenceId: brandCat,
              sortOrder: 0,
            },
            // Another brand's category is not on B's menu: dropped.
            {
              id: 'tab-g',
              type: 'category',
              referenceId: 'no-such-category',
              sortOrder: 2,
            },
          ],
        } as never,
        hq,
      );
      const tabs = () =>
        prisma.catalogPosTab.findMany({
          where: { businessId: outletB },
          orderBy: { id: 'asc' },
          select: { id: true, catalogId: true, referenceId: true },
        });
      const brandId = (
        await prisma.catalog.findUnique({
          where: { franchiseId: brandF },
        })
      )?.id;
      const ownId = (
        await prisma.catalog.findUnique({
          where: { businessId: outletB },
        })
      )?.id;
      expect(await tabs()).toEqual([
        { id: 'tab-brand', catalogId: brandId, referenceId: brandCat },
        { id: 'tab-own', catalogId: ownId, referenceId: own },
      ]);
      expect((await wire(outletB)).posLayout?.tabs.map((t) => t.id)).toEqual([
        'tab-brand',
        'tab-own',
      ]);
      // Any other outlet write keeps the brand tab.
      const rev = await revisionOf(outletB);
      await menu.createItem(
        outletB,
        { name: 'B special', price: 10, categoryId: own },
        hq,
      );
      await menu.updateCategory(outletB, own, { name: 'B own 2' }, hq);
      expect(await revisionOf(outletB)).toBe(rev + 2);
      expect((await tabs()).map((t) => t.id)).toEqual(['tab-brand', 'tab-own']);
      // Reordering the brand tab alone is a write (revision moves).
      await menu.savePOSLayout(
        outletB,
        {
          tabs: [
            { id: 'tab-own', type: 'category', referenceId: own, sortOrder: 0 },
            {
              id: 'tab-brand',
              type: 'category',
              referenceId: brandCat,
              sortOrder: 5,
            },
          ],
        } as never,
        hq,
      );
      expect(await revisionOf(outletB)).toBe(rev + 3);
      expect(
        (await wire(outletB)).posLayout?.tabs.map((t) => [t.id, t.sortOrder]),
      ).toEqual([
        ['tab-own', 0],
        ['tab-brand', 5],
      ]);
      // A's layout is its own: B's tabs never show there.
      expect(
        ((await wire(outletA)).posLayout?.tabs ?? []).some(
          (t) => t.id === 'tab-brand',
        ),
      ).toBe(false);
      // Leaving the franchise removes the brand tab, keeps the own one.
      await franchises.removeBusiness(brandF, outletB, hq);
      expect((await tabs()).map((t) => t.id)).toEqual(['tab-own']);
    });

    it('deprecated sync-menu / menu-template link outlets to the brand: bumps, no copy, currency reported', async () => {
      const revA = await revisionOf(outletA);
      const revAed = await revisionOf(aed);
      const ownRows = async (businessId: string) =>
        (
          await prisma.$queryRaw<Array<{ n: number }>>`
          SELECT count(*)::int AS n FROM catalog_items t
            JOIN catalogs c ON c.id = t.catalog_id WHERE c.business_id = ${businessId}`
        )[0].n;
      const rowsA = await ownRows(outletA);
      expect(
        await codeOf(franchises.pushMenuToLocations(brandF, stranger)),
      ).toMatchObject({ status: 403 });
      const res = await franchises.pushMenuToLocations(brandF, hq, [
        outletA,
        aed,
        loner, // not a member: ignored
      ]);
      expect(res.deprecated).toBe(true);
      expect(res.outlets).toEqual(
        [
          { businessId: outletA, revision: revA + 1, linked: true },
          { businessId: aed, revision: revAed + 1, linked: false },
        ].sort((a, b) => (a.businessId < b.businessId ? -1 : 1)),
      );
      expect(await ownRows(outletA)).toBe(rowsA);
      const all = await franchises.updateMenuTemplate(brandF, { any: 1 }, hq);
      expect(all.outlets.map((o) => o.businessId).sort()).toEqual(
        [outletA, franchisee, aed].sort(),
      );
      expect(await ownRows(outletA)).toBe(rowsA);
      // A franchise without a brand menu: 404.
      const bare = randomUUID();
      await prisma.franchise.create({
        data: {
          id: bare,
          name: 'Bare',
          slug: `cat8b-bare-${run}`,
          ownerId: hq,
        },
      });
      await prisma.franchiseUser.create({
        data: { franchiseId: bare, userId: hq, role: 'franchise_owner' },
      });
      expect(
        await codeOf(franchises.pushMenuToLocations(bare, hq)),
      ).toMatchObject({ status: 404 });
      await prisma.franchise.delete({ where: { id: bare } });
    });

    it('F3: an outlet created under the franchise is linked to the brand (sells brand items, no copied rows)', async () => {
      const outlet = await franchises.createBusiness(
        brandF,
        { name: `New outlet ${run}` } as never,
        hq,
      );
      const m = await wire(outlet.id);
      expect(m.items.map((i) => i.id)).toContain(burgerY);
      const [own] = await prisma.$queryRaw<Array<{ n: number }>>`
      SELECT count(*)::int AS n FROM catalog_items t
        JOIN catalogs c ON c.id = t.catalog_id WHERE c.business_id = ${outlet.id}`;
      expect(own.n).toBe(0);
      const rev = await revisionOf(outlet.id);
      expect(JSON.stringify(await priceBook(outlet.id, rev))).toContain(
        burgerY,
      );
    });
  },
);
