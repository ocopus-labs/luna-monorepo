/* eslint-disable @typescript-eslint/no-unnecessary-type-assertion -- real-DB test: narrowing after expects */
// Catalog-write scale (retail-erp-plan §6 Lane C, after RX-17), against a
// REAL database (pos_test), through the real Menu, variant, generator and
// brand services: an item-narrowed catalog write (`CatalogRepository.write`
// with `scope`) is the full write, byte for byte where it matters.
//
// 1. Twins: two businesses with the same catalog; every opted-in edit runs
//    narrowed on A and in full on B (`CATALOG_NARROW_WRITES=off`). After
//    each: the same GET menu (timestamps aside), the same code rows, the
//    same price book (canonical) and the same change set; A's stored price
//    book equals `priceBookOf` of its full menu, its change set equals
//    `changedItemIds` of the full menus around the write, and the delta
//    catalog applied to the menu before equals the menu after.
// 2. Fallbacks give the full write's outcome: an item in a combo, a code
//    another item holds (the full write names the clash), a generator SKU
//    clash.
// 3. LOC-1: an outlet of a brand: an own edit, an own edit that frees a
//    code a brand item carries (the brand item comes back), an override of
//    a brand item, and a brand write fanned out to the members: each price
//    book equals the full one and each change set equals the full diff.
// 4. A head without a price book row falls back to the full book.
//
// Opt-in, and it refuses any database but pos_test:
//
//   DATABASE_URL=<pos_test url> pnpm --filter api exec jest \
//     --config ./test/jest-e2e.json test/catalog-narrow-writes.e2e-spec.ts --forceExit
import { randomUUID } from 'crypto';
import { Logger } from '@nestjs/common';
import {
  applyCatalogDelta,
  compareMenuItems,
  type CatalogDeltaChanges,
} from '@ocopus/domain';
import { PrismaService } from 'src/modules/prisma/prisma.service';
import { MenuService } from 'src/modules/menu/menu.service';
import { MenuVariantService } from 'src/modules/menu/menu-variant.service';
import { MenuVariantGenerateService } from 'src/modules/menu/menu-variant-generate.service';
import type { MenuResponse } from 'src/modules/menu/interfaces';
import {
  BrandCatalogRepository,
  CatalogReader,
  CatalogRepository,
  catalogWriteStats,
  changedItemIds,
  PRICE_BOOK_REBUILD_EVERY,
  menuDataOf,
  readMenu,
} from 'src/modules/catalog';
import { canonicalMenu } from 'src/modules/catalog/catalog-normalise';
import { StockAvailabilityService } from 'src/modules/inventory/stock-availability.service';
import { AuditLogService } from 'src/lib/common';
import {
  priceBookOf,
  readPriceBook,
  recordMenuRevision,
} from 'src/lib/sync/price-book';
import { seedCatalogFromBlob } from './helpers/seed-catalog';
import { purgeBusinesses } from './helpers/golden-cleanup';

// Minted ids (new variants) come from a counter both twins replay.
const mockMint = { round: 0, n: 0 };
jest.mock('uuid', () => ({
  v4: () => `mint-${mockMint.round}-${++mockMint.n}`,
}));

const url = process.env.DATABASE_URL ?? '';
const enabled = /\/pos_test(\?|$)/.test(url);
const d = enabled ? describe : describe.skip;

type Menu = MenuResponse & Record<string, unknown>;
const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;
const errorOf = (o: { ok: boolean; e?: Error }) => (o.ok ? undefined : o.e);

const BLOB = {
  categories: [
    { id: 'c-wear', name: 'Wear', isActive: true, requiresKitchen: false },
    { id: 'c-acc', name: 'Accessories', isActive: true },
  ],
  items: [
    ...Array.from({ length: 6 }, (_, i) => ({
      id: `p${i}`,
      categoryId: i < 3 ? 'c-wear' : 'c-acc',
      name: `Plain ${i}`,
      price: 100 + i,
      sku: `SKU-P${i}`,
      barcode: `89000000000${i}`,
      isAvailable: true,
      ...(i === 2 && { modifierGroupIds: ['g-wrap'] }),
      ...(i === 3 && {
        modifiers: { sizes: [{ id: 'o-big', name: 'Big', price: 20 }] },
      }),
    })),
    {
      id: 'k1',
      categoryId: 'c-acc',
      name: 'Combo',
      price: 180,
      isCombo: true,
      comboComponents: [{ menuItemId: 'p5', name: 'Plain 5', quantity: 1 }],
    },
    {
      id: 's1',
      categoryId: 'c-wear',
      name: 'Style 1',
      price: 999,
      mrp: 1299,
      styleCode: 'ST1',
      taxCode: '6109',
      customTaxRate: 5,
      variantAxes: [
        { key: 'size', label: 'Size' },
        { key: 'colour', label: 'Colour' },
      ],
      variants: ['S', 'M', 'L'].flatMap((size, a) =>
        ['Red', 'Blue'].map((colour, b) => ({
          id: `s1-${size}-${colour}`,
          values: { size, colour },
          sku: `ST1-${size}-${colour}`,
          sortOrder: a * 2 + b,
          ...(size === 'L' && { price: 1099 }),
        })),
      ),
    },
    {
      id: 's2',
      categoryId: 'c-wear',
      name: 'Style 2',
      price: 799,
      styleCode: 'ST2',
    },
  ],
  modifierGroups: [
    {
      id: 'g-wrap',
      name: 'Wrap',
      options: [{ id: 'o-wrap', name: 'Gift wrap', price: 30 }],
    },
  ],
  groups: [{ id: 'q1', name: 'Quick', itemIds: ['p0', 'p1'] }],
};

d('catalog-write scale: narrowed writes = full writes on pos_test', () => {
  let prisma: PrismaService;
  let menu: MenuService;
  let repo: CatalogRepository;
  let variants: MenuVariantService;
  let gen: MenuVariantGenerateService;
  let brandRepo: BrandCatalogRepository;
  const run = randomUUID().slice(0, 8);
  const ownerId = randomUUID();
  const A = randomUUID(); // narrowed
  const B = randomUUID(); // full (kill switch)
  const brandF = randomUUID();
  const brandCatalog = randomUUID();
  const outlet = randomUUID();
  const outlet2 = randomUUID();
  const businesses = [A, B, outlet, outlet2];

  const business = (id: string, franchiseId?: string) =>
    prisma.business.create({
      data: {
        id,
        name: `CATW ${run}`,
        slug: `catw-${id.slice(0, 8)}-${run}`,
        type: 'retail',
        ownerId,
        address: {},
        contact: {},
        businessInfo: {},
        settings: {},
        ...(franchiseId && {
          franchiseId,
          franchiseRelation: 'company',
          hqAccess: 'manager',
          franchiseJoinedAt: new Date(),
        }),
      },
    });

  const wire = async (id: string): Promise<Menu> =>
    clone(await readMenu(prisma, id)) as Menu;

  /** The menu without what differs between twins (timestamps). */
  const comparable = (m: Menu) =>
    JSON.parse(
      JSON.stringify({ ...m, items: [...m.items].sort(compareMenuItems) }),
      (k, v: unknown) =>
        k === 'updatedAt' || k === 'createdAt' || k === 'lastPublished'
          ? undefined
          : v,
    ) as unknown;

  const codes = async (id: string) =>
    prisma.$queryRaw<unknown[]>`
      SELECT k.kind, k.code, k.target_kind, k.target_id FROM catalog_codes k
        JOIN catalogs c ON c.id = k.catalog_id AND c.business_id = ${id}
       ORDER BY 1, 2`;

  const revisionRow = async (id: string) => {
    const [row] = await prisma.$queryRaw<
      {
        revision: number;
        changes: { items: string[] } | null;
      }[]
    >`SELECT revision, changes FROM menu_revisions
       WHERE business_id = ${id} ORDER BY revision DESC LIMIT 1`;
    // RX-17b: the book materialised (a v3 row is a delta against a full one).
    return {
      ...row,
      pricing: await readPriceBook(prisma, id, Number(row.revision)),
    };
  };

  /**
   * The head's stored price book is the full effective menu's, its change
   * set the full menus' diff, and the delta catalog folds `before` into
   * the menu now.
   */
  const expectRevisionExact = async (
    id: string,
    before: Menu,
    opts: { unrecorded?: boolean } = {},
  ) => {
    const after = await wire(id);
    const row = await revisionRow(id);
    expect(Number(row.revision)).toBe(after.revision);
    const full = priceBookOf(menuDataOf(after));
    const stored = row.pricing as ReturnType<typeof priceBookOf>;
    expect(stored.v).toBe(full.v);
    expect(canonicalMenu(stored)).toEqual(canonicalMenu(full));
    if (opts.unrecorded) {
      // A full bump records no change set: devices refetch the menu.
      expect(row.changes).toBeNull();
      expect((await menu.getCatalogChanges(id, before.revision)).full).toBe(
        true,
      );
      return after;
    }
    expect(row.changes?.items ?? null).toEqual(changedItemIds(before, after));
    const delta = await menu.getCatalogChanges(id, before.revision);
    expect(delta.full).toBe(false);
    const applied = applyCatalogDelta(
      clone(before),
      clone(delta) as unknown as CatalogDeltaChanges,
    );
    expect(comparable(applied as Menu)).toEqual(comparable(after));
    return after;
  };

  /** `f(id)` narrowed on A and in full on B; both outcomes and books agree. */
  const twin = async (
    f: (id: string) => Promise<unknown>,
    expectNarrowed = true,
  ) => {
    const beforeA = await wire(A);
    const stats = { ...catalogWriteStats };
    mockMint.round += 1;
    mockMint.n = 0;
    const outA = await f(A).then(
      (v) => ({ ok: true as const, v }),
      (e: Error) => ({ ok: false as const, e }),
    );
    const narrowed = catalogWriteStats.narrowed - stats.narrowed;
    const fellBack = catalogWriteStats.fallbacks - stats.fallbacks;
    process.env.CATALOG_NARROW_WRITES = 'off';
    mockMint.n = 0;
    const outB = await f(B)
      .then(
        (v) => ({ ok: true as const, v }),
        (e: Error) => ({ ok: false as const, e }),
      )
      .finally(() => {
        delete process.env.CATALOG_NARROW_WRITES;
      });
    expect(outA.ok).toBe(outB.ok);
    if (!outA.ok || !outB.ok) {
      expect(errorOf(outA)?.message).toBe(errorOf(outB)?.message);
      expect((outA as { e: { constructor: unknown } }).e.constructor).toBe(
        (outB as { e: { constructor: unknown } }).e.constructor,
      );
    }
    if (expectNarrowed) {
      expect({ narrowed, fellBack }).toEqual(
        outA.ok ? { narrowed: 1, fellBack: 0 } : { narrowed: 0, fellBack: 0 },
      );
    } else {
      expect(fellBack).toBe(1);
    }
    const [a, b] = [await wire(A), await wire(B)];
    expect(comparable(a)).toEqual(comparable(b));
    expect(await codes(A)).toEqual(await codes(B));
    const [ra, rb] = [await revisionRow(A), await revisionRow(B)];
    expect(Number(ra.revision)).toBe(Number(rb.revision));
    expect(canonicalMenu(ra.pricing)).toEqual(canonicalMenu(rb.pricing));
    expect(ra.changes).toEqual(rb.changes);
    if (outA.ok && a.revision !== beforeA.revision) {
      await expectRevisionExact(A, beforeA);
    }
    return { outA, outB };
  };

  beforeAll(async () => {
    Logger.overrideLogger(['error']);
    prisma = new PrismaService();
    await prisma.$connect();
    repo = new CatalogRepository(prisma);
    const reader = new CatalogReader(prisma);
    const emitter = { emit: () => true } as never;
    brandRepo = new BrandCatalogRepository(prisma, repo);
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
      emitter,
      repo,
      reader,
    );
    variants = new MenuVariantService(
      repo,
      reader,
      new AuditLogService(prisma),
      emitter,
    );
    gen = new MenuVariantGenerateService(
      prisma,
      repo,
      reader,
      new StockAvailabilityService(prisma),
      emitter,
    );
    await prisma.user.create({
      data: { id: ownerId, email: `catw-${run}@example.test`, name: 'Owner' },
    });
    await prisma.franchise.create({
      data: { id: brandF, name: `Brand ${run}`, slug: `catw-${run}`, ownerId },
    });
    for (const id of [A, B]) {
      await business(id);
      const head = await seedCatalogFromBlob(prisma, id, BLOB);
      await recordMenuRevision(
        prisma,
        id,
        head.revision,
        menuDataOf(await readMenu(prisma, id)),
      );
    }
    await business(outlet, brandF);
    await business(outlet2, brandF);
  }, 120_000);

  afterAll(async () => {
    if (!prisma) return;
    await purgeBusinesses(prisma, businesses);
    await prisma.catalog.deleteMany({ where: { id: brandCatalog } });
    await prisma.franchise.deleteMany({ where: { id: brandF } });
    await prisma.user.deleteMany({ where: { id: ownerId } });
    await prisma.$disconnect();
  });

  it('1. every opted-in edit: narrowed on A = full on B', async () => {
    await twin((id) =>
      variants.updateVariant(
        id,
        's1',
        's1-M-Red',
        { price: 1049 } as never,
        ownerId,
      ),
    );
    await twin((id) =>
      variants.updateVariant(
        id,
        's1',
        's1-S-Blue',
        { isAvailable: false, barcode: '8901234567897' } as never,
        ownerId,
      ),
    );
    await twin((id) => variants.deleteVariant(id, 's1', 's1-L-Blue', ownerId));
    await twin((id) =>
      variants.setItemVariants(
        id,
        's2',
        {
          axes: [{ key: 'size', label: 'Size' }],
          variants: [
            { values: { size: '30' }, sku: 'ST2-30' },
            { values: { size: '32' }, sku: 'ST2-32', price: 849 },
          ],
        } as never,
        ownerId,
      ),
    );
    await twin((id) =>
      menu.updateItem(
        id,
        'p0',
        { price: 149, name: 'Plain zero' } as never,
        ownerId,
      ),
    );
    await twin((id) =>
      menu.updateItem(
        id,
        'p1',
        {
          categoryId: 'c-acc',
          sku: 'SKU-P1-NEW',
          barcode: '8900000000999',
        } as never,
        ownerId,
      ),
    );
    await twin((id) =>
      menu.updateItem(id, 'p2', { modifierGroupIds: [] } as never, ownerId),
    );
    await twin((id) => menu.toggleItemAvailability(id, 'p3', ownerId));
    await twin((id) =>
      menu.bulkUpdateAvailability(id, ['p0', 'p4', 's1'], false, ownerId),
    );
    await twin((id) =>
      menu.bulkUpdatePrices(id, ownerId, [
        { itemId: 'p0', newPrice: 155 },
        { itemId: 'p4', newPrice: 120 },
      ]),
    );
    // The generator: internal EAN-13s continue after every own code, SKUs
    // from the pattern.
    const generated = await twin((id) =>
      gen.generate(
        id,
        's2',
        {
          axes: [{ key: 'size', label: 'Size', values: ['30', '32', '34'] }],
          barcode: 'internal',
        } as never,
        ownerId,
      ),
    );
    expect(errorOf(generated.outA)?.message).toBeUndefined();
    // Two variants swap their SKUs in one set (the union of codes is the
    // same; the code rows move).
    await twin((id) =>
      variants.setItemVariants(
        id,
        's1',
        {
          axes: [
            { key: 'size', label: 'Size' },
            { key: 'colour', label: 'Colour' },
          ],
          variants: [
            {
              id: 's1-S-Red',
              values: { size: 'S', colour: 'Red' },
              sku: 'ST1-M-Red',
            },
            {
              id: 's1-M-Red',
              values: { size: 'M', colour: 'Red' },
              sku: 'ST1-S-Red',
            },
            { id: 's1-S-Blue', values: { size: 'S', colour: 'Blue' } },
            { id: 's1-M-Blue', values: { size: 'M', colour: 'Blue' } },
            { id: 's1-L-Red', values: { size: 'L', colour: 'Red' } },
          ],
        } as never,
        ownerId,
      ),
    );
    // Not found: the same 404 either way, nothing written.
    await twin((id) =>
      variants.updateVariant(id, 'nope', 'x', { price: 1 } as never, ownerId),
    );
    // A version that moved: the same 409.
    await twin((id) =>
      menu.updateItem(
        id,
        'p0',
        { price: 1, expectedVersion: 1 } as never,
        ownerId,
      ),
    );
  }, 300_000);

  it('2. fallbacks: the full write decides', async () => {
    // An item a combo uses.
    await twin(
      (id) => menu.updateItem(id, 'p5', { price: 222 } as never, ownerId),
      false,
    );
    // A barcode another item carries: the full write names the clash.
    await twin(
      (id) =>
        menu.updateItem(
          id,
          'p4',
          { barcode: '890000000000' } as never,
          ownerId,
        ),
      false,
    );
    // A SKU equal to another item's BARCODE (one namespace, RX-13): the
    // full write names the clash.
    await twin(
      (id) =>
        menu.updateItem(id, 'p4', { sku: '890000000000' } as never, ownerId),
      false,
    );
    // A variant SKU another item carries.
    await twin(
      (id) =>
        variants.updateVariant(
          id,
          's1',
          's1-M-Red',
          { sku: 'SKU-P4' } as never,
          ownerId,
        ),
      false,
    );
    // Option lists are not narrowed at all (no fallback counted).
    const before = { ...catalogWriteStats };
    await menu.updateItem(
      A,
      'p3',
      {
        modifiers: { sizes: [{ id: 'o-big', name: 'Bigger', price: 25 }] },
      } as never,
      ownerId,
    );
    expect(catalogWriteStats).toEqual(before);
  }, 300_000);

  it('3. LOC-1: an outlet of a brand: own edits, a freed brand code, an override, a brand write', async () => {
    await prisma.catalog.create({
      data: { id: brandCatalog, franchiseId: brandF, currency: 'INR' },
    });
    await prisma.$transaction(async (tx) => {
      await tx.catalogCategory.create({
        data: { catalogId: brandCatalog, id: 'catw-bcat', name: 'Brand' },
      });
      for (const [id, name, price, barcode] of [
        ['catw-b-shirt', 'Brand shirt', '1200', '8907777000011'],
        ['catw-b-belt', 'Brand belt', '600', null],
      ] as const) {
        await tx.catalogItem.create({
          data: {
            catalogId: brandCatalog,
            id,
            categoryId: 'catw-bcat',
            name,
            price,
            ...(barcode && { barcode }),
          },
        });
      }
      await tx.$executeRaw`
        INSERT INTO catalog_codes (scope_key, kind, code, catalog_id, target_kind, target_id)
        VALUES (${`f:${brandF}`}, 'barcode', '8907777000011', ${brandCatalog}, 'item', 'catw-b-shirt')`;
      return repo.bumpFranchiseMembersInTx(tx, brandF);
    });
    const oCat = (await menu.createCategory(outlet, { name: 'Local' }, ownerId))
      .id;
    const scarf = (
      await menu.createItem(
        outlet,
        { name: 'Local scarf', price: 300, categoryId: oCat } as never,
        ownerId,
      )
    ).id;
    // A twin by code a writer would refuse but rows may hold: the own item
    // carries the brand shirt's barcode, so the shirt is hidden here.
    const cap = (
      await menu.createItem(
        outlet,
        { name: 'Local cap', price: 250, categoryId: oCat } as never,
        ownerId,
      )
    ).id;
    await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`
        UPDATE catalog_items i SET barcode = '8907777000011'
          FROM catalogs c
         WHERE c.id = i.catalog_id AND c.business_id = ${outlet} AND i.id = ${cap}`;
      await tx.$executeRaw`
        INSERT INTO catalog_codes (scope_key, kind, code, catalog_id, target_kind, target_id)
        SELECT ${`b:${outlet}`}, 'barcode', '8907777000011', c.id, 'item', ${cap}
          FROM catalogs c WHERE c.business_id = ${outlet}`;
      await repo.bumpRevisionInTx(tx, outlet);
    });
    let held = await wire(outlet);
    expect(held.items.some((i) => i.id === 'catw-b-shirt')).toBe(false);

    // An own edit beside the brand.
    let stats = { ...catalogWriteStats };
    await menu.updateItem(outlet, scarf, { price: 320 } as never, ownerId);
    expect(catalogWriteStats.narrowed - stats.narrowed).toBe(1);
    held = await expectRevisionExact(outlet, held);

    // The own cap gives the code up: the brand shirt comes back.
    stats = { ...catalogWriteStats };
    await menu.updateItem(
      outlet,
      cap,
      { barcode: '8900000005555' } as never,
      ownerId,
    );
    expect(catalogWriteStats.narrowed - stats.narrowed).toBe(1);
    const back = await expectRevisionExact(outlet, held);
    expect(back.items.some((i) => i.id === 'catw-b-shirt')).toBe(true);
    expect((await revisionRow(outlet)).changes?.items).toEqual(
      [cap, 'catw-b-shirt'].sort(),
    );

    // The same through a brand VARIANT's code: the own cap takes a code a
    // brand variant carries (rows only), hiding the brand jeans; giving it
    // up brings them back.
    await prisma.$transaction(async (tx) => {
      await tx.catalogItem.create({
        data: {
          catalogId: brandCatalog,
          id: 'catw-b-jeans',
          categoryId: 'catw-bcat',
          name: 'Brand jeans',
          price: '1500',
        },
      });
      await tx.catalogVariant.create({
        data: {
          catalogId: brandCatalog,
          id: 'catw-b-jeans-32',
          itemId: 'catw-b-jeans',
          barcode: '8907777000028',
        },
      });
      await tx.$executeRaw`
        INSERT INTO catalog_codes (scope_key, kind, code, catalog_id, target_kind, target_id)
        VALUES (${`f:${brandF}`}, 'barcode', '8907777000028', ${brandCatalog}, 'variant', 'catw-b-jeans-32')`;
      await tx.$executeRaw`
        UPDATE catalog_items i SET barcode = '8907777000028'
          FROM catalogs c
         WHERE c.id = i.catalog_id AND c.business_id = ${outlet} AND i.id = ${cap}`;
      await tx.$executeRaw`
        UPDATE catalog_codes k SET code = '8907777000028'
          FROM catalogs c
         WHERE c.id = k.catalog_id AND c.business_id = ${outlet}
           AND k.target_kind = 'item' AND k.target_id = ${cap}`;
      await repo.bumpFranchiseMembersInTx(tx, brandF);
    });
    held = await wire(outlet);
    expect(held.items.some((i) => i.id === 'catw-b-jeans')).toBe(false);
    stats = { ...catalogWriteStats };
    await menu.updateItem(
      outlet,
      cap,
      { barcode: '8900000006666' } as never,
      ownerId,
    );
    expect(catalogWriteStats.narrowed - stats.narrowed).toBe(1);
    held = await expectRevisionExact(outlet, held);
    expect(held.items.some((i) => i.id === 'catw-b-jeans')).toBe(true);
    expect((await revisionRow(outlet)).changes?.items).toEqual(
      [cap, 'catw-b-jeans'].sort(),
    );

    // An override of a brand item: the patched book.
    await prisma.$transaction((tx) =>
      repo.writeOverrideInTx(tx, outlet, {
        catalogId: brandCatalog,
        targetKind: 'item',
        targetId: 'catw-b-belt',
        price: '650',
      }),
    );
    await expectRevisionExact(outlet, held);

    // A code moved from barcode to SKU on the same own item, while a brand
    // item carries it as a barcode: the brand item comes back (LOC-1
    // matches by kind). Exact book and change set, whichever plan ran.
    const scarfCode = '8907777000035';
    await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`
        UPDATE catalog_items SET barcode = ${scarfCode}
         WHERE catalog_id = ${brandCatalog} AND id = 'catw-b-belt'`;
      await tx.$executeRaw`
        INSERT INTO catalog_codes (scope_key, kind, code, catalog_id, target_kind, target_id)
        VALUES (${`f:${brandF}`}, 'barcode', ${scarfCode}, ${brandCatalog}, 'item', 'catw-b-belt')`;
      await tx.$executeRaw`
        UPDATE catalog_items i SET barcode = ${scarfCode}
          FROM catalogs c
         WHERE c.id = i.catalog_id AND c.business_id = ${outlet} AND i.id = ${scarf}`;
      await tx.$executeRaw`
        INSERT INTO catalog_codes (scope_key, kind, code, catalog_id, target_kind, target_id)
        SELECT ${`b:${outlet}`}, 'barcode', ${scarfCode}, c.id, 'item', ${scarf}
          FROM catalogs c WHERE c.business_id = ${outlet}`;
      await repo.bumpFranchiseMembersInTx(tx, brandF);
    });
    held = await wire(outlet);
    expect(held.items.some((i) => i.id === 'catw-b-belt')).toBe(false);
    await menu.updateItem(
      outlet,
      scarf,
      { barcode: null, sku: scarfCode } as never,
      ownerId,
    );
    held = await expectRevisionExact(outlet, held);
    expect(held.items.some((i) => i.id === 'catw-b-belt')).toBe(true);
    expect((await revisionRow(outlet)).changes?.items).toEqual(
      [scarf, 'catw-b-belt'].sort(),
    );

    // A brand write (HQ): each member patches its book with the brand items.
    let held2 = await wire(outlet2);
    await brandRepo.writeBrand(brandF, (draft) => {
      const belt = draft.items.find((i) => i.id === 'catw-b-belt');
      belt.price = 640;
      belt.name = 'Brand belt II';
    });
    held = await expectRevisionExact(outlet, held);
    held2 = await expectRevisionExact(outlet2, held2);
    expect((await revisionRow(outlet2)).changes?.items).toEqual([
      'catw-b-belt',
    ]);

    // A brand write that adds an item and archives another: appended and
    // removed entries.
    await brandRepo.writeBrand(brandF, (draft) => {
      draft.items = draft.items.filter((i) => i.id !== 'catw-b-jeans');
      draft.items.push({
        id: 'catw-b-sock',
        categoryId: 'catw-bcat',
        name: 'Brand sock',
        price: 90,
        isAvailable: true,
      } as never);
    });
    held = await expectRevisionExact(outlet, held);
    held2 = await expectRevisionExact(outlet2, held2);
    expect(held2.items.some((i) => i.id === 'catw-b-sock')).toBe(true);
    expect(held2.items.some((i) => i.id === 'catw-b-jeans')).toBe(false);

    // A banded price policy: the brand price moves so far that the outlet's
    // belt override (650) leaves the band and is cleared: that member takes
    // the full bump, the other a patch; both books exact.
    await prisma.$executeRaw`
      UPDATE catalogs SET price_policy = 'band', price_band_pct = 5
       WHERE id = ${brandCatalog}`;
    await brandRepo.writeBrand(brandF, (draft) => {
      const belt = draft.items.find((i) => i.id === 'catw-b-belt');
      belt.price = 1000;
    });
    const cleared = await prisma.$queryRaw<{ price: string | null }[]>`
      SELECT price::text AS price FROM catalog_outlet_overrides
       WHERE business_id = ${outlet} AND target_id = 'catw-b-belt'`;
    expect(cleared.every((o) => o.price === null)).toBe(true);
    await expectRevisionExact(outlet, held, { unrecorded: true });
    await expectRevisionExact(outlet2, held2);
  }, 300_000);

  it('4. a head without a price book row: the full book', async () => {
    const before = await wire(A);
    await prisma.$executeRaw`
      DELETE FROM menu_revisions WHERE business_id = ${A} AND revision = ${before.revision}`;
    await variants.updateVariant(
      A,
      's1',
      's1-M-Red',
      { price: 1051 } as never,
      ownerId,
    );
    const row = await revisionRow(A);
    const after = await wire(A);
    expect(canonicalMenu(row.pricing)).toEqual(
      canonicalMenu(priceBookOf(menuDataOf(after))),
    );
    expect(row.changes?.items).toEqual(['s1']);
  }, 120_000);

  it('5. concurrent narrowed writes: each lands once, in order, and the head book is the full one', async () => {
    // RX-17b: the staged book is a small delta now, so the unlocked phase
    // is short and a round can finish without any write planning again;
    // up to 4 rounds (each checked in full) until one has.
    let relocks = 0;
    for (let round = 0; round < 4 && relocks === 0; round++) {
      const before = await wire(A);
      const stats = { ...catalogWriteStats };
      const edits = [
        () =>
          menu.updateItem(
            A,
            'p0',
            { price: 301 + round * 10 } as never,
            ownerId,
          ),
        () =>
          menu.updateItem(
            A,
            'p1',
            { price: 302 + round * 10 } as never,
            ownerId,
          ),
        () =>
          menu.updateItem(
            A,
            'p4',
            { price: 303 + round * 10 } as never,
            ownerId,
          ),
        () =>
          variants.updateVariant(
            A,
            's1',
            's1-S-Red',
            { price: 1001 + round } as never,
            ownerId,
          ),
        () =>
          variants.updateVariant(
            A,
            's1',
            's1-M-Blue',
            { price: 1002 + round } as never,
            ownerId,
          ),
        () => menu.toggleItemAvailability(A, 'p3', ownerId),
      ];
      await Promise.all(edits.map((f) => f()));
      expect(catalogWriteStats.narrowed - stats.narrowed).toBe(edits.length);
      expect(catalogWriteStats.fallbacks - stats.fallbacks).toBe(0);
      // Started together: some saw the head move after their unlocked
      // snapshot and planned again under the lock.
      relocks += catalogWriteStats.relocks - stats.relocks;
      const after = await wire(A);
      expect(after.revision).toBe(before.revision + edits.length);
      const price = (id: string) => after.items.find((i) => i.id === id)?.price;
      expect([price('p0'), price('p1'), price('p4')]).toEqual(
        [301, 302, 303].map((x) => x + round * 10),
      );
      // One book per revision, none left under a temporary number.
      const rows = await prisma.$queryRaw<
        { revision: number; changes: unknown }[]
      >`
      SELECT revision, changes FROM menu_revisions
       WHERE business_id = ${A} AND revision > ${before.revision} ORDER BY revision`;
      expect(rows.map((r) => Number(r.revision))).toEqual(
        edits.map((_, k) => before.revision + 1 + k),
      );
      const [{ n }] = await prisma.$queryRaw<{ n: number }[]>`
      SELECT count(*)::int AS n FROM menu_revisions
       WHERE business_id = ${A} AND revision < 0`;
      expect(n).toBe(0);
      // The head's book is the full menu's; the delta across all of them folds.
      const row = await revisionRow(A);
      expect(canonicalMenu(row.pricing)).toEqual(
        canonicalMenu(priceBookOf(menuDataOf(after))),
      );
      const delta = await menu.getCatalogChanges(A, before.revision);
      expect(delta.full).toBe(false);
      const applied = applyCatalogDelta(
        clone(before),
        clone(delta) as unknown as CatalogDeltaChanges,
      );
      expect(comparable(applied as Menu)).toEqual(comparable(after));
    }
    expect(relocks).toBeGreaterThan(0);
  }, 300_000);

  it('6. a wrong entry a patch carries over is gone by the next periodic full rebuild', async () => {
    const start = await wire(A);
    // Corrupt an untouched item's entry in the head's book (RX-17b: in the
    // head row and in its base, so whichever holds p4's entry has it wrong).
    await prisma.$executeRaw`
      UPDATE menu_revisions
         SET pricing = jsonb_set(pricing, '{items}', COALESCE((
           SELECT jsonb_agg(CASE WHEN e->>'id' = 'p4'
                                 THEN jsonb_set(e, '{price}', '1') ELSE e END)
             FROM jsonb_array_elements(pricing->'items') e), '[]'::jsonb))
       WHERE business_id = ${A}
         AND revision IN (
           SELECT x.r FROM menu_revisions h,
                  LATERAL (VALUES (h.revision), (h.base_revision)) AS x(r)
            WHERE h.business_id = ${A} AND h.revision = ${start.revision}
              AND x.r IS NOT NULL)`;
    expect(
      (await revisionRow(A)).pricing?.items.find((i) => i.id === 'p4')?.price,
    ).toBe(1);
    let rev = start.revision;
    let k = 0;
    // Narrowed edits of another item until a multiple of the rebuild period.
    do {
      await menu.updateItem(
        A,
        'p0',
        { price: 400 + (k++ % 50) } as never,
        ownerId,
      );
      rev += 1;
      const row = await revisionRow(A);
      const p4 = row.pricing!.items.find((i) => i.id === 'p4');
      if (rev % PRICE_BOOK_REBUILD_EVERY !== 0) expect(p4?.price).toBe(1);
      else expect(p4?.price).not.toBe(1);
    } while (rev % PRICE_BOOK_REBUILD_EVERY !== 0);
    const after = await wire(A);
    expect(canonicalMenu((await revisionRow(A)).pricing)).toEqual(
      canonicalMenu(priceBookOf(menuDataOf(after))),
    );
  }, 300_000);
});
