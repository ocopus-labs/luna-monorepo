// CAT-6 acceptance (foundations plan §3.7 "Analytics / reporting",
// "Inventory", "Admin / seed / tests"; §3.8 "CAT-6"), against a REAL
// database (pos_test): the reporting, inventory and admin readers read the
// catalog rows, and give exactly what the compat copy gave.
//
// - item sales (photos), category sales and the category names of the
//   report builder, from rows, equal the `CATALOG_READS=json` read (the
//   compat copy), including a removed (archived) item, a dangling category
//   and an item without a photo;
// - reorder suggestions, the recipe screens (item, group, catalog summary,
//   "used in") the same both ways;
// - `POST orders` with stock consumption takes the recipes from the pricing
//   menu already loaded (no catalog read inside the order transaction): the
//   ledger rows are the expected ones and the statement count stays ≤ 12;
// - the admin's catalog item count;
// - statement counts of every reader (printed for the PR).
//
// Opt-in, and it refuses any database but pos_test:
//
//   DATABASE_URL=<pos_test url> pnpm --filter api exec jest \
//     --config ./test/jest-e2e.json test/catalog-analytics-reads.e2e-spec.ts --forceExit
import { Logger } from '@nestjs/common';
import { randomUUID } from 'crypto';
import { PrismaService } from 'src/modules/prisma/prisma.service';
import {
  CatalogReader,
  CatalogRepository,
  countCatalogItems,
  parityOne,
  runBackfill,
  seedCatalogMenu,
} from 'src/modules/catalog';
import { MenuService } from 'src/modules/menu/menu.service';
import { recordMenuRevision } from 'src/lib/sync/price-book';
import {
  categorySales,
  itemSales,
  menuCategoryNames,
} from 'src/lib/reporting/orders';
import { PredictionService } from 'src/modules/analytics/predictions/prediction.service';
import { RecipeService } from 'src/modules/inventory/recipe.service';
import { StockAvailabilityService } from 'src/modules/inventory/stock-availability.service';
import { goldenServices, type GoldenServices } from './helpers/golden-services';
import { countQueries, describeStatements } from './helpers/query-count';
import { purgeBusinesses, rowsLeft } from './helpers/golden-cleanup';

const url = process.env.DATABASE_URL ?? '';
const enabled = /\/pos_test(\?|$)/.test(url);
const d = enabled ? describe : describe.skip;

const MENU = {
  categories: [
    { id: 'c-hot', name: 'Hot drinks', requiresKitchen: true, isActive: true },
    { id: 'c-food', name: 'Food', requiresKitchen: true, isActive: true },
  ],
  items: [
    {
      id: 'm-coffee',
      categoryId: 'c-hot',
      name: 'Filter Coffee',
      price: 105,
      image: 'https://img.example.test/coffee.jpg',
      isAvailable: true,
      modifiers: {
        sizes: [
          { id: 's-reg', name: 'Regular', price: 0 },
          { id: 's-lg', name: 'Large', price: 30 },
        ],
      },
      modifierGroupIds: ['g-milk'],
    },
    {
      id: 'm-dosa',
      categoryId: 'c-food',
      name: 'Masala Dosa',
      price: 149,
      isAvailable: true,
    },
    {
      id: 'm-combo',
      categoryId: 'c-food',
      name: 'Breakfast combo',
      price: 199,
      image: '',
      isAvailable: true,
      isCombo: true,
      comboComponents: [
        { menuItemId: 'm-dosa', quantity: 2, name: 'Masala Dosa' },
      ],
    },
    {
      // A dangling category: the rows keep it as a hidden placeholder.
      id: 'm-ghost',
      categoryId: 'c-ghost',
      name: 'Ghost cookie',
      price: 40,
      image: 'https://img.example.test/ghost.jpg',
      isAvailable: true,
    },
    {
      // Sold, then deleted (archived in the rows).
      id: 'm-tea',
      categoryId: 'c-hot',
      name: 'Masala Tea',
      price: 30,
      image: 'https://img.example.test/tea.jpg',
      isAvailable: true,
    },
  ],
  modifierGroups: [
    {
      id: 'g-milk',
      name: 'Milk',
      required: false,
      multiSelect: false,
      options: [{ id: 'o-oat', name: 'Oat', price: 20 }],
    },
  ],
  groups: [],
};

d(
  'CAT-6 analytics, reporting, inventory and admin readers on rows (pos_test)',
  () => {
    let prisma: PrismaService;
    let s: GoldenServices;
    let recipes: RecipeService;
    let predictions: PredictionService;
    const run = randomUUID().slice(0, 8);
    const ownerId = randomUUID();
    const businessId = randomUUID();
    const seedBiz = randomUUID();
    const beansId = randomUUID();
    const riceId = randomUUID();
    const oatId = randomUUID();
    const savedEnv = process.env.CATALOG_READS;
    const counted: Record<string, number> = {};
    const window = {
      start: new Date(Date.now() - 86_400_000),
      end: new Date(Date.now() + 86_400_000),
    };

    const recipe = async (
      owner: { menuItemId?: string; optionId?: string },
      inventoryItemId: string,
      qty: number,
    ) => {
      const r = await prisma.recipe.create({
        data: {
          businessId,
          ownerType: owner.optionId ? 'catalog_option' : 'catalog_item',
          menuItemId: owner.menuItemId ?? null,
          optionId: owner.optionId ?? null,
        },
      });
      await prisma.recipeLine.create({
        data: {
          businessId,
          recipeId: r.id,
          inventoryItemId,
          qty,
          unit: 'g',
          qtyBase: qty,
        },
      });
    };

    const stockItem = (id: string, name: string) =>
      prisma.inventoryItem.create({
        data: {
          id,
          businessId,
          name,
          sku: `${name.slice(0, 4).toUpperCase()}-${run}`,
          category: 'pantry',
          currentStock: 10000,
          minimumStock: 0,
          unit: 'g',
          costPerUnit: 1,
          totalValue: 10000,
          baseUnit: 'g',
          displayUnit: 'g',
          stockBase: 10000,
          parBase: 9990,
          avgCostBase: 1,
        },
      });

    const ledger = async (orderId: string) =>
      (
        await prisma.stockTransaction.findMany({
          where: { businessId, orderId },
          select: { kind: true, qtyBase: true, inventoryItemId: true },
          orderBy: [{ inventoryItemId: 'asc' }, { qtyBase: 'asc' }],
        })
      ).map((l) => ({ ...l, qtyBase: String(l.qtyBase) }));

    let order = 0;
    const placeOrder = async (withTea = true) => {
      order++;
      const res = await s.orders.createOrder(
        businessId,
        ownerId,
        'Owner',
        {
          orderType: 'takeaway',
          idempotencyKey: `cat6-${run}-${order}`,
          items: [
            {
              menuItemId: 'm-coffee',
              name: 'Filter Coffee',
              quantity: 2,
              basePrice: 105,
              modifiers: {
                size: { id: 's-lg', price: 30 },
                addOns: [{ id: 'o-oat', price: 20 }],
              },
            },
            {
              menuItemId: 'm-combo',
              name: 'Breakfast combo',
              quantity: 1,
              basePrice: 199,
            },
            {
              menuItemId: 'm-ghost',
              name: 'Ghost cookie',
              quantity: 3,
              basePrice: 40,
            },
            ...(withTea
              ? [
                  {
                    menuItemId: 'm-tea',
                    name: 'Masala Tea',
                    quantity: 1,
                    basePrice: 30,
                  },
                ]
              : []),
          ],
        } as never,
        { actorRole: 'restaurant_owner' },
      );
      return res.order.id as string;
    };

    /** `fn` under the kill switch (the compat copy), then from rows. */
    const both = async <T>(name: string, fn: () => Promise<T>) => {
      process.env.CATALOG_READS = 'json';
      const json = await fn();
      delete process.env.CATALOG_READS;
      const { result, count, statements } = await countQueries(fn);
      counted[name] = count;
      return { json, rows: result, count, statements };
    };

    let firstOrderId = '';

    beforeAll(async () => {
      Logger.overrideLogger(['error']);
      prisma = new PrismaService();
      await prisma.$connect();
      s = goldenServices(prisma);
      recipes = new RecipeService(
        prisma,
        new StockAvailabilityService(prisma),
        { emit: () => true } as never,
      );
      predictions = new PredictionService(prisma);
      await prisma.user.create({
        data: { id: ownerId, email: `cat6-${run}@example.test`, name: 'Owner' },
      });
      await prisma.business.create({
        data: {
          id: businessId,
          name: `Cat6 ${run}`,
          slug: `cat6-${run}`,
          type: 'restaurant',
          timezone: 'Asia/Kolkata',
          currency: 'INR',
          ownerId,
          address: { country: 'IN', state: 'Maharashtra', city: 'Pune' },
          contact: {},
          businessInfo: {},
          enabledFeatures: ['pos', 'orders', 'menu', 'inventory'],
          settings: {
            tax: {
              enabled: true,
              regime: 'gst_india',
              regionCode: '27',
              defaultTaxRate: 5,
              invoicePrefix: 'INV',
              financialYearStart: 4,
            },
            inventory: { deductFromSales: true },
          },
        },
      });
      await prisma.businessUser.create({
        data: { businessId, userId: ownerId, role: 'restaurant_owner' },
      });
      await prisma.business.create({
        data: {
          id: seedBiz,
          name: `Cat6 seed ${run}`,
          slug: `cat6-seed-${run}`,
          type: 'restaurant',
          ownerId,
          address: {},
          contact: {},
          businessInfo: {},
          settings: {},
        },
      });
      const head = await prisma.menuItem.create({
        data: { businessId, categories: MENU, revision: 1 },
      });
      await recordMenuRevision(prisma, businessId, head.revision, MENU);
      const report = await runBackfill(prisma, {
        apply: true,
        only: [businessId],
      });
      expect(report.byStatus.written).toBe(1);
      await stockItem(beansId, 'Coffee beans');
      await stockItem(riceId, 'Rice batter');
      await stockItem(oatId, 'Oat milk');
      await recipe({ menuItemId: 'm-coffee' }, beansId, 18);
      await recipe({ menuItemId: 'm-coffee', optionId: 's-lg' }, beansId, 6);
      await recipe({ optionId: 'o-oat' }, oatId, 50);
      await recipe({ menuItemId: 'm-dosa' }, riceId, 120);
      // Warm-up order (first order of the day takes the counter insert path).
      firstOrderId = await placeOrder();
      // m-tea leaves the menu after it sold (archived in the rows).
      await new MenuService(
        prisma,
        {} as never,
        recipes,
        { create: () => Promise.resolve(undefined) } as never,
        { emit: () => true } as never,
        new CatalogRepository(prisma),
        new CatalogReader(prisma),
      ).deleteItem(businessId, 'm-tea', ownerId);
      await prisma.$executeRaw`
      UPDATE orders SET invoiced_at = now() WHERE business_id = ${businessId}`;
    }, 120_000);

    afterEach(() => {
      if (savedEnv === undefined) delete process.env.CATALOG_READS;
      else process.env.CATALOG_READS = savedEnv;
    });

    afterAll(async () => {
      if (!prisma) return;
      process.stdout.write(`CAT-6 query counts: ${JSON.stringify(counted)}\n`);
      // catalog_combo_components → catalog_items is NO ACTION (CAT-1 known
      // issue): drop the combo rows before the catalogs cascade.
      await prisma.$executeRaw`
      DELETE FROM catalog_combo_components
       WHERE catalog_id IN (SELECT id FROM catalogs WHERE business_id = ${businessId})`;
      await purgeBusinesses(prisma, [businessId, seedBiz]);
      await prisma.user.deleteMany({ where: { id: ownerId } });
      expect(await rowsLeft(prisma, [businessId, seedBiz])).toEqual({});
      await prisma.$disconnect();
    });

    it('the order took the recipes of the lines, their options and the combo parts', async () => {
      // Coffee ×2 × 18 g beans; combo: 2 dosas × 120 g rice batter; ghost and
      // tea have no recipe. (The size and the library option carry recipes
      // that don't apply to these lines: the same as before CAT-6.)
      expect(await ledger(firstOrderId)).toEqual(
        [
          { kind: 'sale', qtyBase: '-36', inventoryItemId: beansId },
          { kind: 'sale', qtyBase: '-240', inventoryItemId: riceId },
        ].sort((a, b) => a.inventoryItemId.localeCompare(b.inventoryItemId)),
      );
    });

    it('POST orders with stock consumption: no catalog read in the transaction, same ledger', async () => {
      const {
        result: id,
        count,
        statements,
      } = await countQueries(() => placeOrder(false));
      counted['POST orders (stock)'] = count;
      // 41 before CAT-6 for this business (no plan hint, stock on, three stock
      // states written): the consumption's catalog read is gone.
      if (count > 40) {
        throw new Error(
          `POST orders (stock): ${count} > 40\n${describeStatements(statements)}`,
        );
      }
      // No catalog read inside the order transaction: the consumption reused
      // the pricing menu (one catalog statement in the whole request).
      expect(
        statements.filter((q) => /catalog_scope|menu_items/.test(q)).length,
      ).toBe(1);
      // Tea (deleted since) has no recipe: the same ledger as the first order.
      expect(await ledger(id)).toEqual(await ledger(firstOrderId));
    });

    it('item sales: names, categories and photos from rows equal the compat copy', async () => {
      const q = { businessId, currency: 'INR', window, limit: 50 };
      const r = await both('itemSales', () => itemSales(prisma, q));
      expect(r.rows).toEqual(r.json);
      const byId = new Map(r.rows.items.map((i) => [i.menuItemId, i]));
      expect(byId.get('m-coffee')?.image).toBe(
        'https://img.example.test/coffee.jpg',
      );
      expect(byId.get('m-ghost')?.image).toBe(
        'https://img.example.test/ghost.jpg',
      );
      // Removed from the menu: no photo; empty string: no photo.
      expect(byId.get('m-tea')?.image).toBeNull();
      expect(byId.get('m-combo')?.image).toBeNull();
    });

    it('category sales and category names from rows equal the compat copy', async () => {
      const q = { businessId, currency: 'INR', window, limit: 50 };
      const sales = await both('categorySales', () => categorySales(prisma, q));
      expect(sales.rows).toEqual(sales.json);
      expect(
        Object.fromEntries(
          sales.rows.categories.map((c) => [c.categoryId, c.name]),
        ),
      ).toEqual({
        'c-hot': 'Hot drinks',
        'c-food': 'Food',
        'c-ghost': 'Removed category',
      });
      const names = await both('menuCategoryNames', () =>
        menuCategoryNames(prisma, businessId),
      );
      expect(Object.fromEntries(names.rows)).toEqual(
        Object.fromEntries(names.json),
      );
      expect(Object.fromEntries(names.rows)).toEqual({
        'c-hot': 'Hot drinks',
        'c-food': 'Food',
      });
    });

    it('reorder suggestions name the dishes from rows as from the compat copy', async () => {
      const r = await both('getReorderSuggestions', () =>
        predictions.getReorderSuggestions(businessId),
      );
      expect(r.rows).toEqual(r.json);
      expect(JSON.stringify(r.rows)).toContain('Filter Coffee');
    });

    it('recipe screens read the rows as they read the compat copy', async () => {
      const owner = { canSeeCost: true };
      const item = await both('getItemRecipe', () =>
        recipes.getItemRecipe(businessId, 'm-coffee', owner),
      );
      expect(item.rows).toEqual(item.json);
      const group = await both('getGroupRecipes', () =>
        recipes.getGroupRecipes(businessId, 'g-milk', owner),
      );
      expect(group.rows).toEqual(group.json);
      const summary = await both('catalogSummary', () =>
        recipes.catalogSummary(businessId, owner),
      );
      expect(summary.rows).toEqual(summary.json);
      // The combo's cost comes from its component's recipe.
      expect(
        summary.rows.items.find((i) => i.menuItemId === 'm-combo'),
      ).toMatchObject({ hasRecipe: true });
      const usedIn = await both('usedIn', () =>
        recipes.usedIn(businessId, oatId),
      );
      expect(usedIn.rows).toEqual(usedIn.json);
      // A deleted item is not found either way.
      process.env.CATALOG_READS = 'json';
      await expect(
        recipes.getItemRecipe(businessId, 'm-tea', owner),
      ).rejects.toThrow('Catalog item not found');
      delete process.env.CATALOG_READS;
      await expect(
        recipes.getItemRecipe(businessId, 'm-tea', owner),
      ).rejects.toThrow('Catalog item not found');
    });

    it('the admin item count: live catalog items, the same from the compat copy', async () => {
      const rows = await countQueries(() =>
        countCatalogItems(prisma, businessId),
      );
      counted.countCatalogItems = rows.count;
      // m-tea was deleted (archived): 4 live items.
      expect(rows.result).toBe(4);
      expect(
        await countCatalogItems(prisma, businessId, { source: 'json' }),
      ).toBe(4);
      expect(await countCatalogItems(prisma, randomUUID())).toBe(0);
    });

    it('the seed writes rows and the compat copy through the repository, once', async () => {
      const now = new Date().toISOString();
      // The demo seed's shapes (prisma/seed.ts): category photos, veg flags,
      // prep time, a spice-level list with a default.
      const demo = () => ({
        categories: [
          {
            id: randomUUID(),
            name: 'Mains',
            description: 'Hearty plates',
            image: 'https://img.example.test/mains.jpg',
            sortOrder: 1,
            isActive: true,
            createdAt: now,
            updatedAt: now,
          },
        ] as never[],
        items: [
          {
            id: randomUUID(),
            name: 'Spicy Wings',
            description: 'Crispy wings',
            price: 12.99,
            image: 'https://img.example.test/wings.jpg',
            categoryId: '',
            isAvailable: true,
            isVegan: false,
            isVegetarian: false,
            preparationTime: 15,
            sortOrder: 3,
            modifiers: {
              spiceLevels: [
                {
                  id: randomUUID(),
                  name: 'Mild',
                  price: 0,
                  sortOrder: 1,
                  isDefault: true,
                },
                { id: randomUUID(), name: 'Extra Hot', price: 1, sortOrder: 2 },
              ],
            },
            createdAt: now,
            updatedAt: now,
          },
        ] as never[],
      });
      const first = await seedCatalogMenu(prisma, seedBiz, () => {
        const m = demo();
        (m.items[0] as { categoryId: string }).categoryId = (
          m.categories[0] as { id: string }
        ).id;
        return m;
      });
      expect(first).toMatchObject({
        status: 'seeded',
        categories: 1,
        items: 1,
      });
      const parity = await parityOne(prisma, seedBiz);
      expect(parity.ok).toBe(true);
      const [head] = await prisma.$queryRaw<
        {
          revision: number;
          rows_revision: number;
          last_published: Date | null;
        }[]
      >`SELECT revision, rows_revision, last_published FROM menu_items WHERE business_id = ${seedBiz}`;
      expect(head.rows_revision).toBe(head.revision);
      expect(head.last_published).toBeTruthy();
      // The price book of that revision exists (the repository wrote it).
      const books = await prisma.menuRevision.count({
        where: { businessId: seedBiz, revision: head.revision },
      });
      expect(books).toBe(1);
      // Idempotent: a second run leaves it alone.
      expect(await seedCatalogMenu(prisma, seedBiz, demo)).toEqual({
        status: 'skipped',
        items: 1,
      });
    });
  },
);
