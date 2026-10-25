// LOC-1 acceptance (foundations plan §3.2–3.6, §3.8 "LOC-1"), against a
// REAL database (pos_test): branch = business, brand = franchise.
//
// - an outlet sees its own ∪ its franchise's brand items; a non-member and
//   an outlet of another franchise never see the brand catalog;
// - an overridden price is what API pricing, guest pricing, the reducer and
//   the hub (through the `GET …/menu` wire) and the price book charge; the
//   override write bumps the outlet's revision (the menu cache follows);
// - a hidden item is refused at order time (staff and guest);
// - brand writes bump every member outlet (revision, change feed, price
//   book); leaving the franchise drops the brand items and bumps the
//   revision; rejoining brings them back;
// - company vs franchisee outlets of one brand: an override or a local item
//   of one never reaches the other;
// - local-vs-brand id collisions: refused at write time both ways, and
//   resolved deterministically (local wins) when present;
// - a catalog with combos can be hard-deleted in one statement (the
//   component FK is DEFERRABLE INITIALLY DEFERRED);
// - statement counts: GET menu ≤ 2, pricing menu 1.
//
// Opt-in, and it refuses any database but pos_test:
//
//   DATABASE_URL=<pos_test url> pnpm --filter api exec jest \
//     --config ./test/jest-e2e.json test/catalog-effective.e2e-spec.ts --forceExit
import { ConflictException, Logger, NotFoundException } from '@nestjs/common';
import { randomUUID } from 'crypto';
import {
  hubMenuProjection,
  priceLocalLines,
  reducerContextFrom,
} from '@ocopus/domain';
import { PrismaService } from 'src/modules/prisma/prisma.service';
import { MenuService } from 'src/modules/menu/menu.service';
import type { MenuResponse } from 'src/modules/menu/interfaces';
import {
  CatalogReader,
  CatalogRepository,
  guestMenu,
  MenuCache,
  parityOne,
} from 'src/modules/catalog';
import { loadHeads } from 'src/modules/catalog/catalog-rows.store';
import { priceSubmittedLines } from 'src/modules/order/order-line-pricing';
import {
  loadCustomerMenu,
  resolveCartItems,
} from 'src/modules/customer-order/customer-cart-pricing';
import { FranchiseService } from 'src/modules/franchise/franchise.service';
import { BusinessService } from 'src/modules/business/business.service';
import { countQueries } from './helpers/query-count';
import { purgeBusinesses } from './helpers/golden-cleanup';
import { coverFranchises } from './helpers/franchise-coverage';

const url = process.env.DATABASE_URL ?? '';
const enabled = /\/pos_test(\?|$)/.test(url);
const d = enabled ? describe : describe.skip;

d('LOC-1 effective catalog (own ∪ brand, overrides) on pos_test', () => {
  let prisma: PrismaService;
  let menu: MenuService;
  let repo: CatalogRepository;
  let franchises: FranchiseService;
  const events: unknown[][] = [];
  const run = randomUUID().slice(0, 8);
  const ownerId = randomUUID();
  const brandF = randomUUID();
  const brandG = randomUUID();
  const company = randomUUID(); // company outlet of F
  const franchisee = randomUUID(); // franchisee outlet of F
  const loner = randomUUID(); // no franchise
  const otherBrandOutlet = randomUUID(); // outlet of G
  const comboBiz = randomUUID();
  const businesses = [company, franchisee, loner, otherBrandOutlet, comboBiz];
  const brandCatalog = randomUUID();
  const brandCatalogG = randomUUID();
  let localTea: string;
  let localCat: string;

  const business = (id: string, franchiseId?: string, relation?: string) =>
    prisma.business.create({
      data: {
        id,
        name: `Loc1 ${run}`,
        slug: `loc1-${id.slice(0, 8)}-${run}`,
        type: 'restaurant',
        ownerId,
        address: {},
        contact: {},
        businessInfo: {},
        settings: {},
        ...(franchiseId && {
          franchiseId,
          franchiseRelation: relation ?? 'company',
          hqAccess: relation === 'franchisee' ? 'console' : 'manager',
          franchiseJoinedAt: new Date(),
        }),
      },
    });

  /** The wire: `GET …/menu` as a device stores it. */
  const wire = async (businessId: string): Promise<MenuResponse> =>
    JSON.parse(JSON.stringify(await menu.getMenu(businessId))) as MenuResponse;
  const revisionOf = async (businessId: string) =>
    (await loadHeads(prisma, businessId))[0]?.revision ?? 0;
  const priceBook = async (businessId: string, revision: number) => {
    const [row] = await prisma.$queryRaw<
      {
        pricing: { items: Array<{ id: string; name: string; price: number }> };
      }[]
    >`SELECT pricing FROM menu_revisions
       WHERE business_id = ${businessId} AND revision = ${revision}`;
    return row?.pricing;
  };
  const brandWrite = async (franchiseId: string, sql: () => Promise<unknown>) =>
    prisma.$transaction(async (tx) => {
      await sql();
      return repo.bumpFranchiseMembersInTx(tx, franchiseId);
    });

  beforeAll(async () => {
    Logger.overrideLogger(['error']);
    prisma = new PrismaService();
    await prisma.$connect();
    repo = new CatalogRepository(prisma);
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
      repo,
      new CatalogReader(prisma),
    );
    franchises = new FranchiseService(
      prisma,
      {} as never,
      {
        // RX-36: a brand with no outlet yet follows the create rule.
        checkMultiLocationAccess: () => Promise.resolve({ allowed: true }),
      } as never,
      {} as never,
      undefined,
      { emit: (...a: unknown[]) => events.push(a) } as never,
      repo,
    );
    await prisma.user.create({
      data: { id: ownerId, email: `loc1-${run}@example.test`, name: 'HQ' },
    });
    for (const id of [brandF, brandG]) {
      await prisma.franchise.create({
        data: {
          id,
          name: `Brand ${run}`,
          slug: `loc1-${id.slice(0, 8)}-${run}`,
          ownerId,
        },
      });
      await prisma.franchiseUser.create({
        data: { franchiseId: id, userId: ownerId, role: 'franchise_owner' },
      });
    }
    await business(company, brandF, 'company');
    await business(franchisee, brandF, 'franchisee');
    await business(loner);
    await business(otherBrandOutlet, brandG, 'company');
    await business(comboBiz);
    // RX-36: HQ writes need an outlet on Enterprise.
    await coverFranchises(prisma, [brandF, brandG]);

    // Own catalogs (through the normal writer).
    localCat = (await menu.createCategory(company, { name: 'House' }, 'u-1'))
      .id;
    localTea = (
      await menu.createItem(
        company,
        { name: 'Masala tea', price: 30, categoryId: localCat },
        'u-1',
      )
    ).id;
    const fCat = (
      await menu.createCategory(franchisee, { name: 'Local' }, 'u-1')
    ).id;
    await menu.createItem(
      franchisee,
      { name: 'Franchisee special', price: 77, categoryId: fCat },
      'u-1',
    );
    const lCat = (await menu.createCategory(loner, { name: 'Solo' }, 'u-1')).id;
    await menu.createItem(
      loner,
      { name: 'Solo dish', price: 50, categoryId: lCat },
      'u-1',
    );
    const gCat = (
      await menu.createCategory(otherBrandOutlet, { name: 'G' }, 'u-1')
    ).id;
    await menu.createItem(
      otherBrandOutlet,
      { name: 'G dish', price: 40, categoryId: gCat },
      'u-1',
    );

    // Brand catalogs (HQ writes are CAT-8; rows inserted directly, then the
    // §3.5 member fan-out the brand writer must call).
    await prisma.catalog.create({
      data: { id: brandCatalog, franchiseId: brandF, currency: 'INR' },
    });
    await prisma.catalog.create({
      data: { id: brandCatalogG, franchiseId: brandG, currency: 'INR' },
    });
    await brandWrite(brandF, async () => {
      await prisma.catalogCategory.create({
        data: {
          catalogId: brandCatalog,
          id: 'brand-cat',
          name: 'Brand',
          sortOrder: 5,
        },
      });
      for (const [id, name, price] of [
        ['brand-burger', 'Brand burger', '200'],
        ['brand-secret', 'Brand secret', '90'],
        ['brand-cola', 'Brand cola', '60'],
      ] as const) {
        await prisma.catalogItem.create({
          data: {
            catalogId: brandCatalog,
            id,
            categoryId: 'brand-cat',
            name,
            price,
          },
        });
      }
      await prisma.catalogOptionGroup.create({
        data: {
          catalogId: brandCatalog,
          id: 'inl:brand-burger:sizes',
          ownerItemId: 'brand-burger',
          legacySlot: 'sizes',
          name: 'sizes',
        },
      });
      await prisma.catalogOption.create({
        data: {
          catalogId: brandCatalog,
          id: 'b-large',
          groupId: 'inl:brand-burger:sizes',
          name: 'Large',
          price: '50',
        },
      });
    });
    await brandWrite(brandG, async () => {
      await prisma.catalogCategory.create({
        data: { catalogId: brandCatalogG, id: 'g-cat', name: 'G brand' },
      });
      await prisma.catalogItem.create({
        data: {
          catalogId: brandCatalogG,
          id: 'g-brand-item',
          categoryId: 'g-cat',
          name: 'G brand item',
          price: '10',
        },
      });
    });
  });

  afterAll(async () => {
    if (!prisma) return;
    await purgeBusinesses(prisma, businesses);
    await prisma.catalog.deleteMany({
      where: { id: { in: [brandCatalog, brandCatalogG] } },
    });
    await prisma.franchise.deleteMany({
      where: { id: { in: [brandF, brandG] } },
    });
    await prisma.user.deleteMany({ where: { id: ownerId } });
    await prisma.$disconnect();
  });

  it('an outlet sees its own ∪ brand items; a non-member or another brand never sees them', async () => {
    const m = await wire(company);
    expect(m.items.map((i) => i.name).sort()).toEqual([
      'Brand burger',
      'Brand cola',
      'Brand secret',
      'Masala tea',
    ]);
    expect(m.categories.map((c) => c.id)).toEqual(
      expect.arrayContaining([localCat, 'brand-cat']),
    );
    const f = await wire(franchisee);
    expect(f.items.map((i) => i.name).sort()).toEqual([
      'Brand burger',
      'Brand cola',
      'Brand secret',
      'Franchisee special',
    ]);
    // The loner and the other brand's outlet: never the brand rows, on any read.
    for (const biz of [loner, otherBrandOutlet]) {
      const other = await wire(biz);
      expect(other.items.some((i) => i.id.startsWith('brand-'))).toBe(false);
      expect((await menu.getPricingMenu(biz, ['brand-burger'])).items).toEqual(
        [],
      );
      await expect(
        menu.getItemById(biz, 'brand-burger'),
      ).rejects.toBeInstanceOf(NotFoundException);
      expect(
        (await guestMenu(prisma, biz, new MenuCache())).items.some((i) =>
          i.id.startsWith('brand-'),
        ),
      ).toBe(false);
    }
    expect((await wire(otherBrandOutlet)).items.map((i) => i.id)).toContain(
      'g-brand-item',
    );
    expect((await wire(company)).items.map((i) => i.id)).not.toContain(
      'g-brand-item',
    );
    // The parity tool checks members against an independent load.
    for (const biz of [company, franchisee, loner]) {
      expect((await parityOne(prisma, biz)).ok).toBe(true);
    }
  });

  it('a brand write bumps every member outlet: revision, change feed and price book', async () => {
    const before = await revisionOf(company);
    const beforeF = await revisionOf(franchisee);
    const beforeLoner = await revisionOf(loner);
    const bumps = await brandWrite(brandF, () =>
      prisma.catalogItem.update({
        where: { catalogId_id: { catalogId: brandCatalog, id: 'brand-cola' } },
        data: { price: '65' },
      }),
    );
    expect(bumps.map((b) => b.businessId).sort()).toEqual(
      [company, franchisee].sort(),
    );
    expect(await revisionOf(company)).toBe(before + 1);
    expect(await revisionOf(franchisee)).toBe(beforeF + 1);
    expect(await revisionOf(loner)).toBe(beforeLoner);
    const book = await priceBook(company, before + 1);
    expect(book.items.find((i) => i.id === 'brand-cola')?.price).toBe(65);
    expect(book.items.find((i) => i.id === localTea)?.price).toBe(30);
    const [feed] = await prisma.$queryRaw<{ n: number }[]>`
      SELECT count(*)::int AS n FROM change_log
       WHERE business_id = ${company} AND entity = 'menu' AND version = ${before + 1}`;
    expect(feed.n).toBe(1);
    expect(
      (await wire(company)).items.find((i) => i.id === 'brand-cola')?.price,
    ).toBe(65);
  });

  it('an overridden price is used by API pricing, guest pricing, the reducer and hub (via the wire) and the price book', async () => {
    await wire(company); // warm the per-process menu cache
    const before = await revisionOf(company);
    const revision = await prisma.$transaction(async (tx) => {
      await repo.writeOverrideInTx(tx, company, {
        catalogId: brandCatalog,
        targetKind: 'item',
        targetId: 'brand-burger',
        price: '180',
      });
      return repo.writeOverrideInTx(tx, company, {
        catalogId: brandCatalog,
        targetKind: 'option',
        targetId: 'b-large',
        price: '60',
      });
    });
    expect(revision).toBe(before + 2);
    const line = {
      menuItemId: 'brand-burger',
      name: 'Brand burger',
      quantity: 2,
      modifiers: { size: { id: 'b-large', name: 'Large', price: 60 } },
    };

    // The wire (cache refetched without being cleared: the head moved).
    const m = await wire(company);
    expect(m.revision).toBe(revision);
    const burger = m.items.find((i) => i.id === 'brand-burger');
    expect(burger.price).toBe(180);
    expect(burger.modifiers?.sizes?.[0]).toMatchObject({
      id: 'b-large',
      price: 60,
    });

    // API pricing (POST orders / quote: priceLines over the pricing menu).
    const pricing = await menu.getPricingMenu(company, ['brand-burger']);
    const api = priceSubmittedLines(pricing, [line]);
    expect(api[0]).toMatchObject({ basePrice: 180, totalPrice: 480 });

    // Guest pricing (QR / online quote and checkout).
    const cartMenu = await loadCustomerMenu(prisma, company, ['brand-burger']);
    const guest = resolveCartItems(cartMenu, [{ ...line, basePrice: 180 }]);
    expect(guest.orderItems[0]).toMatchObject({ basePrice: 180 });
    // The brand price is now a changed price for this outlet's guests.
    expect(() =>
      resolveCartItems(cartMenu, [{ ...line, basePrice: 200 }]),
    ).toThrow();
    const publicMenu = await guestMenu(prisma, company, new MenuCache());
    expect(publicMenu.items.find((i) => i.id === 'brand-burger')?.price).toBe(
      180,
    );

    // Reducer and hub, from the wire a device cached.
    const ctx = reducerContextFrom(m, null);
    expect(priceLocalLines([line as never], ['l-1'], ctx)[0]).toMatchObject({
      basePrice: 180,
      totalPrice: 480,
    });
    const hubCtx = reducerContextFrom(hubMenuProjection(m), null);
    expect(priceLocalLines([line as never], ['l-1'], hubCtx)[0]).toMatchObject({
      basePrice: 180,
      totalPrice: 480,
    });

    // The price book an offline command citing this revision re-prices from.
    const book = await priceBook(company, revision);
    const bookBurger = book.items.find(
      (i) => i.id === 'brand-burger',
    ) as unknown as {
      price: number;
      modifiers: { sizes: Array<{ id: string; price: number }> };
    };
    expect(bookBurger.price).toBe(180);
    expect(bookBurger.modifiers.sizes[0]).toMatchObject({
      id: 'b-large',
      price: 60,
    });

    // The franchisee outlet of the same brand keeps the brand price.
    expect(
      (await wire(franchisee)).items.find((i) => i.id === 'brand-burger')
        ?.price,
    ).toBe(200);
    const fPriced = await menu.getPricingMenu(franchisee, ['brand-burger']);
    expect(fPriced.items[0].price).toBe(200);
  });

  it('a hidden item is refused at order time (staff and guest); other outlets still sell it', async () => {
    await prisma.$transaction((tx) =>
      repo.writeOverrideInTx(tx, company, {
        catalogId: brandCatalog,
        targetKind: 'item',
        targetId: 'brand-secret',
        hidden: true,
      }),
    );
    const line = {
      menuItemId: 'brand-secret',
      name: 'Brand secret',
      quantity: 1,
    };
    expect(
      (await wire(company)).items.some((i) => i.id === 'brand-secret'),
    ).toBe(false);
    const pricing = await menu.getPricingMenu(company, ['brand-secret']);
    expect(pricing.items).toEqual([]);
    expect(() =>
      priceSubmittedLines(pricing as never, [line as never]),
    ).toThrow();
    expect(() =>
      resolveCartItems(pricing as never, [{ ...line, basePrice: 90 }]),
    ).toThrow(/no longer available/);
    await expect(
      menu.getItemById(company, 'brand-secret'),
    ).rejects.toBeInstanceOf(NotFoundException);
    const page = await menu.getItems(company, undefined, { q: 'secret' });
    expect(page.items).toEqual([]);
    const book = await priceBook(company, await revisionOf(company));
    expect(book.items.some((i) => i.id === 'brand-secret')).toBe(false);
    // The franchisee outlet still sells it.
    expect(
      (await menu.getPricingMenu(franchisee, ['brand-secret'])).items,
    ).toHaveLength(1);
  });

  it('isolation: an outlet can override only what its read scope holds; local items never cross outlets', async () => {
    const [{ id: companyCatalog }] = await prisma.$queryRaw<{ id: string }[]>`
      SELECT id FROM catalogs WHERE business_id = ${company}`;
    // The franchisee can't override the company outlet's local item…
    await expect(
      prisma.$transaction((tx) =>
        repo.writeOverrideInTx(tx, franchisee, {
          catalogId: companyCatalog,
          targetKind: 'item',
          targetId: localTea,
          price: '1',
        }),
      ),
    ).rejects.toBeInstanceOf(NotFoundException);
    // … nor can a non-member override a brand item.
    await expect(
      prisma.$transaction((tx) =>
        repo.writeOverrideInTx(tx, loner, {
          catalogId: brandCatalog,
          targetKind: 'item',
          targetId: 'brand-burger',
          price: '1',
        }),
      ),
    ).rejects.toBeInstanceOf(NotFoundException);
    const [{ n }] = await prisma.$queryRaw<{ n: number }[]>`
      SELECT count(*)::int AS n FROM catalog_outlet_overrides
       WHERE business_id IN (${franchisee}, ${loner})`;
    expect(n).toBe(0);
    expect((await wire(franchisee)).items.some((i) => i.id === localTea)).toBe(
      false,
    );
    expect((await menu.getPricingMenu(franchisee, [localTea])).items).toEqual(
      [],
    );
    expect(
      (await wire(company)).items.some((i) => i.name === 'Franchisee special'),
    ).toBe(false);
    // Outlet writes still never reach the brand catalog.
    await expect(
      menu.updateItem(franchisee, 'brand-burger', { price: 1 }, 'u-1'),
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it('id collisions: refused at write time both ways; resolved deterministically (local wins) when present', async () => {
    // Outlet write taking a brand id.
    await expect(
      repo.write(company, (draft) => {
        draft.items.push({
          ...draft.items.find((i) => i.id === localTea),
          id: 'brand-cola',
          name: 'Clash',
        });
      }),
    ).rejects.toMatchObject({
      constructor: ConflictException,
      response: expect.objectContaining({
        code: 'CATALOG_ID_COLLISION',
      }) as unknown,
    });
    // Brand write taking a member's local id (CAT-8's guard).
    const hit = await prisma.$transaction((tx) =>
      repo.brandIdCollisionsInTx(tx, brandF, {
        items: [localTea, 'brand-new'],
        categories: [localCat],
      }),
    );
    expect(hit).toEqual({
      items: [localTea],
      categories: [localCat],
      modifierGroups: [],
      groups: [],
    });
    // A collision that exists anyway (pre-guard data): local wins at the
    // company outlet, the brand row serves the franchisee, in every read.
    await brandWrite(brandF, () =>
      prisma.catalogItem.create({
        data: {
          catalogId: brandCatalog,
          id: localTea,
          categoryId: 'brand-cat',
          name: 'Brand tea',
          price: '99',
        },
      }),
    );
    try {
      const m = await wire(company);
      expect(m.items.filter((i) => i.id === localTea)).toEqual([
        expect.objectContaining({ name: 'Masala tea', price: 30 }),
      ]);
      expect(
        (await menu.getPricingMenu(company, [localTea])).items.map(
          (i) => i.price,
        ),
      ).toEqual([30]);
      expect((await menu.getItemById(company, localTea)).price).toBe(30);
      const book = await priceBook(company, await revisionOf(company));
      expect(
        book.items.filter((i) => i.id === localTea).map((i) => i.price),
      ).toEqual([30]);
      expect(
        (await menu.getPricingMenu(franchisee, [localTea])).items.map(
          (i) => i.price,
        ),
      ).toEqual([99]);
    } finally {
      await brandWrite(brandF, () =>
        prisma.catalogItem.delete({
          where: { catalogId_id: { catalogId: brandCatalog, id: localTea } },
        }),
      );
    }
  });

  it('narrowed reads resolve every collision kind like the full menu, whatever the basket', async () => {
    // Own twins the brand rows will collide with.
    const localGroup = await menu.createModifierGroup(
      company,
      {
        name: 'Local extras',
        required: false,
        multiSelect: true,
        options: [{ name: 'Honey', price: 5 }],
      },
      'u-1',
    );
    await menu.createItem(
      company,
      {
        name: 'Scanned tea',
        price: 35,
        categoryId: localCat,
        barcode: '890100000001',
      },
      'u-1',
    );
    const kinds = ['brand-catdup', 'brand-gdup', 'brand-combo', 'brand-scan'];
    await brandWrite(brandF, async () => {
      // A brand category sharing the company outlet's category id.
      await prisma.catalogCategory.create({
        data: { catalogId: brandCatalog, id: localCat, name: 'Brand twin cat' },
      });
      await prisma.catalogItem.create({
        data: {
          catalogId: brandCatalog,
          id: 'brand-catdup',
          categoryId: localCat,
          name: 'In twin cat',
          price: '11',
        },
      });
      // A brand library group sharing the outlet's group id.
      await prisma.catalogOptionGroup.create({
        data: {
          catalogId: brandCatalog,
          id: localGroup.id,
          name: 'Brand extras',
        },
      });
      await prisma.catalogOption.create({
        data: {
          catalogId: brandCatalog,
          id: 'gold',
          groupId: localGroup.id,
          name: 'Gold',
          price: '500',
        },
      });
      await prisma.catalogItem.create({
        data: {
          catalogId: brandCatalog,
          id: 'brand-gdup',
          categoryId: 'brand-cat',
          name: 'Uses twin group',
          price: '12',
        },
      });
      await prisma.catalogItemOptionGroup.create({
        data: {
          catalogId: brandCatalog,
          itemId: 'brand-gdup',
          groupId: localGroup.id,
          position: 0,
        },
      });
      // A brand combo whose component id is a local item's id.
      await prisma.catalogItem.create({
        data: {
          catalogId: brandCatalog,
          id: localTea,
          categoryId: 'brand-cat',
          name: 'Brand tea',
          price: '99',
        },
      });
      await prisma.catalogItem.create({
        data: {
          catalogId: brandCatalog,
          id: 'brand-combo',
          categoryId: 'brand-cat',
          name: 'Combo',
          price: '150',
          isCombo: true,
        },
      });
      await prisma.catalogComboComponent.create({
        data: {
          catalogId: brandCatalog,
          comboItemId: 'brand-combo',
          position: 0,
          componentItemId: localTea,
          quantity: '1',
          name: 'Tea',
        },
      });
      // A brand item carrying a local item's barcode.
      await prisma.catalogItem.create({
        data: {
          catalogId: brandCatalog,
          id: 'brand-scan',
          categoryId: 'brand-cat',
          name: 'Brand scan',
          price: '13',
          barcode: '890100000001',
        },
      });
    });
    try {
      const full = await wire(company);
      for (const id of kinds) {
        expect(full.items.some((i) => i.id === id)).toBe(false);
        // Alone in the basket (no local twin named): still refused.
        const pricing = await menu.getPricingMenu(company, [id]);
        expect(pricing.items.some((i) => i.id === id)).toBe(false);
        expect(() =>
          priceSubmittedLines(pricing as never, [
            { menuItemId: id, name: id, quantity: 1 },
          ]),
        ).toThrow();
        const cart = await loadCustomerMenu(prisma, company, [id]);
        expect((cart.items ?? []).some((i) => i.id === id)).toBe(false);
        // Mixed with a plain brand item: same answer.
        const mixed = await menu.getPricingMenu(company, [id, 'brand-cola']);
        expect(mixed.items.some((i) => i.id === id)).toBe(false);
        expect(mixed.items.map((i) => i.id)).toContain('brand-cola');
      }
      // The scan finds the own item, and the price book agrees.
      expect((await menu.getItemByBarcode(company, '890100000001')).name).toBe(
        'Scanned tea',
      );
      const book = await priceBook(company, await revisionOf(company));
      for (const id of kinds)
        expect(book.items.some((i) => i.id === id)).toBe(false);
      // The franchisee outlet (no twins) sells all four.
      const f = await menu.getPricingMenu(franchisee, kinds);
      // (plus the combo's component, which pricing reads too).
      expect(f.items.map((i) => i.id)).toEqual(expect.arrayContaining(kinds));
    } finally {
      await brandWrite(brandF, async () => {
        await prisma.catalogItem.deleteMany({
          where: { catalogId: brandCatalog, id: { in: [...kinds, localTea] } },
        });
        await prisma.catalogOptionGroup.deleteMany({
          where: { catalogId: brandCatalog, id: localGroup.id },
        });
        await prisma.catalogCategory.deleteMany({
          where: { catalogId: brandCatalog, id: localCat },
        });
      });
    }
  });

  it('a brand barcode is refused on an own item at write time', async () => {
    await brandWrite(brandF, () =>
      prisma.catalogItem.update({
        where: { catalogId_id: { catalogId: brandCatalog, id: 'brand-cola' } },
        data: { barcode: 'BRAND-ONLY-7' },
      }),
    );
    await expect(
      menu.updateItem(company, localTea, { barcode: 'BRAND-ONLY-7' }, 'u-1'),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it('a partial override keeps what it does not name (a price-only write never un-hides)', async () => {
    const write = (o: Record<string, unknown>) =>
      prisma.$transaction((tx) =>
        repo.writeOverrideInTx(tx, franchisee, {
          catalogId: brandCatalog,
          targetKind: 'item',
          targetId: 'brand-cola',
          ...o,
        } as never),
      );
    await write({ price: '55' });
    await write({ isAvailable: false });
    let cola = (await wire(franchisee)).items.find(
      (i) => i.id === 'brand-cola',
    );
    expect(cola).toMatchObject({ price: 55, isAvailable: false });
    await write({ hidden: true });
    await write({ price: '54' });
    expect(
      (await wire(franchisee)).items.some((i) => i.id === 'brand-cola'),
    ).toBe(false);
    await write({ hidden: false, isAvailable: null, price: null });
    cola = (await wire(franchisee)).items.find((i) => i.id === 'brand-cola');
    expect(cola.price).toBe(65);
    expect(cola.isAvailable).not.toBe(false);
  });

  it('a brand catalog applies only to outlets in its currency; a currency change bumps the revision', async () => {
    const usd = randomUUID();
    businesses.push(usd);
    await business(usd, brandF, 'company');
    await prisma.business.update({
      where: { id: usd },
      data: { currency: 'USD' },
    });
    await prisma.$transaction((tx) => repo.bumpRevisionInTx(tx, usd));
    expect((await wire(usd)).items.some((i) => i.id.startsWith('brand-'))).toBe(
      false,
    );
    expect((await menu.getPricingMenu(usd, ['brand-burger'])).items).toEqual(
      [],
    );
    const cache = new Map<string, unknown>();
    const businessService = new BusinessService(
      prisma,
      {} as never,
      {} as never,
      { create: () => Promise.resolve(undefined) } as never,
      {
        get: (k: string) => Promise.resolve(cache.get(k)),
        set: (k: string, v: unknown) => Promise.resolve(void cache.set(k, v)),
        del: (k: string) => Promise.resolve(void cache.delete(k)),
      } as never,
      { emit: (...a: unknown[]) => events.push(a) } as never,
      repo,
    );
    const before = await revisionOf(usd);
    await businessService.updateSettings(usd, { currency: 'INR' }, ownerId);
    expect(await revisionOf(usd)).toBe(before + 1);
    const m = await wire(usd);
    expect(m.items.map((i) => i.id)).toContain('brand-burger');
    const book = await priceBook(usd, before + 1);
    expect(book.items.some((i) => i.id === 'brand-burger')).toBe(true);
  });

  it('statement counts: GET menu ≤ 2 (1 on a hit), pricing menu 1, for a member', async () => {
    await prisma.$transaction((tx) => repo.bumpRevisionInTx(tx, company));
    const miss = await countQueries(() => menu.getMenu(company));
    const hit = await countQueries(() => menu.getMenu(company));
    const priced = await countQueries(() =>
      menu.getPricingMenu(company, ['brand-burger', localTea]),
    );
    expect(miss.count).toBeLessThanOrEqual(2);
    expect(hit.count).toBe(1);
    expect(priced.count).toBe(1);
  });

  it('leaving the franchise drops the brand items and bumps the revision; rejoining brings them back', async () => {
    await wire(company); // cached
    const before = await revisionOf(company);
    events.length = 0;
    await franchises.removeBusiness(brandF, company, ownerId);
    const after = await revisionOf(company);
    expect(after).toBe(before + 1);
    const m = await wire(company);
    expect(m.revision).toBe(after);
    expect(m.items.map((i) => i.name).sort()).toEqual([
      'Masala tea',
      'Scanned tea',
    ]);
    expect(
      (await menu.getPricingMenu(company, ['brand-burger'])).items,
    ).toEqual([]);
    const book = await priceBook(company, after);
    expect(book.items.some((i) => i.id.startsWith('brand-'))).toBe(false);
    expect(book.items.map((i) => i.id)).toContain(localTea);
    expect(
      events.some(
        ([name, e]) =>
          name === 'catalog.changed' &&
          (e as { businessId: string }).businessId === company,
      ),
    ).toBe(true);
    const left = await prisma.business.findUnique({
      where: { id: company },
      select: {
        franchiseId: true,
        franchiseRelation: true,
        hqAccess: true,
        franchiseJoinedAt: true,
      },
    });
    expect(left).toEqual({
      franchiseId: null,
      franchiseRelation: null,
      hqAccess: null,
      franchiseJoinedAt: null,
    });
    expect((await parityOne(prisma, company)).ok).toBe(true);

    await franchises.addBusiness(brandF, { businessId: company }, ownerId);
    expect(await revisionOf(company)).toBe(after + 1);
    const back = await wire(company);
    // Its old overrides went with the leave: the brand price again.
    expect(back.items.find((i) => i.id === 'brand-burger')?.price).toBe(200);
    const [{ n: left0 }] = await prisma.$queryRaw<{ n: number }[]>`
      SELECT count(*)::int AS n FROM catalog_outlet_overrides
       WHERE business_id = ${company}`;
    expect(left0).toBe(0);
    expect(
      (await priceBook(company, after + 1)).items.some(
        (i) => i.id === 'brand-cola',
      ),
    ).toBe(true);
    const joined = await prisma.business.findUnique({
      where: { id: company },
      select: {
        franchiseRelation: true,
        hqAccess: true,
        franchiseJoinedAt: true,
      },
    });
    expect(joined).toMatchObject({
      franchiseRelation: 'company',
      hqAccess: 'manager',
    });
    expect(joined.franchiseJoinedAt).toBeInstanceOf(Date);
  });

  it('a new outlet without a head sees the brand at once when it joins', async () => {
    const fresh = randomUUID();
    businesses.push(fresh);
    await business(fresh);
    await franchises.addBusiness(brandF, { businessId: fresh }, ownerId);
    const m = await wire(fresh);
    expect(m.items.map((i) => i.id).sort()).toEqual([
      'brand-burger',
      'brand-cola',
      'brand-secret',
    ]);
    const book = await priceBook(fresh, m.revision);
    expect(book.items.map((i) => i.id).sort()).toEqual([
      'brand-burger',
      'brand-cola',
      'brand-secret',
    ]);
    // Its first own write keeps the brand items in the price book.
    const cat = await menu.createCategory(fresh, { name: 'Own' }, 'u-1');
    await menu.createItem(
      fresh,
      { name: 'Own dish', price: 12, categoryId: cat.id },
      'u-1',
    );
    const book2 = await priceBook(fresh, await revisionOf(fresh));
    expect(book2.items.map((i) => i.name).sort()).toEqual([
      'Brand burger',
      'Brand cola',
      'Brand secret',
      'Own dish',
    ]);
  });

  it('a catalog with combos is hard-deleted in one statement (deferred component FK)', async () => {
    const catalogId = randomUUID();
    await prisma.catalog.create({
      data: { id: catalogId, businessId: comboBiz },
    });
    await prisma.catalogCategory.create({
      data: { catalogId, id: 'c', name: 'C' },
    });
    for (const id of ['part', 'combo']) {
      await prisma.catalogItem.create({
        data: {
          catalogId,
          id,
          categoryId: 'c',
          name: id,
          price: '1',
          isCombo: id === 'combo',
        },
      });
    }
    await prisma.catalogComboComponent.create({
      data: {
        catalogId,
        comboItemId: 'combo',
        position: 0,
        componentItemId: 'part',
        quantity: '1',
        name: 'part',
      },
    });
    await prisma.$executeRaw`DELETE FROM catalogs WHERE id = ${catalogId}`;
    const [{ n }] = await prisma.$queryRaw<{ n: number }[]>`
      SELECT count(*)::int AS n FROM catalog_items WHERE catalog_id = ${catalogId}`;
    expect(n).toBe(0);
    // The FK still holds at commit: a dangling component is refused.
    await expect(
      prisma.$transaction(async (tx) => {
        await tx.catalog.create({
          data: { id: catalogId, businessId: comboBiz },
        });
        await tx.catalogCategory.create({
          data: { catalogId, id: 'c', name: 'C' },
        });
        await tx.catalogItem.create({
          data: {
            catalogId,
            id: 'combo',
            categoryId: 'c',
            name: 'combo',
            price: '1',
          },
        });
        await tx.catalogComboComponent.create({
          data: {
            catalogId,
            comboItemId: 'combo',
            position: 0,
            componentItemId: 'missing',
            quantity: '1',
            name: 'x',
          },
        });
      }),
    ).rejects.toThrow();
  });
});
