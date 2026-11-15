// CAT-8a acceptance (foundations plan §3.2–3.5, §3.8 "CAT-8"), against a
// REAL database (pos_test): the brand catalog API (HQ CRUD + publish
// fan-out) and outlet overrides with the brand policy.
//
// - HQ creates the brand catalog, edits it through the CAT-3 mutations; ids
//   are preserved; every write bumps every member outlet (revision, change
//   feed, price book) and is visible at its next GET menu;
// - policy: free / band ±N% (edges) / locked, locked fields, availability
//   always the outlet's; a tightened policy or a brand price change clears
//   overrides it no longer allows;
// - in-flight offline orders citing an old revision re-price from its book;
// - a removed brand item is archived (hidden), never deleted;
// - isolation: non-HQ and non-members refused (403), outlet A can't override
//   B's rows, franchisee vs company outlets, hq_access console refused,
//   another currency never gets the brand;
// - brand items and their price book read from the rows (CAT-7a/7b);
// - fan-out timing at 50 outlets × a restaurant-size brand catalog.
//
// Opt-in, and it refuses any database but pos_test:
//
//   DATABASE_URL=<pos_test url> pnpm --filter api exec jest \
//     --config ./test/jest-e2e.json test/catalog-brand.e2e-spec.ts --forceExit
import { HttpException, Logger, NotFoundException } from '@nestjs/common';
import { randomUUID } from 'crypto';
import { PrismaService } from 'src/modules/prisma/prisma.service';
import { MenuService } from 'src/modules/menu/menu.service';
import type { MenuResponse } from 'src/modules/menu/interfaces';
import {
  BrandCatalogRepository,
  CatalogReader,
  CatalogRepository,
  parityOne,
} from 'src/modules/catalog';
import { CatalogOverrideService } from 'src/modules/catalog/catalog-override.service';
import { loadHeads } from 'src/modules/catalog/catalog-rows.store';
import { priceSubmittedLines } from 'src/modules/order/order-line-pricing';
import { priceLinesForSync } from 'src/modules/order/order-sync-pricing';
import { FranchiseService } from 'src/modules/franchise/franchise.service';
import { BrandCatalogService } from 'src/modules/franchise/brand-catalog.service';
import type { PriceBook } from 'src/lib/sync/price-book';
import { readPriceBook } from 'src/lib/sync/price-book';
import { countQueries } from './helpers/query-count';
import { purgeBusinesses } from './helpers/golden-cleanup';
import { coverFranchises } from './helpers/franchise-coverage';

const url = process.env.DATABASE_URL ?? '';
const enabled = /\/pos_test(\?|$)/.test(url);
const d = enabled ? describe : describe.skip;

/** The coded body of an HttpException (`code`, `details`). */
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

d('CAT-8a brand catalog API on pos_test', () => {
  jest.setTimeout(300_000);
  let prisma: PrismaService;
  let menu: MenuService;
  let repo: CatalogRepository;
  let brandRepo: BrandCatalogRepository;
  let brand: BrandCatalogService;
  let overrides: CatalogOverrideService;
  const events: Array<[string, { businessId: string; revision: number }]> = [];
  const run = randomUUID().slice(0, 8);
  const hq = randomUUID(); // founding franchise owner
  const viewer = randomUUID(); // franchise viewer (read-only HQ)
  const stranger = randomUUID(); // an outlet manager, no franchise membership
  const brandF = randomUUID();
  const brandG = randomUUID();
  const company = randomUUID();
  const franchisee = randomUUID(); // hq_access console
  const franchiseeMgr = randomUUID(); // hq_access manager
  const aedOutlet = randomUUID(); // member of F in another currency
  const loner = randomUUID();
  const gOutlet = randomUUID();
  const fleet: string[] = []; // the 50-outlet timing franchise's outlets
  const brandFleet = randomUUID();
  const businesses = [
    company,
    franchisee,
    franchiseeMgr,
    aedOutlet,
    loner,
    gOutlet,
  ];
  let brandCat: string;
  let burger: string;
  let cola: string;
  let toppings: string;
  let cheeseOpt: string;
  let largeOpt: string;
  let franchiseeLocal: string;

  const business = (
    id: string,
    opts: {
      franchiseId?: string;
      relation?: 'company' | 'franchisee';
      hqAccess?: 'console' | 'manager';
      currency?: string;
    } = {},
  ) =>
    prisma.business.create({
      data: {
        id,
        name: `Cat8 ${run}`,
        slug: `cat8-${id.slice(0, 8)}-${run}`,
        type: 'restaurant',
        ownerId: hq,
        address: {},
        contact: {},
        businessInfo: {},
        settings: {},
        ...(opts.currency && { currency: opts.currency }),
        ...(opts.franchiseId && {
          franchiseId: opts.franchiseId,
          franchiseRelation: opts.relation ?? 'company',
          hqAccess:
            opts.hqAccess ??
            (opts.relation === 'franchisee' ? 'console' : 'manager'),
          franchiseJoinedAt: new Date(),
        }),
      },
    });

  const wire = async (businessId: string): Promise<MenuResponse> =>
    JSON.parse(JSON.stringify(await menu.getMenu(businessId))) as MenuResponse;
  const revisionOf = async (businessId: string) =>
    (await loadHeads(prisma, businessId))[0]?.revision ?? 0;
  const priceBook = async (businessId: string, revision: number) => {
    // RX-17b: materialised (a v3 row is a delta).
    return (await readPriceBook(prisma, businessId, revision)) as PriceBook;
  };
  const priceAt = async (businessId: string, itemId: string) =>
    (await wire(businessId)).items.find((i) => i.id === itemId)?.price;
  const asHq = {
    role: 'franchise_owner',
    permissions: [],
    franchiseAccess: true,
  };
  const asManager = { id: 'bu-1', role: 'manager', permissions: [] };

  beforeAll(async () => {
    Logger.overrideLogger(['error']);
    prisma = new PrismaService();
    await prisma.$connect();
    const emitter = {
      emit: (name: string, e: { businessId: string; revision: number }) =>
        events.push([name, e]),
    };
    repo = new CatalogRepository(prisma);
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
      emitter as never,
      repo,
      new CatalogReader(prisma),
      brandRepo,
    );
    const franchises = new FranchiseService(
      prisma,
      {} as never,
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
    );
    overrides = new CatalogOverrideService(
      prisma,
      brandRepo,
      emitter as never,
      { create: () => Promise.resolve(undefined) } as never,
    );
    for (const [id, name] of [
      [hq, 'HQ'],
      [viewer, 'Viewer'],
      [stranger, 'Stranger'],
    ]) {
      await prisma.user.create({
        data: { id, email: `cat8-${id.slice(0, 8)}-${run}@example.test`, name },
      });
    }
    for (const id of [brandF, brandG, brandFleet]) {
      await prisma.franchise.create({
        data: {
          id,
          name: `Brand ${run}`,
          slug: `cat8-${id.slice(0, 8)}-${run}`,
          ownerId: hq,
        },
      });
      await prisma.franchiseUser.create({
        data: { franchiseId: id, userId: hq, role: 'franchise_owner' },
      });
    }
    await prisma.franchiseUser.create({
      data: { franchiseId: brandF, userId: viewer, role: 'viewer' },
    });
    await business(company, { franchiseId: brandF, relation: 'company' });
    await business(franchisee, { franchiseId: brandF, relation: 'franchisee' });
    await business(franchiseeMgr, {
      franchiseId: brandF,
      relation: 'franchisee',
      hqAccess: 'manager',
    });
    await business(aedOutlet, {
      franchiseId: brandF,
      relation: 'company',
      currency: 'AED',
    });
    await business(loner);
    await business(gOutlet, { franchiseId: brandG, relation: 'company' });
    // RX-36: HQ writes need an outlet on Enterprise.
    await coverFranchises(prisma, [brandF, brandG]);

    // Own catalogs through the outlet writer.
    const fCat = (await menu.createCategory(franchisee, { name: 'Local' }, hq))
      .id;
    franchiseeLocal = (
      await menu.createItem(
        franchisee,
        { name: 'Franchisee special', price: 77, categoryId: fCat },
        hq,
      )
    ).id;
    const cCat = (await menu.createCategory(company, { name: 'House' }, hq)).id;
    await menu.createItem(
      company,
      {
        name: 'Masala tea',
        price: 30,
        categoryId: cCat,
        barcode: '8901000000017',
      },
      hq,
    );
  });

  afterAll(async () => {
    if (!prisma) return;
    await purgeBusinesses(prisma, [...businesses, ...fleet]);
    await prisma.catalog.deleteMany({
      where: { franchiseId: { in: [brandF, brandG, brandFleet] } },
    });
    await prisma.franchise.deleteMany({
      where: { id: { in: [brandF, brandG, brandFleet] } },
    });
    await prisma.user.deleteMany({
      where: { id: { in: [hq, viewer, stranger] } },
    });
    await prisma.$disconnect();
  });

  it('only HQ owners create the brand catalog; members read it; others get 403', async () => {
    expect(await codeOf(brand.create(brandF, 'INR', stranger))).toMatchObject({
      status: 403,
      code: 'FRANCHISE_ACCESS_DENIED',
    });
    expect(await codeOf(brand.create(brandF, 'INR', viewer))).toMatchObject({
      status: 403,
      code: 'ROLE_REQUIRED',
    });
    // An HQ owner of another franchise can't create F's.
    await prisma.franchiseUser.create({
      data: { franchiseId: brandG, userId: stranger, role: 'franchise_owner' },
    });
    expect(await codeOf(brand.create(brandF, 'INR', stranger))).toMatchObject({
      status: 403,
      code: 'FRANCHISE_ACCESS_DENIED',
    });

    const created = await brand.create(brandF, 'inr', hq);
    expect(created).toMatchObject({
      franchiseId: brandF,
      currency: 'INR',
      pricePolicy: 'free',
      priceBandPct: null,
    });
    expect(created.lockedFields).toEqual(
      expect.arrayContaining(['name', 'taxCategory', 'modifiers']),
    );
    expect(await codeOf(brand.create(brandF, 'INR', hq))).toMatchObject({
      status: 409,
    });
    await brand.create(brandG, 'INR', hq);
    // A viewer reads it; an outlet manager without membership can't.
    expect((await brand.get(brandF, viewer)).catalog?.id).toBe(created.id);
    expect(await codeOf(brand.get(brandF, stranger))).toMatchObject({
      status: 403,
    });
  });

  it('HQ CRUD writes shared rows: visible at every same-currency member, ids preserved, every member bumped', async () => {
    const before = {
      company: await revisionOf(company),
      franchisee: await revisionOf(franchisee),
      loner: await revisionOf(loner),
      g: await revisionOf(gOutlet),
    };
    events.length = 0;
    brandCat = (await brand.createCategory(brandF, { name: 'Burgers' }, hq)).id;
    const item = await brand.createItem(
      brandF,
      {
        name: 'Brand burger',
        price: 200,
        categoryId: brandCat,
        modifiers: {
          // CQ-1: one size is the base (extra 0).
          sizes: [
            { name: 'Regular', price: 0, sortOrder: 0 },
            { name: 'Large', price: 50, sortOrder: 1 },
          ],
        },
      },
      hq,
    );
    burger = item.id;
    largeOpt = item.modifiers.sizes.find((z) => z.name === 'Large').id;
    cola = (
      await brand.createItem(
        brandF,
        { name: 'Brand cola', price: 60, categoryId: brandCat },
        hq,
      )
    ).id;
    const group = await brand.createModifierGroup(
      brandF,
      {
        name: 'Toppings',
        options: [{ name: 'Cheese', price: 20, sortOrder: 1 }],
      },
      hq,
    );
    toppings = group.id;
    cheeseOpt = group.options[0].id;
    await brand.updateItem(
      brandF,
      burger,
      { modifierGroupIds: [toppings] },
      hq,
    );
    await brand.createGroup(
      brandF,
      { name: 'Specials', itemIds: [burger] },
      hq,
    );

    // Every same-currency member sees the brand rows with the same ids.
    for (const biz of [company, franchisee, franchiseeMgr]) {
      const m = await wire(biz);
      const b = m.items.find((i) => i.id === burger);
      expect(b).toMatchObject({ name: 'Brand burger', price: 200 });
      expect(b.modifiers.sizes.find((z) => z.name === 'Large')?.id).toBe(
        largeOpt,
      );
      expect(b.modifierGroupIds).toEqual([toppings]);
      expect(
        m.modifierGroups.find((g) => g.id === toppings)?.options[0].id,
      ).toBe(cheeseOpt);
      expect(m.groups.find((g) => g.name === 'Specials')?.itemIds).toEqual([
        burger,
      ]);
      expect((await parityOne(prisma, biz)).ok).toBe(true);
    }
    // Another currency, a non-member and another brand never do.
    for (const biz of [aedOutlet, loner, gOutlet]) {
      expect((await wire(biz)).items.some((i) => i.id === burger)).toBe(false);
    }
    // Every member's revision moved once per brand write (6 writes);
    // non-members' didn't.
    expect(await revisionOf(company)).toBe(before.company + 6);
    expect(await revisionOf(franchisee)).toBe(before.franchisee + 6);
    expect(await revisionOf(loner)).toBe(before.loner);
    expect(await revisionOf(gOutlet)).toBe(before.g);
    const companyEvents = events.filter(
      ([n, e]) => n === 'catalog.changed' && e.businessId === company,
    );
    expect(companyEvents).toHaveLength(6);

    // An edit keeps the ids (shared rows: nothing is copied or re-minted).
    await brand.updateModifierGroup(
      brandF,
      toppings,
      {
        options: [
          { id: cheeseOpt, name: 'Cheese', price: 25, sortOrder: 1 },
          { name: 'Jalapeño', price: 15, sortOrder: 2 },
        ],
      },
      hq,
    );
    const m = await wire(company);
    expect(m.modifierGroups.find((g) => g.id === toppings)?.options).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: cheeseOpt, price: 25 }),
      ]),
    );
    const book = await priceBook(company, await revisionOf(company));
    expect(book.items.find((i) => i.id === burger)?.price).toBe(200);
    // The outlet can't edit a brand item through its own routes.
    await expect(
      menu.updateItem(company, burger, { price: 1 }, hq),
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it('brand items refuse outlet-only data; a brand code an outlet already uses is a 409', async () => {
    expect(
      await codeOf(
        brand.createItem(
          brandF,
          {
            name: 'X',
            price: 1,
            categoryId: brandCat,
            eligibleStaffIds: ['bu-1'],
          },
          hq,
        ),
      ),
    ).toMatchObject({ status: 400 });
    expect(
      await codeOf(
        brand.createItem(
          brandF,
          {
            name: 'Scanned',
            price: 10,
            categoryId: brandCat,
            barcode: '8901000000017',
          },
          hq,
        ),
      ),
    ).toMatchObject({ status: 409, code: 'CATALOG_ID_COLLISION' });
    expect(
      (await brand.get(brandF, hq)).menu.items.some(
        (i) => i.name === 'Scanned',
      ),
    ).toBe(false);
    // STAFF / non-members can't write.
    expect(
      await codeOf(
        brand.createItem(
          brandF,
          { name: 'Y', price: 1, categoryId: brandCat },
          stranger,
        ),
      ),
    ).toMatchObject({ status: 403 });
    expect(
      await codeOf(brand.bulkUpdatePrices(brandF, [], viewer)),
    ).toMatchObject({ status: 403, code: 'ROLE_REQUIRED' });
  });

  it('overrides apply at their outlet only (wire, pricing, price book)', async () => {
    const r = await overrides.set(
      company,
      'item',
      burger,
      { price: 180 },
      asManager,
      hq,
    );
    expect(r.revision).toBe(await revisionOf(company));
    await overrides.set(
      company,
      'option',
      largeOpt,
      { price: 60 },
      asManager,
      hq,
    );
    expect(await priceAt(company, burger)).toBe(180);
    expect(await priceAt(franchisee, burger)).toBe(200);
    const pricing = await menu.getPricingMenu(company, [burger]);
    expect(
      priceSubmittedLines(pricing, [
        {
          menuItemId: burger,
          name: 'Brand burger',
          quantity: 1,
          modifiers: { size: { id: largeOpt, name: 'Large', price: 60 } },
        },
      ])[0],
    ).toMatchObject({ basePrice: 180, totalPrice: 240 });
    // The option price is the server's (the override), never the request's:
    // a line naming the option without a price is charged 60.
    expect(
      priceSubmittedLines(pricing, [
        {
          menuItemId: burger,
          name: 'Brand burger',
          quantity: 1,
          modifiers: { size: { id: largeOpt, name: 'Large' } },
        },
      ])[0],
    ).toMatchObject({ basePrice: 180, totalPrice: 240 });
    // A stale client price for the option is refused, not charged.
    expect(() =>
      priceSubmittedLines(pricing, [
        {
          menuItemId: burger,
          name: 'Brand burger',
          quantity: 1,
          modifiers: { size: { id: largeOpt, name: 'Large', price: 0 } },
        },
      ]),
    ).toThrow();
    const book = await priceBook(company, await revisionOf(company));
    expect(book.items.find((i) => i.id === burger)?.price).toBe(180);
    // A partial write keeps what it doesn't name; null clears.
    await overrides.set(
      company,
      'item',
      burger,
      { sortOrder: 3 },
      asManager,
      hq,
    );
    expect(await priceAt(company, burger)).toBe(180);
    await overrides.set(
      company,
      'item',
      burger,
      { price: null },
      asManager,
      hq,
    );
    expect(await priceAt(company, burger)).toBe(200);
    // DELETE returns to the brand's values; a second DELETE is a no-op.
    expect(
      (await overrides.remove(company, 'option', largeOpt, asManager, hq))
        .revision,
    ).toBe(await revisionOf(company));
    expect(
      (await overrides.remove(company, 'option', largeOpt, asManager, hq))
        .revision,
    ).toBeNull();
  });

  it('isolation: own items, other outlets, other currencies, non-members and franchisee hq_access', async () => {
    // Outlet A (company) can't override outlet B's (franchisee) local item.
    expect(
      await codeOf(
        overrides.set(
          company,
          'item',
          franchiseeLocal,
          { price: 1 },
          asManager,
          hq,
        ),
      ),
    ).toMatchObject({ status: 404 });
    // An outlet's own item is edited directly, not overridden.
    expect(
      await codeOf(
        overrides.set(
          franchisee,
          'item',
          franchiseeLocal,
          { price: 1 },
          asManager,
          hq,
        ),
      ),
    ).toMatchObject({ status: 400 });
    // Not in the read scope: another currency, a non-member, another brand.
    for (const biz of [aedOutlet, loner, gOutlet]) {
      expect(
        await codeOf(
          overrides.set(biz, 'item', burger, { price: 1 }, asManager, hq),
        ),
      ).toMatchObject({ status: 404 });
    }
    // HQ through the franchise fallback: a franchisee outlet on console
    // access refuses it; manager access and a company outlet allow it.
    expect(
      await codeOf(
        overrides.set(franchisee, 'item', burger, { hidden: true }, asHq, hq),
      ),
    ).toMatchObject({ status: 403, code: 'FRANCHISE_ACCESS_DENIED' });
    await overrides.set(franchiseeMgr, 'item', cola, { price: 61 }, asHq, hq);
    await overrides.set(company, 'item', cola, { price: 59 }, asHq, hq);
    // The franchisee's own manager may.
    await overrides.set(franchisee, 'item', cola, { price: 62 }, asManager, hq);
    expect(await priceAt(franchisee, cola)).toBe(62);
    expect(await priceAt(franchiseeMgr, cola)).toBe(61);
    expect(await priceAt(company, cola)).toBe(59);
    for (const biz of [company, franchisee, franchiseeMgr]) {
      await overrides.remove(biz, 'item', cola, asManager, hq);
    }
  });

  it('policy: free, band ±N% (edges inclusive), locked, locked fields; availability always the outlet’s', async () => {
    // free: anything.
    await overrides.set(company, 'item', burger, { price: 999 }, asManager, hq);
    await overrides.remove(company, 'item', burger, asManager, hq);

    await brand.setPolicy(
      brandF,
      { pricePolicy: 'band', priceBandPct: 10 },
      hq,
    );
    for (const ok of [180, 220, 200, 199.99]) {
      await overrides.set(
        company,
        'item',
        burger,
        { price: ok },
        asManager,
        hq,
      );
      expect(await priceAt(company, burger)).toBe(ok);
    }
    for (const bad of [179.99, 220.01, 0]) {
      expect(
        await codeOf(
          overrides.set(company, 'item', burger, { price: bad }, asManager, hq),
        ),
      ).toMatchObject({
        status: 400,
        code: 'CATALOG_PRICE_OUT_OF_BAND',
        details: {
          brandPrice: '200',
          bandPct: '10.00',
          min: '180',
          max: '220',
        },
      });
    }
    // Options are banded on the brand option price (50 → 45..55).
    expect(
      await codeOf(
        overrides.set(
          company,
          'option',
          largeOpt,
          { price: 56 },
          asManager,
          hq,
        ),
      ),
    ).toMatchObject({ code: 'CATALOG_PRICE_OUT_OF_BAND' });
    await overrides.set(
      company,
      'option',
      largeOpt,
      { price: 55 },
      asManager,
      hq,
    );

    // locked: no price override; clearing and availability still allowed.
    await overrides.set(company, 'item', burger, { price: 190 }, asManager, hq);
    const tightened = await brand.setPolicy(
      brandF,
      { pricePolicy: 'locked', lockedFields: ['hidden', 'name', 'price'] },
      hq,
    );
    // The new policy cleared the outlet's price overrides and bumped it.
    expect(tightened.outletsUpdated).toBe(1);
    expect(tightened.catalog.priceBandPct).toBeNull();
    expect(await priceAt(company, burger)).toBe(200);
    expect(
      await codeOf(
        overrides.set(company, 'item', burger, { price: 200 }, asManager, hq),
      ),
    ).toMatchObject({
      status: 409,
      code: 'CATALOG_OVERRIDE_LOCKED',
      details: { field: 'price' },
    });
    expect(
      await codeOf(
        overrides.set(company, 'item', burger, { hidden: true }, asManager, hq),
      ),
    ).toMatchObject({
      code: 'CATALOG_OVERRIDE_LOCKED',
      details: { field: 'hidden' },
    });
    await overrides.set(
      company,
      'item',
      burger,
      { price: null, hidden: false, isAvailable: false },
      asManager,
      hq,
    );
    expect(
      (await wire(company)).items.find((i) => i.id === burger)?.isAvailable,
    ).toBe(false);
    await overrides.set(
      company,
      'item',
      burger,
      { isAvailable: null },
      asManager,
      hq,
    );
    // Availability can't be locked.
    expect(
      await codeOf(
        brand.setPolicy(brandF, { lockedFields: ['isAvailable'] }, hq),
      ),
    ).toMatchObject({ status: 400 });
    expect(
      await codeOf(brand.setPolicy(brandF, { pricePolicy: 'band' }, hq)),
    ).toMatchObject({ status: 400 });
    expect(
      await codeOf(brand.setPolicy(brandF, { pricePolicy: 'free' }, viewer)),
    ).toMatchObject({ status: 403 });

    // A brand price change that moves an override out of the band clears it.
    await brand.setPolicy(
      brandF,
      { pricePolicy: 'band', priceBandPct: 10, lockedFields: ['name'] },
      hq,
    );
    await overrides.set(company, 'item', cola, { price: 66 }, asManager, hq);
    await brand.updateItem(brandF, cola, { price: 50 }, hq); // band 45..55
    expect(await priceAt(company, cola)).toBe(50);
    await brand.setPolicy(brandF, { pricePolicy: 'free' }, hq);
  });

  it('in-flight offline orders citing the old revision re-price from its price book', async () => {
    const cited = await revisionOf(company);
    const oldBook = await priceBook(company, cited);
    expect(oldBook.items.find((i) => i.id === burger)?.price).toBe(200);
    await brand.updateItem(brandF, burger, { price: 240 }, hq);
    expect(await priceAt(company, burger)).toBe(240);
    // The cited revision's book is unchanged (append-only per revision).
    expect(
      (await priceBook(company, cited)).items.find((i) => i.id === burger)
        ?.price,
    ).toBe(200);
    const current = await menu.getPricingMenu(company, [burger]);
    const synced = priceLinesForSync({
      current,
      book: { revision: cited, pricing: oldBook, verified: true },
      citedRevision: cited,
      lines: [{ menuItemId: burger, name: 'Brand burger', quantity: 1 }],
      capturedUnitPrices: [200],
    });
    expect(synced.lines[0]).toMatchObject({ basePrice: 200 });
    expect([...synced.flags]).toContain('priced_from_offline_menu');
  });

  it('race: an override waiting on a brand price change is checked against the new brand price', async () => {
    await brand.setPolicy(
      brandF,
      { pricePolicy: 'band', priceBandPct: 10 },
      hq,
    );
    expect(await priceAt(company, burger)).toBe(240); // band 216..264
    const catalogId = (await brand.get(brandF, hq)).catalog.id;
    let locked!: () => void;
    const lockTaken = new Promise<void>((r) => (locked = r));
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    // A brand write in flight (as writeBrand: brand row FOR UPDATE, rows,
    // catalogs.updated_at), paused before commit.
    const a = prisma.$transaction(
      async (tx) => {
        await tx.$queryRaw`SELECT id FROM catalogs WHERE id = ${catalogId} FOR UPDATE`;
        await tx.$executeRaw`UPDATE catalog_items SET price = 120 WHERE catalog_id = ${catalogId} AND id = ${burger}`;
        await tx.$executeRaw`UPDATE catalogs SET updated_at = (now() AT TIME ZONE 'UTC') WHERE id = ${catalogId}`;
        locked();
        await gate;
      },
      { timeout: 30_000 },
    );
    await lockTaken;
    // In band for the old brand price (240), far out for the new one (120).
    const b = codeOf(
      overrides.set(company, 'item', burger, { price: 250 }, asManager, hq),
    );
    await new Promise((r) => setTimeout(r, 300));
    release();
    await a;
    expect(await b).toMatchObject({
      status: 400,
      code: 'CATALOG_PRICE_OUT_OF_BAND',
      details: { brandPrice: '120', min: '108', max: '132' },
    });
    const book = await priceBook(company, await revisionOf(company));
    expect(book.items.find((i) => i.id === burger)?.price).not.toBe(250);
    // Back through the real writer (bumps every member).
    await brand.updateItem(brandF, burger, { price: 240 }, hq);
    expect(await priceAt(company, burger)).toBe(240);
  });

  it('band edges at 4 decimals agree between the override check and the policy sweep; price books follow', async () => {
    await brand.updateItem(brandF, cola, { price: 199.99 }, hq); // band 10 %: 179.991..219.989
    await overrides.set(
      company,
      'item',
      cola,
      { price: 179.991 },
      asManager,
      hq,
    );
    await overrides.set(
      franchiseeMgr,
      'item',
      cola,
      { price: 219.989 },
      asManager,
      hq,
    );
    for (const [biz, bad] of [
      [company, 179.9909],
      [franchiseeMgr, 219.9891],
    ] as const) {
      expect(
        await codeOf(
          overrides.set(biz, 'item', cola, { price: bad }, asManager, hq),
        ),
      ).toMatchObject({ code: 'CATALOG_PRICE_OUT_OF_BAND' });
    }
    const overrideRows = () => prisma.$queryRaw<
      { businessId: string; price: string | null }[]
    >`
      SELECT business_id AS "businessId", price::text AS price FROM catalog_outlet_overrides
       WHERE target_id = ${cola} AND business_id = ANY(${[company, franchiseeMgr]}::text[])
       ORDER BY business_id`;
    // A brand write touching another field and a policy re-save keep both
    // edge overrides, and the re-save bumps nobody.
    await brand.updateItem(brandF, cola, { description: 'Chilled' }, hq);
    const revs = {
      company: await revisionOf(company),
      franchisee: await revisionOf(franchisee),
    };
    const resave = await brand.setPolicy(
      brandF,
      { pricePolicy: 'band', priceBandPct: 10 },
      hq,
    );
    expect(resave.outletsUpdated).toBe(0);
    expect(await revisionOf(company)).toBe(revs.company);
    expect((await overrideRows()).map((r) => r.price).sort()).toEqual([
      '179.9910',
      '219.9890',
    ]);
    // Brand price 199.98 (band 179.982..219.978): the top override is out
    // and cleared by the brand write; the price books follow.
    await brand.updateItem(brandF, cola, { price: 199.98 }, hq);
    expect(await priceAt(franchiseeMgr, cola)).toBe(199.98);
    expect(await priceAt(company, cola)).toBe(179.991);
    const mgrBook = await priceBook(
      franchiseeMgr,
      await revisionOf(franchiseeMgr),
    );
    expect(mgrBook.items.find((i) => i.id === cola)?.price).toBe(199.98);
    // A tightened band clears the company override; its new price book has
    // the brand price; an outlet without overrides isn't bumped.
    const before = await revisionOf(franchisee);
    const tight = await brand.setPolicy(
      brandF,
      { pricePolicy: 'band', priceBandPct: 5 },
      hq,
    );
    expect(tight.outletsUpdated).toBe(1);
    expect(await revisionOf(franchisee)).toBe(before);
    const cBook = await priceBook(company, await revisionOf(company));
    expect(cBook.items.find((i) => i.id === cola)?.price).toBe(199.98);
    for (const biz of [company, franchiseeMgr]) {
      await overrides.remove(biz, 'item', cola, asManager, hq);
    }
    await brand.setPolicy(brandF, { pricePolicy: 'free' }, hq);
  });

  it('a removed brand item is archived (hidden at every outlet), never deleted', async () => {
    const temp = (
      await brand.createItem(
        brandF,
        { name: 'Seasonal', price: 99, categoryId: brandCat },
        hq,
      )
    ).id;
    expect(await priceAt(franchisee, temp)).toBe(99);
    await brand.deleteItem(brandF, temp, hq);
    const [row] = await prisma.$queryRaw<{ archived: boolean }[]>`
      SELECT archived_at IS NOT NULL AS archived FROM catalog_items i
        JOIN catalogs c ON c.id = i.catalog_id
       WHERE c.franchise_id = ${brandF} AND i.id = ${temp}`;
    expect(row.archived).toBe(true);
    for (const biz of [company, franchisee]) {
      expect((await wire(biz)).items.some((i) => i.id === temp)).toBe(false);
      expect((await menu.getPricingMenu(biz, [temp])).items).toEqual([]);
    }
    expect(
      await codeOf(
        overrides.set(company, 'item', temp, { price: 1 }, asManager, hq),
      ),
    ).toMatchObject({ status: 404 });
  });

  it('CAT-7a/7b: brand items and their price book read from the rows', async () => {
    await brand.updateItem(brandF, cola, { price: 52 }, hq);
    const m = await wire(company);
    expect(m.items.some((i) => i.id === burger)).toBe(true);
    expect(m.items.some((i) => i.name === 'Masala tea')).toBe(true);
    const book = await priceBook(company, await revisionOf(company));
    expect(book.items.find((i) => i.id === cola)?.price).toBe(52);
    expect(await priceAt(company, cola)).toBe(52);
  });

  it('GET menu at a member stays ≤ 2 statements', async () => {
    await wire(company);
    await brand.updateItem(brandF, cola, { price: 53 }, hq);
    const { count } = await countQueries(() => menu.getMenu(company));
    expect(count).toBeLessThanOrEqual(2);
  });

  it('fan-out at 50 outlets × a restaurant-size brand catalog (timing recorded)', async () => {
    await brand.create(brandFleet, 'INR', hq);
    const ITEMS = 300;
    const cats = 12;
    const catIds: string[] = [];
    for (let c = 0; c < cats; c++) {
      catIds.push(
        (await brand.createCategory(brandFleet, { name: `Cat ${c}` }, hq)).id,
      );
    }
    // One brand write with all items (before the outlets join: fast setup).
    const created = await brandRepo.writeBrand(brandFleet, (draft) => {
      const now = new Date().toISOString();
      for (let i = 0; i < ITEMS; i++) {
        draft.items.push({
          id: randomUUID(),
          name: `Dish ${i}`,
          price: 100 + i,
          categoryId: catIds[i % cats],
          isAvailable: true,
          sortOrder: i,
          createdAt: now,
          updatedAt: now,
          ...(i % 3 === 0 && {
            modifiers: {
              sizes: [
                { id: `s-${i}-r`, name: 'Regular', price: 0, sortOrder: 1 },
                { id: `s-${i}-l`, name: 'Large', price: 40, sortOrder: 2 },
              ],
            },
          }),
        });
      }
      return draft.items.length;
    });
    expect(created.result).toBe(ITEMS);
    for (let i = 0; i < 50; i++) {
      const id = randomUUID();
      fleet.push(id);
      await business(id, { franchiseId: brandFleet, relation: 'company' });
    }
    await coverFranchises(prisma, [brandFleet]);
    const itemIds = created.menu.items.map((i) => i.id);

    // A single-item edit, then a bulk price edit of every item.
    let t = Date.now();
    await brand.updateItem(brandFleet, itemIds[0], { price: 111 }, hq);
    const single = Date.now() - t; // includes 50 first-time head creations
    t = Date.now();
    await brand.updateItem(brandFleet, itemIds[1], { price: 112 }, hq);
    const singleWarm = Date.now() - t;
    t = Date.now();
    const bulk = await brand.bulkUpdatePrices(
      brandFleet,
      itemIds.map((itemId, i) => ({ itemId, newPrice: 150 + i })),
      hq,
    );
    const bulkMs = Date.now() - t;
    expect(bulk.updatedCount).toBe(ITEMS);
    // Recorded in the PR; budget ≤ 2 s for the bulk edit (else CAT-10).
    console.log(
      `CAT-8a fan-out: 50 outlets × ${ITEMS} brand items: first edit ${single} ms, item edit ${singleWarm} ms, bulk price edit ${bulkMs} ms`,
    );
    const sample = fleet[17];
    const m = await wire(sample);
    expect(m.items).toHaveLength(ITEMS);
    expect(m.items.find((i) => i.id === itemIds[5])?.price).toBe(155);
    const book = await priceBook(sample, await revisionOf(sample));
    expect(book.items.find((i) => i.id === itemIds[5])?.price).toBe(155);
  });
});
