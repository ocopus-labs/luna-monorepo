// CAT-5 acceptance (foundations plan §3.7–3.8), against a REAL database
// (pos_test): the guest, storefront, customer, review, search and
// translation readers read the catalog rows and agree with the JSON compat
// copy.
//
// - every FND-0a corpus menu (and a rich menu with cost, codes and service
//   fields) projects to the same online / QR / dish-page menus from rows as
//   from the copy, and guest carts price the same (`guestParityOne`);
// - the guest read never selects food cost (the staff read does);
// - public menu ≤ 2 statements (catalog + ratings), on a cache miss and on a
//   hit; QR menu, cart pricing menu, lookups ONE statement each;
// - a catalog write is visible on the very next guest menu;
// - ticket translations, review names, search and the featured check read
//   the rows; another business with the same ids reads none of it;
// - `CATALOG_READS=json` is the pre-CAT-5 read (the compat copy).
//
// Opt-in, and it refuses any database but pos_test:
//
//   DATABASE_URL=<pos_test url> pnpm --filter api exec jest \
//     --config ./test/jest-e2e.json test/catalog-guest-reads.e2e-spec.ts
import { Logger } from '@nestjs/common';
import { randomUUID } from 'crypto';
import { readFileSync } from 'fs';
import { resolve } from 'path';
import type { SubmittedLine } from '@ocopus/domain';
import { PrismaService } from 'src/modules/prisma/prisma.service';
import {
  CatalogRepository,
  guestMenuCache,
  readCatalogItems,
  readGuestMenu,
  readMenu,
  runBackfill,
} from 'src/modules/catalog';
import {
  guestParityOne,
  loadGuestMenu,
  publicMenuCategories,
  qrMenuCategories,
} from 'src/modules/customer-order';
import { projectPublicMenu } from 'src/modules/customer-order/public-menu';
import {
  loadCustomerMenu,
  resolveCartItems,
} from 'src/modules/customer-order/customer-cart-pricing';
import { loadMenuNameTranslations } from 'src/lib/menu/menu-name-translations';
import { SearchService } from 'src/modules/search/search.service';
import { countQueries, describeStatements } from './helpers/query-count';
import { purgeBusinesses, rowsLeft } from './helpers/golden-cleanup';

const url = process.env.DATABASE_URL ?? '';
const enabled = /\/pos_test(\?|$)/.test(url);
const d = enabled ? describe : describe.skip;

const corpus = (
  JSON.parse(
    readFileSync(
      resolve(
        __dirname,
        '../../../packages/domain/test/fixtures/hub-runtime-parity.json',
      ),
      'utf8',
    ),
  ) as {
    pricingParity: {
      menus: Record<string, unknown>;
      cases: Array<{ id: string; menu: string; lines: SubmittedLine[] }>;
    };
  }
).pricingParity;

const at = (m: number) => new Date(Date.UTC(2026, 0, 1, 0, m)).toISOString();

/** Cost, codes, service fields, translations, legacy removals, groups. */
const RICH_MENU = {
  categories: [
    {
      id: 'c-1',
      name: 'Mains',
      sortOrder: 1,
      isActive: true,
      translations: { hi: { name: 'मुख्य' } },
    },
    { id: 'c-2', name: 'Hidden', sortOrder: 2, isActive: false },
  ],
  items: [
    {
      id: 'i-1',
      categoryId: 'c-1',
      name: 'Paneer tikka',
      translations: { mr: { name: 'पनीर टिक्का' } },
      price: 249.5,
      foodCost: 92.25,
      isVegetarian: true,
      taxCode: '996331',
      barcode: '890100000001',
      sku: 'PT-1',
      modifierGroupIds: ['g-1'],
      modifiers: {
        sizes: [
          { id: 's-h', name: 'Half', price: 0, isDefault: true, sortOrder: 1 },
          { id: 's-f', name: 'Full', price: 80, sortOrder: 2 },
        ],
        removals: ['Onion', { id: 'r-1', name: 'Garlic', price: 0 }],
      },
      createdAt: at(1),
    },
    {
      id: 'i-2',
      categoryId: 'c-1',
      name: 'Masala chai',
      price: 30,
      isAvailable: false,
      createdAt: at(2),
    },
    {
      id: 'i-3',
      categoryId: 'c-2',
      name: 'Secret dish',
      price: 999,
      createdAt: at(3),
    },
    {
      id: 'i-combo',
      categoryId: 'c-1',
      name: 'Tikka + chai',
      price: 260,
      isCombo: true,
      comboComponents: [
        { menuItemId: 'i-1', quantity: 1 },
        { menuItemId: 'i-4', quantity: 1 },
      ],
      createdAt: at(4),
    },
    {
      id: 'i-4',
      categoryId: 'c-1',
      name: 'Cutting chai',
      price: 15,
      createdAt: at(5),
    },
  ],
  modifierGroups: [
    {
      id: 'g-1',
      name: 'Dips',
      required: false,
      multiSelect: true,
      options: [
        { id: 'go-1', name: 'Mint', price: 0, sortOrder: 1 },
        { id: 'go-2', name: 'Tamarind', price: 10, sortOrder: 2 },
      ],
      createdAt: at(0),
    },
  ],
  groups: [],
};

/** Same ids, other names and prices: isolation comes from the scope. */
const OTHER_MENU = {
  categories: [{ id: 'c-1', name: 'Other', sortOrder: 1, isActive: true }],
  items: [
    {
      id: 'i-1',
      categoryId: 'c-1',
      name: 'Other tikka',
      price: 1,
      translations: { hi: { name: 'दूसरा' } },
      createdAt: at(1),
    },
  ],
  modifierGroups: [],
  groups: [],
};

d('guest / storefront / lookup reads on rows (CAT-5) on pos_test', () => {
  let prisma: PrismaService;
  const run = randomUUID().slice(0, 8);
  const ownerId = randomUUID();
  const byMenu = new Map<string, string>();
  const richBiz = randomUUID();
  const otherBiz = randomUUID();
  const all = () => [...byMenu.values(), richBiz, otherBiz];
  const savedEnv = process.env.CATALOG_READS;

  beforeAll(async () => {
    Logger.overrideLogger(['error']);
    prisma = new PrismaService();
    await prisma.$connect();
    await prisma.user.create({
      data: { id: ownerId, email: `cat5-${run}@example.test`, name: 'Owner' },
    });
    const heads: Array<[string, unknown]> = [];
    for (const name of Object.keys(corpus.menus)) {
      const id = randomUUID();
      byMenu.set(name, id);
      heads.push([id, corpus.menus[name]]);
    }
    heads.push([richBiz, RICH_MENU], [otherBiz, OTHER_MENU]);
    for (const [id, data] of heads) {
      await prisma.business.create({
        data: {
          id,
          name: `Cat5 ${run}`,
          slug: `cat5-${id.slice(0, 8)}-${run}`,
          type: 'restaurant',
          ownerId,
          address: {},
          contact: {},
          businessInfo: {},
          settings: {},
        },
      });
      await prisma.menuItem.create({
        data: { businessId: id, categories: data as object, revision: 1 },
      });
    }
    const report = await runBackfill(prisma, {
      apply: true,
      only: heads.map(([id]) => id),
    });
    expect(report.byStatus.blocked ?? 0).toBe(0);
  }, 120_000);

  afterEach(() => {
    if (savedEnv === undefined) delete process.env.CATALOG_READS;
    else process.env.CATALOG_READS = savedEnv;
    guestMenuCache.clear();
  });

  afterAll(async () => {
    if (!prisma) return;
    await prisma.$executeRaw`
      DELETE FROM catalog_combo_components
       WHERE catalog_id IN (SELECT id FROM catalogs WHERE business_id = ANY(${all()}::text[]))`;
    await purgeBusinesses(prisma, all());
    await prisma.user.deleteMany({ where: { id: ownerId } });
    expect(await rowsLeft(prisma, all())).toEqual({});
    await prisma.$disconnect();
  });

  it('every corpus menu and the rich menu: guest menus, dish pages, carts and lookups equal on rows and on the copy', async () => {
    let dishes = 0;
    let carts = 0;
    let drift = 0;
    for (const id of [...byMenu.values(), richBiz, otherBiz]) {
      const p = await guestParityOne(prisma, id);
      dishes += p.dishes.checked;
      carts += p.carts.checked;
      drift += p.orderDrift.dishes;
      if (!p.ok) {
        throw new Error(
          `${id}: ${JSON.stringify({
            online: p.online.slice(0, 3),
            qr: p.qr.slice(0, 3),
            dishes: p.dishes.mismatched,
            carts: p.carts.mismatches.slice(0, 2),
            lookups: p.lookups.slice(0, 3),
          })}`,
        );
      }
    }
    expect(dishes).toBeGreaterThan(10);
    expect(carts).toBeGreaterThan(10);
    // The rich menu (options with sortOrder, items with creation times, as
    // every copy written since CAT-3) is exact, order included.
    const rich = await guestParityOne(prisma, richBiz);
    expect(rich.orderDrift).toEqual({ online: false, qr: false, dishes: 0 });
    process.stdout.write(
      `CAT-5 e2e parity: ${dishes} dish pages, ${carts} guest carts, ${drift} corpus dish pages with option order drift (corpus options carry no sortOrder)
`,
    );
  });

  it('the guest read never selects food cost (the staff read does)', async () => {
    const staff = await readMenu(prisma, richBiz);
    expect(staff.items.find((i) => i.id === 'i-1')?.foodCost).toBe(92.25);
    const guest = (await readGuestMenu(prisma, richBiz, { source: 'rows' }))
      .menu;
    const one = (
      await readGuestMenu(prisma, richBiz, { source: 'rows', itemId: 'i-1' })
    ).menu;
    for (const m of [guest, one]) {
      const item = m?.items.find((i) => i.id === 'i-1') as unknown as Record<
        string,
        unknown
      >;
      expect(item).toBeDefined();
      expect(item).not.toHaveProperty('foodCost');
      expect(item).not.toHaveProperty('version');
      expect(item).not.toHaveProperty('eligibleStaffIds');
    }
    const projected = JSON.stringify(
      await projectPublicMenu({ prisma }, { id: richBiz, settings: {} }),
    );
    for (const leak of [
      '92.25',
      'foodCost',
      '996331',
      '890100000001',
      'PT-1',
      'Secret dish',
    ])
      expect(projected).not.toContain(leak);
  });

  it('public menu ≤ 2 statements (miss and hit); QR menu, cart menu and lookups ONE each', async () => {
    const counted: Record<string, number> = {};
    const one = async (
      name: string,
      budget: number,
      fn: () => Promise<unknown>,
    ) => {
      const { count, statements } = await countQueries(fn);
      counted[name] = count;
      if (count > budget)
        throw new Error(`${name}: ${count}\n${describeStatements(statements)}`);
    };
    guestMenuCache.clear();
    await one('public menu (miss)', 2, () =>
      projectPublicMenu({ prisma }, { id: richBiz, settings: {} }),
    );
    await one('public menu (hit)', 2, () =>
      projectPublicMenu({ prisma }, { id: richBiz, settings: {} }),
    );
    await one('dish page', 2, () =>
      projectPublicMenu({ prisma }, { id: richBiz, settings: {} }, 'i-1'),
    );
    await one('QR menu read', 1, () => loadGuestMenu(prisma, richBiz));
    await one('guest cart pricing menu', 1, () =>
      loadCustomerMenu(prisma, richBiz, ['i-combo', 'i-1']),
    );
    await one('ticket translations', 1, () =>
      loadMenuNameTranslations(prisma, richBiz, ['i-1']),
    );
    await one('item lookup (names / featured)', 1, () =>
      readCatalogItems(prisma, richBiz, { ids: ['i-1'] }),
    );
    process.stdout.write(`CAT-5 read statements: ${JSON.stringify(counted)}\n`);
  });

  it('a cached guest menu hit costs one statement, and a catalog write shows on the very next read', async () => {
    guestMenuCache.clear();
    const before = await loadGuestMenu(prisma, richBiz);
    const hit = await countQueries(() => loadGuestMenu(prisma, richBiz));
    expect(hit.count).toBe(1);
    expect(hit.result).toBe(before);
    const repo = new CatalogRepository(prisma);
    await repo.write(richBiz, (m) => {
      const item = m.items.find((i) => i.id === 'i-4');
      if (item) item.price = 18;
    });
    try {
      const after = await countQueries(() => loadGuestMenu(prisma, richBiz));
      expect(after.count).toBe(1);
      expect(after.result.revision).toBe(before.revision + 1);
      expect(after.result.items.find((i) => i.id === 'i-4')?.price).toBe(18);
      // Guest carts price at the new price at once (pricing is never cached).
      const cart = resolveCartItems(
        await loadCustomerMenu(prisma, richBiz, ['i-4']),
        [{ menuItemId: 'i-4', name: 'chai', quantity: 2, basePrice: 18 }],
      );
      expect(cart.orderItems[0].totalPrice).toBe(36);
    } finally {
      await repo.write(richBiz, (m) => {
        const item = m.items.find((i) => i.id === 'i-4');
        if (item) item.price = 15;
      });
    }
  });

  it('guest carts: combos sellable, hidden category dish refused only by the menu, unknown refused, server prices', async () => {
    const menu = await loadCustomerMenu(prisma, richBiz, ['i-combo', 'i-x']);
    const ok = resolveCartItems(menu, [
      { menuItemId: 'i-combo', name: 'c', quantity: 1, basePrice: 260 },
    ]);
    expect(ok.orderItems[0]).toMatchObject({ basePrice: 260, totalPrice: 260 });
    // The combo's components came with it (the stock walk follows them).
    expect([...ok.menuItemMap.keys()].sort()).toEqual([
      'i-1',
      'i-4',
      'i-combo',
    ]);
    expect(() =>
      resolveCartItems(menu, [
        { menuItemId: 'i-x', name: 'x', quantity: 1, basePrice: 1 },
      ]),
    ).toThrow(/no longer available/);
    const sold = await loadCustomerMenu(prisma, richBiz, ['i-2']);
    expect(() =>
      resolveCartItems(sold, [
        { menuItemId: 'i-2', name: 'chai', quantity: 1, basePrice: 30 },
      ]),
    ).toThrow(/currently unavailable/);
  });

  it('lookups: translations, names, search and featured ids read only this business', async () => {
    const names = await loadMenuNameTranslations(prisma, richBiz, [
      'i-1',
      'i-4',
    ]);
    expect(Object.fromEntries(names)).toEqual({
      'i-1': { mr: { name: 'पनीर टिक्का' } },
    });
    const other = await loadMenuNameTranslations(prisma, otherBiz, ['i-1']);
    expect(Object.fromEntries(other)).toEqual({
      'i-1': { hi: { name: 'दूसरा' } },
    });

    const search = new SearchService(prisma);
    const res = await search.globalSearch(richBiz, 'CHAI', ['menu'], 10, {
      userId: ownerId,
      role: 'restaurant_owner',
    });
    // Ordered by sortOrder, then name.
    expect(res.results.map((r) => [r.id, r.title, r.subtitle])).toEqual([
      ['i-4', 'Cutting chai', 'Mains'],
      ['i-2', 'Masala chai', 'Mains'],
      ['i-combo', 'Tikka + chai', 'Mains'],
    ]);
    const none = await search.globalSearch(otherBiz, 'chai', ['menu'], 10, {
      userId: ownerId,
      role: 'restaurant_owner',
    });
    expect(none.results).toEqual([]);

    const featured = await readCatalogItems(prisma, otherBiz, {
      ids: ['i-1', 'i-4'],
    });
    expect(featured.items.map((i) => [i.id, i.name])).toEqual([
      ['i-1', 'Other tikka'],
    ]);
  });

  it('stale rows and CATALOG_READS=json read the compat copy (the pre-CAT-5 path)', async () => {
    process.env.CATALOG_READS = 'json';
    const json = await countQueries(() => loadGuestMenu(prisma, richBiz));
    expect(json.count).toBe(1);
    const head = await prisma.menuItem.findFirst({
      where: { businessId: richBiz },
    });
    expect(json.result.items).toEqual(
      (head?.categories as { items: unknown[] }).items,
    );
    delete process.env.CATALOG_READS;
    const rows = await loadGuestMenu(prisma, richBiz);
    expect(JSON.stringify(publicMenuCategories(rows))).toBe(
      JSON.stringify(publicMenuCategories(json.result)),
    );
    expect(JSON.stringify(qrMenuCategories(rows))).toBe(
      JSON.stringify(qrMenuCategories(json.result)),
    );
  });
});
