// CAT-3 acceptance (foundations plan §3.5, §3.8 "CAT-3"), against a REAL
// database (pos_test): MenuService writes go to the catalog rows through
// CatalogRepository, the only source of truth since CAT-7a (no JSON copy is
// written any more).
//
// - every write path leaves the head current, the price book of the new
//   revision equal to the old builder's output over what `GET …/menu`
//   serves, and the rows-only parity tool clean;
// - CAT-04: two concurrent edits of different items in the same category
//   both survive;
// - a stale `expectedVersion` is a 409 `CATALOG_VERSION_CONFLICT`;
// - a head whose rows_revision lags is written from the rows (never JSON);
// - a franchise member outlet can't write the brand catalog;
// - `catalog_codes.scope_key` comes from the catalog's owner;
// - statement counts of catalog writes (none names the retired JSON).
//
// Opt-in, and it refuses any database but pos_test:
//
//   DATABASE_URL=<pos_test url> pnpm --filter api exec jest \
//     --config ./test/jest-e2e.json test/catalog-writes.e2e-spec.ts --forceExit
import { ConflictException, Logger, NotFoundException } from '@nestjs/common';
import { randomUUID } from 'crypto';
import { PrismaService } from 'src/modules/prisma/prisma.service';
import { MenuService } from 'src/modules/menu/menu.service';
import type { MenuData } from 'src/modules/menu/interfaces';
import { CatalogRepository } from 'src/modules/catalog/catalog.repository';
import { CatalogReader, readMenu } from 'src/modules/catalog/catalog-reader';
import { menuDataOf } from 'src/modules/catalog/catalog.repository';
import { assembleMenu } from 'src/modules/catalog/catalog-shape';
import {
  applyRowDiff,
  emptyRowDiff,
  loadCatalogRows,
  loadHeads,
  headInfo,
  loadWritableCatalogRows,
} from 'src/modules/catalog/catalog-rows.store';
import { parityOne } from 'src/modules/catalog/catalog-backfill';
import { priceBookOf } from 'src/lib/sync/price-book';
import { countQueries } from './helpers/query-count';
import { purgeBusinesses } from './helpers/golden-cleanup';

const url = process.env.DATABASE_URL ?? '';
const enabled = /\/pos_test(\?|$)/.test(url);
const d = enabled ? describe : describe.skip;

d('catalog writes go to rows (CAT-3) on pos_test', () => {
  let prisma: PrismaService;
  let menu: MenuService;
  const run = randomUUID().slice(0, 8);
  const ownerId = randomUUID();
  const franchiseId = randomUUID();
  const bizA = randomUUID(); // franchise member, restaurant
  const bizSalon = randomUUID(); // salon (non-food default)
  const brandCatalog = randomUUID();
  const businesses = [bizA, bizSalon];
  const events: unknown[][] = [];

  const business = (id: string, type: string, inFranchise: boolean) =>
    prisma.business.create({
      data: {
        id,
        name: `Cat3 ${run}`,
        slug: `cat3-${id.slice(0, 8)}-${run}`,
        type,
        ownerId,
        address: {},
        contact: {},
        businessInfo: {},
        settings: {},
        ...(inFranchise ? { franchiseId } : {}),
      },
    });

  /**
   * The head numbers, the rows and the business's own menu (its own rows
   * assembled: what the retired JSON copy used to hold), in one snapshot.
   */
  const state = async (businessId: string) => {
    const [head] = await loadHeads(prisma, businessId);
    const rows = await loadCatalogRows(prisma, businessId, headInfo(head));
    const own = await loadWritableCatalogRows(
      prisma,
      businessId,
      headInfo(head),
    );
    return { head, rows, json: menuDataOf(assembleMenu(own)) as MenuData };
  };

  /** The head is current; price book and the rows-only parity agree. */
  const expectParity = async (businessId: string) => {
    const { head, rows, json } = await state(businessId);
    expect(head.rowsRevision).toBe(head.revision);
    expect(head.catalogId).toBeTruthy();
    // The price book of this revision is the old builder's over what
    // `GET …/menu` serves: the JSON for a single outlet, the effective menu
    // (own ∪ brand, LOC-1) for a franchise member.
    const [book] = await prisma.$queryRaw<{ pricing: unknown }[]>`
      SELECT pricing FROM menu_revisions
       WHERE business_id = ${businessId} AND revision = ${head.revision}`;
    const served = menuDataOf(await readMenu(prisma, businessId));
    expect(book?.pricing).toEqual(
      JSON.parse(JSON.stringify(priceBookOf(served))),
    );
    if (businessId === bizSalon) {
      expect(book?.pricing).toEqual(
        JSON.parse(JSON.stringify(priceBookOf(json))),
      );
    }
    // The parity tool agrees (same check the deploy gate runs).
    const tool = await parityOne(prisma, businessId);
    expect(tool.ok).toBe(true);
    return { head, rows, json };
  };

  beforeAll(async () => {
    Logger.overrideLogger(['error']);
    prisma = new PrismaService();
    await prisma.$connect();
    await prisma.user.create({
      data: { id: ownerId, email: `cat3-${run}@example.test`, name: 'Owner' },
    });
    await prisma.franchise.create({
      data: {
        id: franchiseId,
        name: `Brand ${run}`,
        slug: `cat3-brand-${run}`,
        ownerId,
      },
    });
    await business(bizA, 'restaurant', true);
    await business(bizSalon, 'salon', false);
    // A brand catalog with one item the member outlet must not write.
    await prisma.catalog.create({
      data: { id: brandCatalog, franchiseId, currency: 'INR' },
    });
    await prisma.catalogCategory.create({
      data: { catalogId: brandCatalog, id: 'brand-cat', name: 'Brand' },
    });
    await prisma.catalogItem.create({
      data: {
        catalogId: brandCatalog,
        id: 'brand-item',
        categoryId: 'brand-cat',
        name: 'Brand Burger',
        price: '199',
      },
    });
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
      { emit: (...a: unknown[]) => events.push(a) } as never,
      new CatalogRepository(prisma),
      new CatalogReader(prisma),
    );
  });

  afterAll(async () => {
    if (!prisma) return;
    await prisma.catalog.deleteMany({ where: { id: brandCatalog } });
    // catalog_combo_components → catalog_items (component) is NO ACTION, and
    // Postgres can check it before the cascade from catalogs reaches the
    // combo rows, so a business with combo rows can't be deleted in one
    // statement (pre-existing CAT-1 schema issue; reported). Combos first.
    await prisma.$executeRaw`
      DELETE FROM catalog_combo_components
       WHERE catalog_id IN (SELECT id FROM catalogs WHERE business_id = ANY(${businesses}::text[]))`;
    await purgeBusinesses(prisma, businesses);
    await prisma.franchise.deleteMany({ where: { id: franchiseId } });
    await prisma.user.deleteMany({ where: { id: ownerId } });
    await prisma.$disconnect();
  });

  let mains: string;
  let drinks: string;
  let burger: string;
  let fries: string;
  let sauces: string;

  it('a first write creates the head, the catalog and the rows (self-heal from empty)', async () => {
    const cat = await menu.createCategory(bizA, { name: 'Mains' }, 'u-1');
    mains = cat.id;
    expect(cat).toMatchObject({
      name: 'Mains',
      requiresKitchen: true,
      version: 1,
    });
    const { head } = await expectParity(bizA);
    expect(head.revision).toBe(1);
  });

  it('new categories default requiresKitchen from the business type', async () => {
    const salonCat = await menu.createCategory(
      bizSalon,
      { name: 'Hair' },
      'u-1',
    );
    expect(salonCat.requiresKitchen).toBe(false);
    const explicit = await menu.createCategory(
      bizSalon,
      { name: 'Retail', requiresKitchen: true },
      'u-1',
    );
    expect(explicit.requiresKitchen).toBe(true);
    await expectParity(bizSalon);
  });

  it('every write path leaves rows that assemble to the JSON', async () => {
    drinks = (await menu.createCategory(bizA, { name: 'Drinks' }, 'u-1')).id;
    const group = await menu.createModifierGroup(
      bizA,
      {
        name: 'Sauces',
        multiSelect: true,
        options: [
          { name: 'Ketchup', price: 0 },
          { name: 'Mayo', price: 10.5 },
        ],
      },
      'u-1',
    );
    sauces = group.id;
    const b = await menu.createItem(
      bizA,
      {
        name: 'Burger',
        price: 120,
        categoryId: mains,
        barcode: `89${run}`,
        taxCode: '996331',
        customTaxRate: 5,
        isVegetarian: false,
        preparationTime: 12,
        modifiers: {
          sizes: [{ name: 'Large', price: 30, sortOrder: 1 }],
          addOns: [{ name: 'Cheese', price: 15, sortOrder: 1 }],
          removals: ['Onion'],
        },
        modifierGroupIds: [sauces],
        translations: { hi: { name: 'बर्गर' } },
      },
      'u-1',
    );
    burger = b.id;
    fries = (
      await menu.createItem(
        bizA,
        { name: 'Fries', price: 60, categoryId: mains },
        'u-1',
      )
    ).id;
    await expectParity(bizA);

    const combo = await menu.createItem(
      bizA,
      {
        name: 'Meal',
        price: 160,
        categoryId: mains,
        isCombo: true,
        comboComponents: [
          { menuItemId: burger, quantity: 1 },
          { menuItemId: fries, quantity: 2 },
        ],
      },
      'u-1',
    );
    await menu.updateItem(
      bizA,
      burger,
      { price: 125, expectedVersion: b.version },
      'u-1',
    );
    await menu.updateModifierGroup(
      bizA,
      sauces,
      {
        options: [
          { id: group.options[1].id, name: 'Mayo', price: 12 },
          { name: 'Mustard', price: 5 },
        ],
      },
      'u-1',
    );
    await menu.detachItemModifierGroup(bizA, burger, sauces, 'u-1');
    await menu.attachItemModifierGroup(bizA, burger, sauces, 0, 'u-1');
    await menu.bulkUpdatePrices(bizA, 'u-1', [
      { itemId: fries, newPrice: 65 },
      { itemId: combo.id, newPrice: 170 },
    ]);
    await menu.bulkUpdateAvailability(bizA, [fries], false, 'u-1');
    await menu.toggleItemAvailability(bizA, fries, 'u-1');
    const qg = await menu.createGroup(
      bizA,
      { name: 'Lunch', itemIds: [burger, fries] },
      'u-1',
    );
    await menu.updateGroup(
      bizA,
      qg.id,
      { name: 'Lunch deals', expectedVersion: 1 },
      'u-1',
    );
    await menu.savePOSLayout(
      bizA,
      {
        tabs: [
          { id: 't1', type: 'category', referenceId: mains, sortOrder: 0 },
          { id: 't2', type: 'group', referenceId: qg.id, sortOrder: 1 },
        ],
      },
      'u-1',
    );
    const reordered = await menu.reorderCategories(
      bizA,
      [drinks, mains],
      'u-1',
    );
    await menu.updateCategory(
      bizA,
      drinks,
      {
        description: 'Cold',
        expectedVersion: reordered.find((c) => c.id === drinks).version,
      },
      'u-1',
    );
    await menu.bulkImportItems(bizA, 'u-1', [
      { name: 'Cola', price: 40, category: 'Drinks' },
      { name: 'Brownie', price: 90, category: 'Desserts' },
    ]);
    await expectParity(bizA);

    // Delete paths: the item is archived (combos still name it), its codes go.
    await menu.deleteItem(bizA, fries, 'u-1');
    await menu.deleteGroup(bizA, qg.id, 'u-1');
    await menu.deleteModifierGroup(bizA, sauces, 'u-1');
    const { rows, json } = await expectParity(bizA);
    expect(json.items.find((i) => i.id === fries)).toBeUndefined();
    const archived = rows.items.find((i) => i.id === fries);
    expect(archived?.archivedAt).toBeDefined();
    expect(rows.comboComponents.some((c) => c.componentItemId === fries)).toBe(
      true,
    );
    expect(json.posLayout?.tabs.map((t) => t.id)).toEqual(['t1']);
    // A category whose only items are archived can be deleted (it stays as
    // a hidden placeholder for the archived rows' FK).
    const temp = await menu.createCategory(bizA, { name: 'Temp' }, 'u-1');
    const tempItem = await menu.createItem(
      bizA,
      { name: 'Gone', price: 1, categoryId: temp.id },
      'u-1',
    );
    await menu.deleteItem(bizA, tempItem.id, 'u-1');
    await menu.deleteCategory(bizA, temp.id, 'u-1');
    const after = await expectParity(bizA);
    expect(after.rows.categories.find((c) => c.id === temp.id)).toMatchObject({
      name: '',
      isActive: false,
    });
  });

  it('a template seed is one write', async () => {
    const [before] = await loadHeads(prisma, bizSalon);
    const r = await menu.seedTemplate(bizSalon, 'u-1', 'salon');
    expect(r.categoriesCreated).toBeGreaterThan(0);
    const { head } = await expectParity(bizSalon);
    expect(head.revision).toBe(before.revision + 1);
  });

  it('CAT-04: concurrent edits of different items in one category both survive', async () => {
    const meal = (await menu.getMenu(bizA)).items.find(
      (i) => i.name === 'Meal',
    );
    expect(meal.categoryId).toBe(mains);
    for (let k = 0; k < 3; k++) {
      // Both editors loaded the menu before either saved (the old JSON
      // writer then kept only the last one's copy of the items section).
      await Promise.all([
        menu.updateItem(bizA, burger, { name: `Burger ${k}` }, 'u-a'),
        menu.updateItem(bizA, meal.id, { price: 200 + k }, 'u-b'),
      ]);
      const { json } = await expectParity(bizA);
      expect(json.items.find((i) => i.id === burger)?.name).toBe(`Burger ${k}`);
      expect(json.items.find((i) => i.name === 'Meal')?.price).toBe(200 + k);
    }
  });

  it('a stale expectedVersion is a 409 and writes nothing', async () => {
    const current = (await menu.getMenu(bizA)).items.find(
      (i) => i.id === burger,
    );
    await menu.updateItem(
      bizA,
      burger,
      { price: 130, expectedVersion: current.version },
      'u-a',
    );
    const [head] = await loadHeads(prisma, bizA);
    const err = await menu
      .updateItem(
        bizA,
        burger,
        { price: 1, expectedVersion: current.version },
        'u-b',
      )
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ConflictException);
    expect((err as ConflictException).getResponse()).toMatchObject({
      code: 'CATALOG_VERSION_CONFLICT',
      details: {
        kind: 'item',
        id: burger,
        currentVersion: current.version + 1,
      },
    });
    const [still] = await loadHeads(prisma, bizA);
    expect(still.revision).toBe(head.revision);
    const now = (await menu.getMenu(bizA)).items.find((i) => i.id === burger);
    expect(now.price).toBe(130);
    // Without expectedVersion: last writer wins for this row.
    await menu.updateItem(bizA, burger, { price: 131 }, 'u-b');
    await expectParity(bizA);
  });

  it('CAT-7a: a head whose rows_revision lags is written from the rows, never rebuilt', async () => {
    const before = await state(bizA);
    // Something moved the revision without the rows (no writer does since
    // CAT-3; a pre-CAT-3 build would have): the rows stay the truth.
    await prisma.$executeRaw`
      UPDATE menu_items SET revision = revision + 1
       WHERE id = ${before.head.id} AND business_id = ${bizA}`;
    await menu.updateCategory(bizA, drinks, { description: 'Iced' }, 'u-1');
    const { json } = await expectParity(bizA);
    expect(json.items.map((i) => [i.id, i.name, i.price])).toEqual(
      before.json.items.map((i) => [i.id, i.name, i.price]),
    );
    expect(json.categories.find((c) => c.id === drinks)?.description).toBe(
      'Iced',
    );
  });

  it('a member outlet cannot write the brand catalog', async () => {
    // The writer reads only the outlet's own catalog: the brand item is not
    // on its menu, so an outlet edit of it is a 404 and nothing moves.
    await expect(
      menu.updateItem(bizA, 'brand-item', { price: 1 }, 'u-1'),
    ).rejects.toBeInstanceOf(NotFoundException);
    const own = await loadWritableCatalogRows(prisma, bizA, {
      revision: 0,
      menuVersion: 1,
    });
    expect(own.items.some((i) => i.catalogId === brandCatalog)).toBe(false);
    // The low-level writer refuses rows naming the brand catalog…
    const diff = emptyRowDiff();
    diff.items.update.push({
      row: {
        catalogId: brandCatalog,
        id: 'brand-item',
        categoryId: 'brand-cat',
        name: 'Hacked',
        price: '1',
        isCombo: false,
        sortOrder: 0,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      },
      version: 1,
    });
    await expect(
      prisma.$transaction((tx) => applyRowDiff(tx, bizA, brandCatalog, diff)),
    ).rejects.toThrow();
    // … and inserts / upserts naming it land nowhere (guarded in SQL).
    const insert = emptyRowDiff();
    insert.items.insert.push({
      catalogId: brandCatalog,
      id: `smuggled-${run}`,
      categoryId: 'brand-cat',
      name: 'Smuggled',
      price: '1',
      isCombo: false,
      sortOrder: 0,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    });
    await expect(
      prisma.$transaction((tx) => applyRowDiff(tx, bizA, brandCatalog, insert)),
    ).rejects.toThrow(/own catalog/);
    const upsert = emptyRowDiff();
    upsert.food.upsert.push({
      catalogId: brandCatalog,
      itemId: 'brand-item',
      isVegetarian: true,
    });
    await expect(
      prisma.$transaction((tx) => applyRowDiff(tx, bizA, brandCatalog, upsert)),
    ).rejects.toThrow(/own catalog/);
    const [{ n }] = await prisma.$queryRaw<{ n: number }[]>`
      SELECT (SELECT count(*) FROM catalog_items WHERE catalog_id = ${brandCatalog})::int
           + (SELECT count(*) FROM catalog_item_food WHERE catalog_id = ${brandCatalog})::int AS n`;
    expect(n).toBe(1);
    const [brand] = await prisma.$queryRaw<{ name: string; price: string }[]>`
      SELECT name, price::text FROM catalog_items
       WHERE catalog_id = ${brandCatalog} AND id = 'brand-item'`;
    expect(brand).toEqual({ name: 'Brand Burger', price: '199.0000' });
  });

  it('LOC-1: the brand item is in the effective catalog (served and priced) but stays unwritable; the compat copy stays own', async () => {
    const full = await menu.getMenu(bizA);
    expect(full.items.find((i) => i.id === 'brand-item')).toMatchObject({
      name: 'Brand Burger',
      price: 199,
    });
    expect(full.categories.some((c) => c.id === 'brand-cat')).toBe(true);
    const priced = await menu.getPricingMenu(bizA, ['brand-item']);
    expect(priced.items.map((i) => [i.id, i.price])).toEqual([
      ['brand-item', 199],
    ]);
    expect((await menu.getItemById(bizA, 'brand-item')).name).toBe(
      'Brand Burger',
    );
    const page = await menu.getItems(bizA, undefined, { q: 'Brand' });
    expect(page.items.some((i) => i.id === 'brand-item')).toBe(true);
    await expect(
      menu.updateItem(bizA, 'brand-item', { price: 1 }, 'u-1'),
    ).rejects.toBeInstanceOf(NotFoundException);
    const { json: own } = await state(bizA);
    expect(own.items.some((i) => i.id === 'brand-item')).toBe(false);
    // Not a member: never sees it.
    const salon = await menu.getMenu(bizSalon);
    expect(salon.items.some((i) => i.id === 'brand-item')).toBe(false);
  });

  it('derives catalog_codes.scope_key from the catalog owner', async () => {
    const [head] = await loadHeads(prisma, bizA);
    const codes = await prisma.$queryRaw<{ scope_key: string; code: string }[]>`
      SELECT scope_key, code FROM catalog_codes WHERE catalog_id = ${head.catalogId}`;
    expect(codes.length).toBeGreaterThan(0);
    for (const c of codes) expect(c.scope_key).toBe(`b:${bizA}`);
  });

  it('counts the statements of a catalog write', async () => {
    const item = (await menu.getMenu(bizA)).items.find((i) => i.id === burger);
    const edit = await countQueries(() =>
      menu.updateItem(
        bizA,
        burger,
        { price: 140, expectedVersion: item.version },
        'u-1',
      ),
    );
    const bulk = await countQueries(() =>
      menu.bulkUpdatePrices(bizA, 'u-1', [{ itemId: burger, newPrice: 141 }]),
    );
    const create = await countQueries(() =>
      menu.createItem(
        bizA,
        { name: 'Count', price: 9, categoryId: mains },
        'u-1',
      ),
    );
    // eslint-disable-next-line no-console
    console.log(
      `CAT-3 statements: item edit ${edit.count}, bulk price ${bulk.count}, create item ${create.count}`,
    );
    // An item of a combo (the burger) plans in full: BEGIN, the narrowed
    // snapshot read (it answers "combo-linked"), lock head, load rows,
    // UPDATE item, UPDATE head (revision only, CAT-7a), change_log,
    // menu_revisions, COMMIT (§3.8: ≤ 8 for the full plan, + the snapshot).
    expect(edit.count).toBeLessThanOrEqual(9);
    expect(bulk.count).toBeLessThanOrEqual(9);
    // Catalog-write scale: an item outside any combo is narrowed: BEGIN,
    // snapshot read (rows of the item + head, unlocked), the staged price
    // book, lock head, UPDATE item, one statement for the bump + change_log
    // + book renumbering, COMMIT.
    const plain = await countQueries(() =>
      menu.updateItem(bizA, create.result.id, { price: 10 }, 'u-1'),
    );
    const plainBulk = await countQueries(() =>
      menu.bulkUpdatePrices(bizA, 'u-1', [
        { itemId: create.result.id, newPrice: 11 },
      ]),
    );
    console.log(
      `Narrowed statements: item edit ${plain.count}, bulk price ${plainBulk.count}`,
    );
    expect(plain.count).toBeLessThanOrEqual(7);
    expect(plainBulk.count).toBeLessThanOrEqual(7);
    for (const s of [
      ...edit.statements,
      ...bulk.statements,
      ...create.statements,
    ]) {
      expect(s).not.toMatch(/SET categories/);
    }
    await expectParity(bizA);
  });

  it('CAT-7a: a business with no catalog gets an empty one on its first write (rows only)', async () => {
    const fresh = randomUUID();
    await business(fresh, 'restaurant', false);
    try {
      expect((await menu.getMenu(fresh)).items).toEqual([]);
      await menu.createCategory(fresh, { name: 'First' }, 'u-1');
      const { head, json } = await expectParity(fresh);
      expect(head.catalogId).toBeTruthy();
      expect(json.categories.map((c) => c.name)).toEqual(['First']);
      expect(json.items).toEqual([]);
    } finally {
      await purgeBusinesses(prisma, [fresh]);
    }
  });
});
