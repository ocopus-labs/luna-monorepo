// CAT-4 acceptance (foundations plan §3.8), against a REAL database
// (pos_test): the core catalog reads come from the rows, in one statement
// each, and agree with the JSON compat copy.
//
// - `GET …/menu` (`readMenu`) equals the compat copy under the CAT-2
//   normaliser for every FND-0a corpus menu;
// - every FND-0a corpus cart priced by the API wrapper over the pricing
//   menu (`readPricingMenu`, only the cart's items) gives the frozen golden
//   (which the domain net holds the reducer and the hub to): API vs reducer
//   vs hub through the rows; and every generated cart prices identically
//   over the pricing menu and over the full menu;
// - one statement per read (menu, pricing menu, item, barcode, SKU, page,
//   categories); barcode/SKU found by index, archived codes free;
// - a page over the rows equals the compat-copy page (search, category,
//   availability, offsets);
// - stale rows (a legacy JSON-only write) fall back to the compat copy;
// - outlet overrides (price, hidden) apply; another business reads nothing;
// - `CATALOG_READS=json` is the pre-CAT-4 read path.
//
// Opt-in, and it refuses any database but pos_test:
//
//   DATABASE_URL=<pos_test url> pnpm --filter api exec jest \
//     --config ./test/jest-e2e.json test/catalog-reads.e2e-spec.ts
import { Logger } from '@nestjs/common';
import { randomUUID } from 'crypto';
import { readFileSync } from 'fs';
import { resolve } from 'path';
import type { SubmittedLine } from '@ocopus/domain';
import { PrismaService } from 'src/modules/prisma/prisma.service';
import {
  CatalogReader,
  CatalogRepository,
  cartsFor,
  comparePricing,
  menuDiff,
  menuResponseOf,
  readMenu,
  readPricingMenu,
  runBackfill,
  withCanonicalRemovals,
} from 'src/modules/catalog';
import { MenuService } from 'src/modules/menu/menu.service';
import type { MenuResponse } from 'src/modules/menu/interfaces';
import { priceSubmittedLines } from 'src/modules/order/order-line-pricing';
import { countQueries, describeStatements } from './helpers/query-count';
import { purgeBusinesses, rowsLeft } from './helpers/golden-cleanup';

const url = process.env.DATABASE_URL ?? '';
const enabled = /\/pos_test(\?|$)/.test(url);
const d = enabled ? describe : describe.skip;

interface CorpusCase {
  id: string;
  menu: string;
  lines: SubmittedLine[];
  api:
    | { lines: Array<Record<string, unknown>> }
    | { error: Record<string, unknown> };
}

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
    pricingParity: { menus: Record<string, unknown>; cases: CorpusCase[] };
  }
).pricingParity;

/** The API wrapper's outcome in the corpus golden's shape (`viaApi`). */
function viaApi(menu: MenuResponse, lines: SubmittedLine[]) {
  try {
    return {
      lines: priceSubmittedLines(menu as never, lines).map((p) => ({
        menuItemId: p.menuItem.id,
        name: p.name,
        quantity: p.quantity,
        basePrice: p.basePrice,
        modifierUnitPrice: p.modifierUnitPrice,
        totalPrice: p.totalPrice,
        ...(p.modifiers && { modifiers: p.modifiers }),
      })),
    };
  } catch (e) {
    const http = e as {
      getStatus?: () => number;
      getResponse?: () => { code: string; details: Record<string, unknown> };
    };
    if (!http.getResponse || !http.getStatus) throw e;
    const r = http.getResponse();
    return { error: { status: http.getStatus(), code: r.code, ...r.details } };
  }
}

/** A menu with codes, nested combos and availability for the lookups. */
const CODES_MENU = {
  categories: [
    { id: 'c-a', name: 'A', sortOrder: 1, isActive: true },
    { id: 'c-b', name: 'B', sortOrder: 2, isActive: true },
  ],
  items: [
    {
      id: 'i-1',
      categoryId: 'c-a',
      name: 'Alpha tee',
      price: 100,
      sortOrder: 2,
      barcode: '890000000001',
      sku: 'TEE-A',
    },
    {
      id: 'i-2',
      categoryId: 'c-a',
      name: 'Beta tee',
      price: 120,
      sortOrder: 1,
      barcode: '890000000002',
      sku: 'TEE-B',
      description: 'soft cotton',
    },
    {
      id: 'i-3',
      categoryId: 'c-b',
      name: 'Gamma cap',
      price: 80,
      sortOrder: 1,
      isAvailable: false,
      sku: 'CAP-G',
    },
    {
      id: 'i-4',
      categoryId: 'c-b',
      name: 'Delta 100%_cap',
      price: 90,
      sortOrder: 1,
    },
    { id: 'i-5', categoryId: 'c-b', name: 'Epsilon', price: 60, sortOrder: 3 },
    {
      id: 'combo-inner',
      categoryId: 'c-a',
      name: 'Inner combo',
      price: 150,
      isCombo: true,
      comboComponents: [{ menuItemId: 'i-5', quantity: 1 }],
    },
    {
      id: 'combo-outer',
      categoryId: 'c-a',
      name: 'Outer combo',
      price: 250,
      isCombo: true,
      comboComponents: [
        { menuItemId: 'combo-inner', quantity: 1 },
        { menuItemId: 'i-1', quantity: 2 },
      ],
    },
  ],
  modifierGroups: [],
  groups: [],
};

/**
 * Another business whose catalog reuses the same ids and codes (ids are
 * unique per catalog only), at other prices: isolation must come from the
 * row filters, not from a missing head.
 */
const OTHER_MENU = {
  categories: [{ id: 'c-a', name: 'Other A', sortOrder: 1, isActive: true }],
  items: [
    {
      id: 'i-1',
      categoryId: 'c-a',
      name: 'Other tee',
      price: 1100,
      barcode: '890000000001',
      sku: 'TEE-A',
    },
    {
      id: 'i-2',
      categoryId: 'c-a',
      name: 'Other tee two',
      price: 1120,
      barcode: '890000000002',
    },
  ],
  modifierGroups: [],
  groups: [],
};

d('catalog reads on rows (CAT-4) on pos_test', () => {
  let prisma: PrismaService;
  let menu: MenuService;
  let reader: CatalogReader;
  const run = randomUUID().slice(0, 8);
  const ownerId = randomUUID();
  const byMenu = new Map<string, string>(); // corpus menu → business id
  const codesBiz = randomUUID();
  const otherBiz = randomUUID();
  const all = () => [...byMenu.values(), codesBiz, otherBiz];
  const savedEnv = process.env.CATALOG_READS;

  const business = (id: string, type = 'restaurant') =>
    prisma.business.create({
      data: {
        id,
        name: `Cat4 ${run}`,
        slug: `cat4-${id.slice(0, 8)}-${run}`,
        type,
        ownerId,
        address: {},
        contact: {},
        businessInfo: {},
        settings: {},
      },
    });

  beforeAll(async () => {
    Logger.overrideLogger(['error']);
    prisma = new PrismaService();
    await prisma.$connect();
    reader = new CatalogReader(prisma);
    menu = new MenuService(
      prisma,
      {} as never,
      { saveLegacyIngredients: () => Promise.resolve(undefined) } as never,
      { create: () => Promise.resolve(undefined) } as never,
      { emit: () => undefined } as never,
      new CatalogRepository(prisma),
      reader,
    );
    await prisma.user.create({
      data: { id: ownerId, email: `cat4-${run}@example.test`, name: 'Owner' },
    });
    const heads: Array<[string, unknown]> = [];
    for (const name of Object.keys(corpus.menus)) {
      const id = randomUUID();
      byMenu.set(name, id);
      heads.push([id, corpus.menus[name]]);
    }
    heads.push([codesBiz, CODES_MENU], [otherBiz, OTHER_MENU]);
    for (const [id, data] of heads) {
      await business(id);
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
  });

  afterAll(async () => {
    if (!prisma) return;
    // catalog_combo_components → catalog_items is NO ACTION (CAT-1 known
    // issue): drop the combo rows before the catalogs cascade.
    await prisma.$executeRaw`
      DELETE FROM catalog_combo_components
       WHERE catalog_id IN (SELECT id FROM catalogs WHERE business_id = ANY(${all()}::text[]))`;
    await purgeBusinesses(prisma, all());
    await prisma.user.deleteMany({ where: { id: ownerId } });
    expect(await rowsLeft(prisma, all())).toEqual({});
    await prisma.$disconnect();
  });

  const jsonOf = async (businessId: string) =>
    await prisma.menuItem.findFirst({ where: { businessId } });

  it('GET menu from rows equals the compat copy for every corpus menu', async () => {
    for (const [name, id] of byMenu) {
      const head = await jsonOf(id);
      const expected = menuResponseOf(withCanonicalRemovals(head.categories), {
        revision: head.revision,
        menuVersion: Number(head.menuVersion),
      });
      const read = await readMenu(prisma, id);
      expect({ name, diffs: menuDiff(expected, read) }).toEqual({
        name,
        diffs: [],
      });
      expect(read.revision).toBe(1);
      // Rows carry the optimistic version the editors send back (CAT-3).
      expect(
        read.items.every((i) => (i as { version?: number }).version === 1),
      ).toBe(true);
    }
  });

  it('every FND-0a corpus cart over the pricing menu gives the frozen golden (API = reducer = hub)', async () => {
    let checked = 0;
    for (const c of corpus.cases) {
      const id = byMenu.get(c.menu);
      const subset = await readPricingMenu(
        prisma,
        id,
        c.lines.map((l) => l.menuItemId),
      );
      expect({ id: c.id, out: viaApi(subset, c.lines) }).toEqual({
        id: c.id,
        out: c.api,
      });
      checked++;
    }
    expect(checked).toBe(corpus.cases.length);
  });

  it('every generated cart prices the same over the pricing menu as over the full menu', async () => {
    let checks = 0;
    for (const [name, id] of byMenu) {
      const full = await readMenu(prisma, id);
      for (const cart of [
        ...cartsFor(corpus.menus[name]),
        ...corpus.cases.filter((c) => c.menu === name).map((c) => c.lines),
      ]) {
        const subset = await readPricingMenu(
          prisma,
          id,
          cart.map((l) => l.menuItemId),
        );
        const r = comparePricing(full, subset, [cart]);
        expect({ name, mismatches: r.mismatches }).toEqual({
          name,
          mismatches: [],
        });
        checks += r.checked;
      }
    }
    expect(checks).toBeGreaterThan(100);
  });

  it('the pricing menu carries nested combo components and the categories, nothing else', async () => {
    const m = await readPricingMenu(prisma, codesBiz, ['combo-outer']);
    expect(m.items.map((i) => i.id).sort()).toEqual(
      ['combo-inner', 'combo-outer', 'i-1', 'i-5'].sort(),
    );
    expect(m.categories.map((c) => c.id).sort()).toEqual(['c-a', 'c-b']);
    expect(m.revision).toBe(1);
    const none = await readPricingMenu(prisma, codesBiz, ['nope']);
    expect(none.items).toEqual([]);
  });

  it('each core read is ONE statement (GET menu: 2 on a cache miss, 1 on a hit)', async () => {
    reader.cache.clear();
    const miss = await countQueries(() => menu.getMenu(codesBiz));
    expect(miss.count).toBe(2);
    const reads: Array<[string, () => Promise<unknown>]> = [
      ['getMenu (cache hit)', () => menu.getMenu(codesBiz)],
      [
        'getPricingMenu',
        () => menu.getPricingMenu(codesBiz, ['i-1', 'combo-outer']),
      ],
      ['getItemById', () => menu.getItemById(codesBiz, 'i-2')],
      [
        'getItemByBarcode',
        () => menu.getItemByBarcode(codesBiz, '890000000002'),
      ],
      ['getItemBySku', () => menu.getItemBySku(codesBiz, 'TEE-A')],
      [
        'getItems',
        () => menu.getItems(codesBiz, undefined, { q: 'tee', limit: 1 }),
      ],
      ['getCategories', () => menu.getCategories(codesBiz)],
      [
        'getItemModifierGroups',
        () => menu.getItemModifierGroups(codesBiz, 'i-1'),
      ],
    ];
    const counted: Record<string, number> = {};
    for (const [name, fn] of reads) {
      const { count, statements } = await countQueries(fn);
      counted[name] = count;
      if (count !== 1) {
        throw new Error(
          `${name}: ${count} statements\n${describeStatements(statements)}`,
        );
      }
    }
    counted['getMenu (cache miss)'] = miss.count;
    process.stdout.write(`CAT-4 read statements: ${JSON.stringify(counted)}\n`);
  });

  it('barcode and SKU lookups find the live item; archived codes are free', async () => {
    expect((await menu.getItemByBarcode(codesBiz, '890000000001')).id).toBe(
      'i-1',
    );
    expect((await menu.getItemBySku(codesBiz, 'CAP-G')).id).toBe('i-3');
    await expect(menu.getItemByBarcode(codesBiz, '000')).rejects.toThrow(
      /not found/,
    );
    await expect(menu.getItemBySku(codesBiz, 'tee-a')).rejects.toThrow(
      /not found/,
    );
    // Another business with the same codes finds only its own item.
    expect((await menu.getItemByBarcode(otherBiz, '890000000001')).price).toBe(
      1100,
    );
    expect((await menu.getItemBySku(otherBiz, 'TEE-A')).name).toBe('Other tee');
    await prisma.$executeRaw`
      UPDATE catalog_items SET archived_at = now()
       WHERE id = 'i-4' AND catalog_id = (SELECT id FROM catalogs WHERE business_id = ${codesBiz})`;
    // A raw row edit doesn't move the head (a real archive is a catalog
    // write and does), so drop the full-menu cache by hand.
    reader.cache.clear();
    try {
      await expect(menu.getItemById(codesBiz, 'i-4')).rejects.toThrow(
        /not found/,
      );
      expect(
        (await menu.getMenu(codesBiz)).items.some((i) => i.id === 'i-4'),
      ).toBe(false);
    } finally {
      await prisma.$executeRaw`
        UPDATE catalog_items SET archived_at = NULL
         WHERE id = 'i-4' AND catalog_id = (SELECT id FROM catalogs WHERE business_id = ${codesBiz})`;
    }
  });

  it('a page over the rows equals the compat-copy page', async () => {
    const queries: Array<
      [string | undefined, Parameters<MenuService['getItems']>[2]]
    > = [
      [undefined, {}],
      [undefined, { limit: 2 }],
      [undefined, { limit: 2, offset: 2 }],
      [undefined, { limit: 3, page: 3 }],
      [undefined, { q: 'TEE' }],
      [undefined, { q: 'cotton' }],
      [undefined, { q: '8900000' }],
      [undefined, { q: '100%_' }],
      [undefined, { q: '%' }],
      [undefined, { isAvailable: true }],
      [undefined, { isAvailable: false }],
      ['c-b', {}],
      ['c-b', { isAvailable: true, limit: 1, offset: 1 }],
      ['nope', {}],
    ];
    for (const [categoryId, opts] of queries) {
      delete process.env.CATALOG_READS;
      const rows = await menu.getItems(codesBiz, categoryId, opts);
      process.env.CATALOG_READS = 'json';
      const json = await menu.getItems(codesBiz, categoryId, opts);
      const view = (p: typeof rows) => ({
        ...p,
        items: p.items.map((i) => i.id),
      });
      expect({ categoryId, opts, page: view(rows) }).toEqual({
        categoryId,
        opts,
        page: view(json),
      });
    }
  });

  it('stale rows (a legacy JSON-only write) read the compat copy, in the same statement', async () => {
    const head = await jsonOf(codesBiz);
    const legacy = structuredClone(CODES_MENU);
    legacy.items[0].price = 111;
    await prisma.$executeRaw`
      UPDATE menu_items SET categories = ${JSON.stringify(legacy)}::jsonb, revision = revision + 1
       WHERE id = ${head.id}`;
    try {
      const { result, count } = await countQueries(() =>
        menu.getMenu(codesBiz),
      );
      expect(count).toBe(2); // the head moved: a cache miss
      expect(result.revision).toBe(2);
      expect(result.items.find((i) => i.id === 'i-1').price).toBe(111);
      const priced = await menu.getPricingMenu(codesBiz, ['i-1']);
      expect(priced.items.find((i) => i.id === 'i-1').price).toBe(111);
      expect(
        (await menu.getItemByBarcode(codesBiz, '890000000001')).price,
      ).toBe(111);
      // The page falls back to the compat-copy query (a second statement).
      const page = await menu.getItems(codesBiz, undefined, { q: 'alpha' });
      expect(page.items.map((i) => i.price)).toEqual([111]);
    } finally {
      await prisma.$executeRaw`
        UPDATE menu_items SET categories = ${JSON.stringify(head.categories)}::jsonb, revision = ${head.revision}
         WHERE id = ${head.id}`;
    }
  });

  it('outlet overrides apply (price, hidden) and another business reads none of it', async () => {
    const [{ id: catalogId }] = await prisma.$queryRaw<{ id: string }[]>`
      SELECT id FROM catalogs WHERE business_id = ${codesBiz}`;
    await prisma.$executeRaw`
      INSERT INTO catalog_outlet_overrides (business_id, catalog_id, target_kind, target_id, price, hidden, updated_at)
      VALUES (${codesBiz}, ${catalogId}, 'item', 'i-1', 95, false, now()),
             (${codesBiz}, ${catalogId}, 'item', 'i-2', NULL, true, now())`;
    // Override writes arrive in CAT-8 as catalog writes that bump the
    // revision (section 3.5); this raw insert doesn't, so drop the cache by hand.
    reader.cache.clear();
    try {
      const m = await menu.getMenu(codesBiz);
      expect(m.items.find((i) => i.id === 'i-1').price).toBe(95);
      expect(m.items.some((i) => i.id === 'i-2')).toBe(false);
      const p = await menu.getPricingMenu(codesBiz, ['i-1', 'i-2']);
      expect(p.items.map((i) => [i.id, i.price])).toEqual([['i-1', 95]]);
      const page = await menu.getItems(codesBiz, undefined, { q: 'tee' });
      expect(page.items.map((i) => i.id)).toEqual(['i-1']);
      await expect(
        menu.getItemByBarcode(codesBiz, '890000000002'),
      ).rejects.toThrow(/not found/);
      // The other business (same ids and codes) sees its own rows and none
      // of these overrides, on every read.
      const other = await menu.getMenu(otherBiz);
      expect(other.items.map((i) => [i.id, i.price]).sort()).toEqual([
        ['i-1', 1100],
        ['i-2', 1120],
      ]);
      const otherPriced = await menu.getPricingMenu(otherBiz, [
        'i-1',
        'i-2',
        'combo-outer',
      ]);
      expect(otherPriced.items.map((i) => [i.id, i.price]).sort()).toEqual([
        ['i-1', 1100],
        ['i-2', 1120],
      ]);
      expect((await menu.getItemById(otherBiz, 'i-1')).name).toBe('Other tee');
      expect(
        (await menu.getItemByBarcode(otherBiz, '890000000002')).price,
      ).toBe(1120);
      const otherPage = await menu.getItems(otherBiz, undefined, { q: 'tee' });
      expect(otherPage.items.map((i) => [i.id, i.price])).toEqual([
        ['i-1', 1100],
        ['i-2', 1120],
      ]);
      expect((await menu.getCategories(otherBiz)).map((c) => c.name)).toEqual([
        'Other A',
      ]);
      // And codesBiz never sees the other business's rows.
      expect(
        (await menu.getMenu(codesBiz)).items.some((i) => i.price >= 1000),
      ).toBe(false);
    } finally {
      await prisma.$executeRaw`
        DELETE FROM catalog_outlet_overrides WHERE business_id = ${codesBiz}`;
      reader.cache.clear();
    }
    // A business with no catalog at all reads nothing.
    const none = randomUUID();
    await business(none);
    try {
      expect((await menu.getPricingMenu(none, ['i-1'])).items).toEqual([]);
      expect((await menu.getMenu(none)).items).toEqual([]);
      await expect(menu.getItemById(none, 'i-1')).rejects.toThrow(/not found/);
    } finally {
      await purgeBusinesses(prisma, [none]);
    }
  });

  it('CATALOG_READS=json is the pre-CAT-4 read path', async () => {
    process.env.CATALOG_READS = 'json';
    const full = await menu.getPricingMenu(codesBiz, ['i-1']);
    expect(full.totalItems).toBe(CODES_MENU.items.length);
    const { count, statements } = await countQueries(() =>
      menu.getMenu(codesBiz),
    );
    expect(count).toBe(1);
    expect(statements[0]).toMatch(/menu_items/);
    expect(statements[0]).not.toMatch(/catalog_scope/);
    delete process.env.CATALOG_READS;
    reader.cache.clear();
    const rows = await countQueries(() => menu.getMenu(codesBiz));
    expect(rows.statements[1]).toMatch(/catalog_scope/);
    expect(menuDiff(full, rows.result)).toEqual([]);
  });

  it('a catalog write is visible on the very next GET menu (the cached menu is keyed by the head)', async () => {
    const before = await menu.getMenu(codesBiz);
    expect(Object.isFrozen(before.items[0])).toBe(true);
    const cached = await countQueries(() => menu.getMenu(codesBiz));
    expect(cached.count).toBe(1);
    await menu.toggleItemAvailability(codesBiz, 'i-3', 'u-1');
    try {
      const after = await countQueries(() => menu.getMenu(codesBiz));
      expect(after.count).toBe(2);
      expect(after.result.revision).toBe(before.revision + 1);
      expect(after.result.items.find((i) => i.id === 'i-3').isAvailable).toBe(
        true,
      );
      // Another reader (another API instance) sees it too: no shared state.
      const elsewhere = await new CatalogReader(prisma).menu(codesBiz);
      expect(elsewhere.revision).toBe(before.revision + 1);
    } finally {
      await menu.toggleItemAvailability(codesBiz, 'i-3', 'u-1');
    }
  });
});
