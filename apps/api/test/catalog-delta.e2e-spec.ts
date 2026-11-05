/* eslint-disable @typescript-eslint/no-unnecessary-type-assertion -- real-DB test: narrowing after expects */
// RX-17 acceptance (CAT-10a, retail-erp-plan §6 Lane C), against a REAL
// database (pos_test), through the real Menu, catalog and variant services:
//
// 1. Delta = full: after each kind of catalog change (item edit, create,
//    delete, variants generated / edited, outlet overrides of an item, a
//    variant and an inline option, a category, a library group, a publish),
//    `applyCatalogDelta(menu at R, GET …/menu/changes?since=R)` equals
//    `GET …/menu` at the head (items in `compareMenuItems` order), one step
//    at a time and across many revisions at once; and the order pricing and
//    the reducer context built from it are identical.
// 2. The delta carries only what changed (one item for one edit).
// 3. `full: true` when the range isn't covered: a revision without change
//    records (franchise/brand bump), a pruned price book, `since` ahead.
// 4. LOC-1: an outlet of a brand: a brand write = full; an override of a
//    brand item / its inline option, a hidden brand item and an own item
//    beside the brand's are exact deltas.
// 5. Tenant isolation: a business's delta never names another's items.
// 6. The controller projects like `GET …/menu`: an old wire level gets
//    variant items masked, and the masked delta applies to the masked menu.
// 7. One statement per delta read.
//
// Opt-in, and it refuses any database but pos_test:
//
//   DATABASE_URL=<pos_test url> pnpm --filter api exec jest \
//     --config ./test/jest-e2e.json test/catalog-delta.e2e-spec.ts --forceExit
import { randomUUID } from 'crypto';
import { Logger } from '@nestjs/common';
import {
  applyCatalogDelta,
  compareMenuItems,
  foldMenuDelta,
  reducerContextFrom,
  type CatalogDeltaChanges,
} from '@ocopus/domain';
import { PrismaService } from 'src/modules/prisma/prisma.service';
import { MenuService } from 'src/modules/menu/menu.service';
import { MenuController } from 'src/modules/menu/menu.controller';
import { MenuVariantService } from 'src/modules/menu/menu-variant.service';
import { MenuVariantGenerateService } from 'src/modules/menu/menu-variant-generate.service';
import type { MenuResponse } from 'src/modules/menu/interfaces';
import { CatalogReader, CatalogRepository } from 'src/modules/catalog';
import { StockAvailabilityService } from 'src/modules/inventory/stock-availability.service';
import { AuditLogService } from 'src/lib/common';
import { priceSubmittedLines } from 'src/modules/order/order-line-pricing';
import { countQueries } from './helpers/query-count';
import { purgeBusinesses } from './helpers/golden-cleanup';

const url = process.env.DATABASE_URL ?? '';
const enabled = /\/pos_test(\?|$)/.test(url);
const d = enabled ? describe : describe.skip;

type Menu = MenuResponse & Record<string, unknown>;
const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;
/** Items in the order a device keeps them (`compareMenuItems`). */
const canonical = (m: Menu) => ({
  ...m,
  items: [...m.items].sort(compareMenuItems),
});

d('RX-17 delta catalog on pos_test', () => {
  let prisma: PrismaService;
  let menu: MenuService;
  let repo: CatalogRepository;
  let variants: MenuVariantService;
  let gen: MenuVariantGenerateService;
  const run = randomUUID().slice(0, 8);
  const ownerId = randomUUID();
  const brandF = randomUUID();
  const brandCatalog = randomUUID();
  const shop = randomUUID(); // no franchise
  const outlet = randomUUID(); // outlet of brand F
  const businesses = [shop, outlet];
  let cat: string;
  let tee: string;
  let jeans: string;
  let socks: string;

  const business = (id: string, franchiseId?: string) =>
    prisma.business.create({
      data: {
        id,
        name: `RX17d ${run}`,
        slug: `rx17d-${id.slice(0, 8)}-${run}`,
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
    clone(await menu.getMenu(id)) as Menu;
  const changes = async (id: string, since: number) =>
    clone(await menu.getCatalogChanges(id, since));

  /** Asserts delta(since) applied to `held` = the menu now; returns both. */
  const expectParity = async (id: string, held: Menu) => {
    const delta = await changes(id, held.revision);
    expect(delta.full).toBe(false);
    const applied = applyCatalogDelta(
      held,
      delta as unknown as CatalogDeltaChanges,
    );
    const full = await wire(id);
    expect(canonical(applied)).toEqual(canonical(full));
    // The reducer context and the pricing kit's menu side agree too.
    expect(reducerContextFrom(canonical(applied), null)).toEqual(
      reducerContextFrom(canonical(full), null),
    );
    return { delta: delta as Extract<typeof delta, { full: false }>, full };
  };

  const brandWrite = async (sql: () => Promise<unknown>) =>
    prisma.$transaction(async (tx) => {
      await sql();
      return repo.bumpFranchiseMembersInTx(tx, brandF);
    });

  beforeAll(async () => {
    Logger.overrideLogger(['error']);
    prisma = new PrismaService();
    await prisma.$connect();
    repo = new CatalogRepository(prisma);
    const reader = new CatalogReader(prisma);
    const emitter = { emit: () => true } as never;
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
      data: { id: ownerId, email: `rx17d-${run}@example.test`, name: 'Owner' },
    });
    await prisma.franchise.create({
      data: { id: brandF, name: `Brand ${run}`, slug: `rx17d-${run}`, ownerId },
    });
    await business(shop);
    await business(outlet, brandF);

    cat = (await menu.createCategory(shop, { name: 'Wear' }, ownerId)).id;
    tee = (
      await menu.createItem(
        shop,
        {
          name: 'Tee',
          price: 499,
          categoryId: cat,
          modifiers: { sizes: [{ name: 'Gift wrap', price: 30 }] },
        } as never,
        ownerId,
      )
    ).id;
    jeans = (
      await menu.createItem(
        shop,
        { name: 'Jeans', price: 1999, mrp: 2499, categoryId: cat } as never,
        ownerId,
      )
    ).id;
    socks = (
      await menu.createItem(
        shop,
        { name: 'Socks', price: 99, categoryId: cat } as never,
        ownerId,
      )
    ).id;

    // The brand catalog (rows directly + the §3.5 member fan-out, as the
    // LOC-1 e2e does) and one own item at the outlet.
    await prisma.catalog.create({
      data: { id: brandCatalog, franchiseId: brandF, currency: 'INR' },
    });
    await brandWrite(async () => {
      await prisma.catalogCategory.create({
        data: { catalogId: brandCatalog, id: 'rx17-bcat', name: 'Brand' },
      });
      for (const [id, name, price] of [
        ['rx17-b-shirt', 'Brand shirt', '1200'],
        ['rx17-b-belt', 'Brand belt', '600'],
      ] as const) {
        await prisma.catalogItem.create({
          data: {
            catalogId: brandCatalog,
            id,
            categoryId: 'rx17-bcat',
            name,
            price,
          },
        });
      }
      await prisma.catalogOptionGroup.create({
        data: {
          catalogId: brandCatalog,
          id: 'inl:rx17-b-shirt:sizes',
          ownerItemId: 'rx17-b-shirt',
          legacySlot: 'sizes',
          name: 'sizes',
        },
      });
      await prisma.catalogOption.create({
        data: {
          catalogId: brandCatalog,
          id: 'rx17-b-xl',
          groupId: 'inl:rx17-b-shirt:sizes',
          name: 'XL',
          price: '100',
        },
      });
    });
    const oCat = (await menu.createCategory(outlet, { name: 'Local' }, ownerId))
      .id;
    await menu.createItem(
      outlet,
      { name: 'Local scarf', price: 300, categoryId: oCat } as never,
      ownerId,
    );
  }, 120_000);

  afterAll(async () => {
    if (!prisma) return;
    await purgeBusinesses(prisma, businesses);
    await prisma.catalog.deleteMany({ where: { id: brandCatalog } });
    await prisma.franchise.deleteMany({ where: { id: brandF } });
    await prisma.user.deleteMany({ where: { id: ownerId } });
    await prisma.$disconnect();
  });

  it('1–2. each change kind: delta applied = full menu, carrying only what changed', async () => {
    const start = await wire(shop);
    let held = start;

    // An item edit: one item.
    await menu.updateItem(shop, tee, { price: 549 } as never, ownerId);
    let r = await expectParity(shop, held);
    expect(r.delta.items.map((i) => i.id)).toEqual([tee]);
    expect(r.delta.removedItemIds).toEqual([]);
    held = r.full;

    // A new item.
    const cap = (
      await menu.createItem(
        shop,
        { name: 'Cap', price: 299, categoryId: cat } as never,
        ownerId,
      )
    ).id;
    r = await expectParity(shop, held);
    expect(r.delta.items.map((i) => i.id)).toEqual([cap]);
    held = r.full;

    // A deleted (archived) item.
    await menu.deleteItem(shop, socks, ownerId);
    r = await expectParity(shop, held);
    expect(r.delta.items).toEqual([]);
    expect(r.delta.removedItemIds).toEqual([socks]);
    held = r.full;

    // Variants generated, then one edited.
    await gen.generate(
      shop,
      jeans,
      {
        axes: [
          { key: 'colour', label: 'Colour', values: ['Indigo', 'Black'] },
          { key: 'size', label: 'Size', values: ['30', '32', '34'] },
        ],
        styleCode: `J${run}`,
        barcode: 'internal',
      } as never,
      ownerId,
    );
    r = await expectParity(shop, held);
    expect(r.delta.items.map((i) => i.id)).toEqual([jeans]);
    held = r.full;
    const jv = held.items.find((i) => i.id === jeans)!.variants!;
    expect(jv).toHaveLength(6);
    await variants.updateVariant(
      shop,
      jeans,
      jv[2].id,
      { price: 2199 } as never,
      ownerId,
    );
    r = await expectParity(shop, held);
    expect(r.delta.items.map((i) => i.id)).toEqual([jeans]);
    held = r.full;

    // Outlet overrides (own catalog): an item price, a hidden variant, an
    // inline option price. Each names its item.
    const ownCatalog = (
      await prisma.catalog.findUniqueOrThrow({ where: { businessId: shop } })
    ).id;
    const override = (
      targetKind: 'item' | 'variant' | 'option',
      targetId: string,
      o: { price?: string; hidden?: boolean },
    ) =>
      prisma.$transaction((tx) =>
        repo.writeOverrideInTx(tx, shop, {
          catalogId: ownCatalog,
          targetKind,
          targetId,
          ...o,
        }),
      );
    await override('item', cap, { price: '279' });
    r = await expectParity(shop, held);
    expect(r.delta.items.map((i) => i.id)).toEqual([cap]);
    held = r.full;
    await override('variant', jv[0].id, { hidden: true });
    r = await expectParity(shop, held);
    expect(r.delta.items.map((i) => i.id)).toEqual([jeans]);
    held = r.full;
    const wrap = held.items.find((i) => i.id === tee)!.modifiers!.sizes![0];
    await override('option', wrap.id!, { price: '25' });
    r = await expectParity(shop, held);
    expect(r.delta.items.map((i) => i.id)).toEqual([tee]);
    held = r.full;

    // A category rename and a library group (sent whole; no item moves).
    await menu.updateCategory(
      shop,
      cat,
      { name: 'Clothing' } as never,
      ownerId,
    );
    r = await expectParity(shop, held);
    expect(r.delta.items).toEqual([]);
    expect(r.delta.categories.map((c) => c.name)).toContain('Clothing');
    held = r.full;
    const g = await menu.createModifierGroup(
      shop,
      {
        name: 'Alteration',
        options: [{ name: 'Hem', price: 50 }],
      } as never,
      ownerId,
    );
    await menu.attachItemModifierGroup(shop, jeans, g.id, undefined, ownerId);
    r = await expectParity(shop, held);
    held = r.full;

    // A publish moves the menu version, not the revision.
    await menu.publishMenu(shop, ownerId);
    r = await expectParity(shop, held);
    expect(r.delta.items).toEqual([]);
    expect(r.delta.since).toBe(r.delta.revision);

    // Across every revision at once.
    r = await expectParity(shop, start);
    expect(r.delta.items.map((i) => i.id).sort()).toEqual(
      [tee, jeans, cap].sort(),
    );
    expect(r.delta.removedItemIds).toEqual([socks]);

    // Order pricing from the applied menu = from the full one.
    const applied = applyCatalogDelta(
      start,
      (await changes(shop, start.revision)) as unknown as CatalogDeltaChanges,
    );
    const lines = [
      {
        menuItemId: jeans,
        variantId: jv[2].id,
        name: 'Jeans',
        quantity: 2,
        basePrice: 2199,
      },
      {
        menuItemId: tee,
        name: 'Tee',
        quantity: 1,
        basePrice: 549,
        modifiers: { size: { id: wrap.id, name: wrap.name, price: 25 } },
      },
    ] as never;
    expect(priceSubmittedLines(applied as never, lines)).toEqual(
      priceSubmittedLines((await wire(shop)) as never, lines),
    );
  }, 120_000);

  it('3. full when the range is not covered; one statement per read', async () => {
    const held = await wire(shop);
    const { count, result } = await countQueries(() =>
      menu.getCatalogChanges(shop, held.revision),
    );
    expect(count).toBe(1);
    expect(result.full).toBe(false);

    // Ahead of the server.
    expect(await changes(shop, held.revision + 5)).toEqual({
      full: true,
      since: held.revision + 5,
      revision: held.revision,
    });

    // A bump that doesn't record its items (franchise join/leave, brand).
    const bumped = await repo.bumpRevision(shop);
    expect((await changes(shop, held.revision)).full).toBe(true);
    // From that revision on, deltas work again.
    await menu.updateItem(shop, tee, { price: 559 } as never, ownerId);
    const after = await wire(shop);
    expect((await changes(shop, bumped)).full).toBe(false);

    // A pruned price book row in the range (retention).
    await menu.updateItem(shop, tee, { price: 569 } as never, ownerId);
    await prisma.menuRevision.delete({
      where: {
        businessId_revision: { businessId: shop, revision: after.revision },
      },
    });
    expect((await changes(shop, bumped)).full).toBe(true);
    expect((await changes(shop, after.revision)).full).toBe(false);
  }, 60_000);

  it('4. LOC-1 outlet: brand write = full; overrides and own items beside the brand = exact deltas', async () => {
    let held = await wire(outlet);
    expect(held.items.map((i) => i.id)).toEqual(
      expect.arrayContaining(['rx17-b-shirt', 'rx17-b-belt']),
    );

    await brandWrite(() =>
      prisma.catalogItem.update({
        where: { catalogId_id: { catalogId: brandCatalog, id: 'rx17-b-belt' } },
        data: { price: '650' },
      }),
    );
    expect((await changes(outlet, held.revision)).full).toBe(true);
    held = await wire(outlet);

    const override = (
      targetKind: 'item' | 'option',
      targetId: string,
      o: { price?: string; hidden?: boolean },
    ) =>
      prisma.$transaction((tx) =>
        repo.writeOverrideInTx(tx, outlet, {
          catalogId: brandCatalog,
          targetKind,
          targetId,
          ...o,
        }),
      );
    await override('item', 'rx17-b-shirt', { price: '1100' });
    let r = await expectParity(outlet, held);
    expect(r.delta.items.map((i) => i.id)).toEqual(['rx17-b-shirt']);
    held = r.full;

    await override('option', 'rx17-b-xl', { price: '80' });
    r = await expectParity(outlet, held);
    expect(r.delta.items.map((i) => i.id)).toEqual(['rx17-b-shirt']);
    held = r.full;

    await override('item', 'rx17-b-belt', { hidden: true });
    r = await expectParity(outlet, held);
    expect(r.delta.removedItemIds).toEqual(['rx17-b-belt']);
    held = r.full;

    const oCat = held.categories.find((c) => c.name === 'Local')!.id;
    await menu.createItem(
      outlet,
      { name: 'Local gloves', price: 450, categoryId: oCat } as never,
      ownerId,
    );
    r = await expectParity(outlet, held);
    expect(r.delta.items.map((i) => i.name)).toEqual(['Local gloves']);
    // The brand item with the override still prices from it.
    expect(r.full.items.find((i) => i.id === 'rx17-b-shirt')!.price).toBe(1100);
  }, 60_000);

  it('4b. LOC-1 collisions a writer would refuse but rows may hold: a brand combo with an own component id, a brand variant code an own item carries', async () => {
    // Brand rows: a combo over a component, an item with a coded variant.
    await brandWrite(async () => {
      for (const [id, name, isCombo] of [
        ['rx17-b-x', 'Brand part', false],
        ['rx17-b-combo', 'Brand combo', true],
        ['rx17-b-v', 'Brand coded', false],
      ] as const) {
        await prisma.catalogItem.create({
          data: {
            catalogId: brandCatalog,
            id,
            categoryId: 'rx17-bcat',
            name,
            price: '100',
            isCombo,
          },
        });
      }
      await prisma.catalogComboComponent.create({
        data: {
          catalogId: brandCatalog,
          comboItemId: 'rx17-b-combo',
          position: 0,
          componentItemId: 'rx17-b-x',
          quantity: '1',
          name: 'Brand part',
        },
      });
      await prisma.catalogVariant.create({
        data: {
          catalogId: brandCatalog,
          id: 'rx17-b-v-1',
          itemId: 'rx17-b-v',
          barcode: `RX17VB${run}`,
        },
      });
    });
    // Own rows written directly (the writers refuse both collisions), then
    // a revision without change records.
    const own = (
      await prisma.catalog.findUniqueOrThrow({ where: { businessId: outlet } })
    ).id;
    const ownCat = (await wire(outlet)).categories.find(
      (c) => c.name === 'Local',
    )!.id;
    await prisma.catalogItem.create({
      data: {
        catalogId: own,
        id: 'rx17-b-x',
        categoryId: ownCat,
        name: 'Own part',
        price: '10',
      },
    });
    await prisma.catalogItem.create({
      data: {
        catalogId: own,
        id: `rx17-own-coded-${run}`,
        categoryId: ownCat,
        name: 'Own coded',
        price: '20',
        barcode: `RX17VB${run}`,
      },
    });
    await repo.bumpRevision(outlet);
    let held = await wire(outlet);
    const ids = held.items.map((i) => i.id);
    // The full menu drops both brand items (local wins).
    expect(ids).not.toContain('rx17-b-combo');
    expect(ids).not.toContain('rx17-b-v');
    expect(held.items.find((i) => i.id === 'rx17-b-x')!.name).toBe('Own part');

    // Overrides naming the dropped brand items: the delta drops them too.
    for (const target of ['rx17-b-combo', 'rx17-b-v']) {
      await prisma.$transaction((tx) =>
        repo.writeOverrideInTx(tx, outlet, {
          catalogId: brandCatalog,
          targetKind: 'item',
          targetId: target,
          price: '250',
        }),
      );
      const r = await expectParity(outlet, held);
      expect(r.delta.items.map((i) => i.id)).not.toContain(target);
      expect(r.delta.removedItemIds).toEqual([target]);
      held = r.full;
    }
  }, 60_000);

  it('4c. brand variants (RX-39): a brand variant write is full; a per-variant outlet override is an exact delta', async () => {
    let held = await wire(outlet);
    await brandWrite(async () => {
      await prisma.catalogItem.create({
        data: {
          catalogId: brandCatalog,
          id: 'rx17-b-tee',
          categoryId: 'rx17-bcat',
          name: 'Brand tee',
          price: '500',
        },
      });
      await prisma.catalogItemAxis.create({
        data: {
          catalogId: brandCatalog,
          itemId: 'rx17-b-tee',
          key: 'size',
          label: 'Size',
        },
      });
      for (const [i, size] of ['S', 'M'].entries()) {
        await prisma.catalogVariant.create({
          data: {
            catalogId: brandCatalog,
            id: `rx17-b-tee-${size}`,
            itemId: 'rx17-b-tee',
            sortOrder: i,
            values: { create: [{ axisKey: 'size', value: size }] },
          },
        });
      }
    });
    expect((await changes(outlet, held.revision)).full).toBe(true);
    held = await wire(outlet);
    expect(
      held.items.find((i) => i.id === 'rx17-b-tee')!.variants,
    ).toHaveLength(2);
    await prisma.$transaction((tx) =>
      repo.writeOverrideInTx(tx, outlet, {
        catalogId: brandCatalog,
        targetKind: 'variant',
        targetId: 'rx17-b-tee-M',
        price: '450',
      }),
    );
    const r = await expectParity(outlet, held);
    expect(r.delta.items.map((i) => i.id)).toEqual(['rx17-b-tee']);
    expect(
      r.full.items
        .find((i) => i.id === 'rx17-b-tee')!
        .variants!.find((v) => v.id === 'rx17-b-tee-M')!.price,
    ).toBe(450);
  }, 60_000);

  it('5. tenant isolation: a delta names only its own business’s items', async () => {
    const shopIds = new Set((await wire(shop)).items.map((i) => i.id));
    const outletIds = new Set((await wire(outlet)).items.map((i) => i.id));
    // From any revision, a delta names only the business's own items.
    for (const [id, own] of [
      [shop, shopIds],
      [outlet, outletIds],
    ] as const) {
      const head = (await wire(id)).revision;
      for (let since = 0; since <= head; since++) {
        const dd = await changes(id, since);
        if (!('items' in dd)) continue;
        for (const i of dd.items) expect(own.has(i.id)).toBe(true);
      }
    }
    const o = await wire(outlet);
    await menu.updateItem(shop, tee, { price: 579 } as never, ownerId);
    const od = await changes(outlet, o.revision);
    expect(od).toMatchObject({ full: false, items: [], removedItemIds: [] });
    if ('categories' in od) {
      for (const c of od.categories) expect(c.name).not.toBe('Clothing');
    }
    for (const id of shopIds) expect(outletIds.has(id)).toBe(false);
    const rows = await prisma.menuRevision.findMany({
      where: { businessId: outlet },
      select: { changes: true },
    });
    for (const row of rows) {
      const items = (row.changes as { items?: string[] } | null)?.items ?? [];
      for (const id of items) expect(shopIds.has(id)).toBe(false);
    }
  });

  it('6. the controller projects like GET menu: old wire levels get variant items masked', async () => {
    const controller = new MenuController(menu, {} as never);
    const member = { role: 'staff' } as never;
    const old = { headers: {} } as never;
    const held = clone(await controller.getMenu(shop, member, old)) as Menu;
    expect(held.items.find((i) => i.id === jeans)).toMatchObject({
      isAvailable: false,
    });
    expect(held.items.find((i) => i.id === jeans)!.variants).toBeUndefined();
    await menu.updateItem(
      shop,
      jeans,
      { name: 'Slim jeans' } as never,
      ownerId,
    );
    const delta = clone(
      await controller.getMenuChanges(
        shop,
        { since: held.revision },
        member,
        old,
      ),
    );
    expect(delta.full).toBe(false);
    const masked = (
      delta as CatalogDeltaChanges<MenuResponse['items'][number]>
    ).items.find((i) => i.id === jeans)!;
    expect(masked.variants).toBeUndefined();
    expect(masked.isAvailable).toBe(false);
    const applied = applyCatalogDelta(held, delta as CatalogDeltaChanges);
    const full = clone(await controller.getMenu(shop, member, old)) as Menu;
    expect(canonical(applied)).toEqual(canonical(full));
    // A current client gets the variants.
    const now = { headers: { 'x-ocopus-app-version': '2' } } as never;
    const fresh = clone(
      await controller.getMenuChanges(
        shop,
        { since: held.revision },
        member,
        now,
      ),
    ) as CatalogDeltaChanges<MenuResponse['items'][number]>;
    // One of the six is hidden by the outlet override (test 1).
    expect(fresh.items.find((i) => i.id === jeans)!.variants).toHaveLength(5);
  });

  it('7. RX-18: both reads name their projection; a copy held under another one resyncs (Q10)', async () => {
    const controller = new MenuController(menu, {} as never);
    const staff = { role: 'staff' } as never;
    const manager = { role: 'manager' } as never;
    const old = { headers: {} } as never;
    const now = { headers: { 'x-ocopus-app-version': '2' } } as never;
    const heldOld = clone(await controller.getMenu(shop, staff, old)) as Menu;
    expect(heldOld.projection).toBe('w1.staff');
    const heldNow = clone(await controller.getMenu(shop, staff, now)) as Menu;
    expect(heldNow.projection).toBe('w2.staff');
    await menu.updateItem(
      shop,
      jeans,
      { name: 'Straight jeans' } as never,
      ownerId,
    );
    const deltaNow = clone(
      await controller.getMenuChanges(
        shop,
        { since: heldNow.revision },
        staff,
        now,
      ),
    );
    expect(deltaNow).toMatchObject({ full: false, projection: 'w2.staff' });
    // The same projection folds into a copy equal to a fresh GET menu.
    const fold = foldMenuDelta(heldNow, deltaNow);
    expect(fold.kind).toBe('applied');
    const freshNow = clone(await controller.getMenu(shop, staff, now)) as Menu;
    expect(canonical(fold.kind === 'applied' ? fold.menu : null)).toEqual(
      canonical(freshNow),
    );
    // A till updated across the wire level, or a role change: refetch whole
    // (the masked jeans would otherwise stay unsellable).
    expect(foldMenuDelta(heldOld, deltaNow)).toEqual({
      kind: 'resync',
      reason: 'projection',
    });
    const deltaManager = clone(
      await controller.getMenuChanges(
        shop,
        { since: heldNow.revision },
        manager,
        now,
      ),
    );
    expect(foldMenuDelta(heldNow, deltaManager)).toEqual({
      kind: 'resync',
      reason: 'projection',
    });
    // Nothing moved since the fresh copy: the same object back.
    const empty = clone(
      await controller.getMenuChanges(
        shop,
        { since: freshNow.revision },
        staff,
        now,
      ),
    );
    const again = foldMenuDelta(freshNow, empty);
    expect(again.kind).toBe('unchanged');
  });
});
