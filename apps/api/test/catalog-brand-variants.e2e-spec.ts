/* eslint-disable @typescript-eslint/no-unnecessary-type-assertion, @typescript-eslint/no-non-null-assertion -- real-DB test: narrowing after expects */
// RX-39 acceptance (retail-erp-plan §6 Lane B), against a REAL database
// (pos_test): brand (HQ) variants.
//
// 1. HQ generates a brand style's colour × size matrix: rows + `f:` codes,
//    internal EAN-13s after the highest any member outlet uses, every member
//    bumped (revision, price book v2 with the variants), the outlet's menu
//    carries them.
// 2. Codes clash across brand and local, both ways (HQ PUT, HQ generator,
//    the outlet's own variant), and nothing is written; the outlet's own
//    generator continues after the brand's internal codes.
// 3. A variant override within the brand's price band; outside it is a 400;
//    a brand price change clears an override now out of band; an override
//    above the variant's MRP is a 400 `CATALOG_PRICE_ABOVE_MRP`, and an HQ
//    MRP below an override clears it.
// 4. A sale at an outlet right after publish deducts 1 pc: the outlet's
//    stock item + recipe for that brand variant are made in the order's
//    transaction; the next sale reuses them; two tills at once make one
//    stock item and one recipe; another outlet, an outlet without
//    inventory and a restaurant member get nothing. The lazy link's
//    statement cost on POST orders is measured (≤ 11 over a linked sale).
// 5. HQ stock by style resolves the brand variant at that outlet.
// 6. Isolation: a non-member can't override, an outlet route can't write a
//    brand variant, an HQ viewer can't write.
//
// Opt-in, and it refuses any database but pos_test:
//
//   DATABASE_URL=<pos_test url> pnpm --filter api exec jest \
//     --config ./test/jest-e2e.json test/catalog-brand-variants.e2e-spec.ts --forceExit
import { randomBytes, randomUUID } from 'crypto';

process.env.FIELD_ENCRYPTION_KEY ??= randomBytes(32).toString('hex');
process.env.BLIND_INDEX_KEY ??= randomBytes(32).toString('hex');

import { HttpException, Logger } from '@nestjs/common';
import { PrismaService } from 'src/modules/prisma/prisma.service';
import { MenuService } from 'src/modules/menu/menu.service';
import { MenuVariantService } from 'src/modules/menu/menu-variant.service';
import { MenuVariantGenerateService } from 'src/modules/menu/menu-variant-generate.service';
import { validEan13 } from 'src/modules/menu/menu-variants';
import type { MenuItem } from 'src/modules/menu/interfaces';
import {
  BrandCatalogRepository,
  CatalogReader,
  CatalogRepository,
} from 'src/modules/catalog';
import { CatalogOverrideService } from 'src/modules/catalog/catalog-override.service';
import { loadHeads } from 'src/modules/catalog/catalog-rows.store';
import { FranchiseService } from 'src/modules/franchise/franchise.service';
import { BrandCatalogService } from 'src/modules/franchise/brand-catalog.service';
import { HqReportingService } from 'src/modules/franchise/hq-reporting.service';
import { StockAvailabilityService } from 'src/modules/inventory/stock-availability.service';
import { AuditLogService } from 'src/lib/common';
import type { PriceBook } from 'src/lib/sync/price-book';
import { goldenServices, type GoldenServices } from './helpers/golden-services';
import { purgeBusinesses } from './helpers/golden-cleanup';
import { countQueries } from './helpers/query-count';
import { coverOutlets } from './helpers/franchise-coverage';

const url = process.env.DATABASE_URL ?? '';
const enabled = /\/pos_test(\?|$)/.test(url);
const d = enabled ? describe : describe.skip;

const OPEN_ALL_WEEK = Object.fromEntries(
  [
    'Monday',
    'Tuesday',
    'Wednesday',
    'Thursday',
    'Friday',
    'Saturday',
    'Sunday',
  ].map((day) => [day, { open: '00:00', close: '23:59', isClosed: false }]),
);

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

d('RX-39 brand variants on pos_test', () => {
  jest.setTimeout(300_000);
  let prisma: PrismaService;
  let s: GoldenServices;
  let menu: MenuService;
  let reader: CatalogReader;
  let brand: BrandCatalogService;
  let overrides: CatalogOverrideService;
  let outletVariants: MenuVariantService;
  let outletGen: MenuVariantGenerateService;
  let hqReports: HqReportingService;
  const run = randomUUID().slice(0, 8);
  const hq = randomUUID();
  const viewer = randomUUID();
  const franchiseId = randomUUID();
  const storeA = randomUUID(); // inventory on, deducts from sales
  const storeB = randomUUID(); // inventory on
  const storeC = randomUUID(); // no inventory
  const cafeD = randomUUID(); // a member of another vertical (restaurant)
  const loner = randomUUID(); // not a member
  const businesses = [storeA, storeB, storeC, cafeD, loner];
  const style = `PL${run.slice(0, 4).toUpperCase()}`;
  let polo: string;
  let poloItem: MenuItem;
  let localTee: string;
  let localSku: string;
  const asManager = { id: 'bu-1', role: 'manager', permissions: [] };

  const business = (
    id: string,
    tag: string,
    o: { member?: boolean; inventory?: boolean; type?: string } = {},
  ) =>
    prisma.business.create({
      data: {
        id,
        name: `RX39 ${tag} ${run}`,
        slug: `rx39-${tag}-${run}`,
        type: o.type ?? 'retail',
        timezone: 'Asia/Kolkata',
        currency: 'INR',
        ownerId: hq,
        address: { country: 'IN', state: 'Maharashtra', city: 'Pune' },
        contact: {},
        businessInfo: {},
        enabledFeatures: [
          'pos',
          'orders',
          'menu',
          ...(o.inventory === false ? [] : ['inventory']),
        ],
        settings: {
          businessHours: OPEN_ALL_WEEK,
          tax: {
            enabled: true,
            regime: 'gst_india',
            regionCode: '27',
            defaultTaxRate: 5,
            invoicePrefix: tag.toUpperCase().slice(0, 3),
            financialYearStart: 4,
          },
          inventory: { deductFromSales: true },
        },
        ...(o.member !== false && {
          franchiseId,
          franchiseRelation: 'company',
          hqAccess: 'manager',
          franchiseJoinedAt: new Date(),
        }),
      },
    });

  const revisionOf = async (businessId: string) =>
    (await loadHeads(prisma, businessId))[0]?.revision ?? 0;
  const wireItem = async (businessId: string, itemId: string) =>
    (
      JSON.parse(JSON.stringify(await reader.menu(businessId))) as {
        items: MenuItem[];
      }
    ).items.find((i) => i.id === itemId);
  const variantOf = (item: MenuItem, colour: string, size: string) =>
    item.variants!.find(
      (v) => v.values.colour === colour && v.values.size === size,
    )!;
  const sell = (
    businessId: string,
    variantId: string,
    key: string,
    orderType = 'counter',
  ) =>
    s.orders.createOrder(
      businessId,
      hq,
      'Owner',
      {
        orderType,
        idempotencyKey: `rx39-${run}-${key}`,
        items: [
          {
            menuItemId: polo,
            variantId,
            name: 'Polo',
            quantity: 1,
            basePrice: 999,
          },
        ],
      } as never,
      { actorRole: 'restaurant_owner', quota: null },
    );
  const stockLinkOf = async (businessId: string, variantId: string) => {
    const r = await prisma.recipe.findFirst({
      where: {
        businessId,
        ownerType: 'catalog_option',
        menuItemId: polo,
        optionId: variantId,
      },
      select: {
        lines: {
          select: {
            inventoryItem: {
              select: { id: true, sku: true, stockBase: true, kind: true },
            },
          },
        },
      },
    });
    return r?.lines[0]?.inventoryItem ?? null;
  };

  beforeAll(async () => {
    Logger.overrideLogger(['error']);
    prisma = new PrismaService();
    await prisma.$connect();
    s = goldenServices(prisma);
    const emitter = { emit: () => true } as never;
    const repo = new CatalogRepository(prisma);
    const brandRepo = new BrandCatalogRepository(prisma, repo);
    reader = new CatalogReader(prisma);
    const audit = new AuditLogService(prisma);
    menu = new MenuService(
      prisma,
      {} as never,
      {
        saveLegacyIngredients: () => Promise.resolve(undefined),
        deleteForMenuItem: () => Promise.resolve(undefined),
        deleteForOptions: () => Promise.resolve(undefined),
      } as never,
      audit,
      emitter,
      repo,
      reader,
      brandRepo,
    );
    const stock = new StockAvailabilityService(prisma);
    outletVariants = new MenuVariantService(
      repo,
      reader,
      audit,
      emitter,
      brandRepo,
      prisma,
    );
    outletGen = new MenuVariantGenerateService(
      prisma,
      repo,
      reader,
      stock,
      emitter,
      brandRepo,
    );
    const franchises = new FranchiseService(
      prisma,
      {} as never,
      {
        checkMultiLocationAccess: () => Promise.resolve({ allowed: true }),
      } as never,
      {} as never,
      undefined,
      emitter,
      repo,
    );
    brand = new BrandCatalogService(
      franchises,
      brandRepo,
      menu,
      emitter,
      prisma,
      repo,
      undefined,
      stock,
      outletVariants,
      outletGen,
    );
    overrides = new CatalogOverrideService(prisma, brandRepo, emitter, audit);
    hqReports = new HqReportingService(prisma);

    for (const [id, name] of [
      [hq, 'HQ'],
      [viewer, 'Viewer'],
    ]) {
      await prisma.user.create({
        data: { id, email: `rx39-${id.slice(0, 8)}-${run}@example.test`, name },
      });
    }
    await prisma.franchise.create({
      data: {
        id: franchiseId,
        name: `Brand ${run}`,
        slug: `rx39-${run}`,
        ownerId: hq,
      },
    });
    await prisma.franchiseUser.createMany({
      data: [
        { franchiseId, userId: hq, role: 'franchise_owner' },
        { franchiseId, userId: viewer, role: 'viewer' },
      ],
    });
    await business(storeA, 'a');
    await business(storeB, 'b');
    await business(storeC, 'c', { inventory: false });
    await business(cafeD, 'd', { type: 'restaurant' });
    await business(loner, 'l', { member: false });
    for (const id of businesses) {
      await prisma.businessUser.create({
        data: { businessId: id, userId: hq, role: 'restaurant_owner' },
      });
    }
    await coverOutlets(prisma, [storeA, storeB, storeC, cafeD]);

    // Store A's own tee: a local variant with its own SKU and internal codes.
    const cat = (await menu.createCategory(storeA, { name: 'Local' }, hq)).id;
    localTee = (
      await menu.createItem(
        storeA,
        { name: 'Local tee', price: 499, categoryId: cat },
        hq,
      )
    ).id;
    localSku = `LOC-${run}-M`;
    await outletGen.generate(
      storeA,
      localTee,
      {
        axes: [{ key: 'size', label: 'Size', values: ['M', 'L'] }],
        skuPattern: `LOC-${run}-{size}`,
        barcode: 'internal',
      } as never,
      hq,
    );

    // The brand menu and its style.
    await brand.create(franchiseId, 'INR', hq);
    const bCat = (await brand.createCategory(franchiseId, { name: 'Tops' }, hq))
      .id;
    polo = (
      await brand.createItem(
        franchiseId,
        {
          name: 'Polo',
          price: 999,
          mrp: 1299,
          categoryId: bCat,
          taxCode: '6105',
          customTaxRate: 5,
        } as never,
        hq,
      )
    ).id;
  });

  afterAll(async () => {
    if (!prisma) return;
    await purgeBusinesses(prisma, businesses);
    await prisma.catalog.deleteMany({ where: { franchiseId } });
    await prisma.franchiseUser.deleteMany({ where: { franchiseId } });
    await prisma.franchise.deleteMany({ where: { id: franchiseId } });
    await prisma.user.deleteMany({ where: { id: { in: [hq, viewer] } } });
    await prisma.$disconnect();
  });

  it('1. HQ generates a brand matrix: f: codes, codes after the outlets’ internal ones, every member bumped with the variants', async () => {
    const [localMax] = await prisma.$queryRaw<{ seq: bigint }[]>`
      SELECT max(substring(k.code from 3 for 10)::bigint) AS seq
        FROM catalog_codes k JOIN catalogs c ON c.id = k.catalog_id
       WHERE c.business_id = ${storeA} AND k.kind = 'barcode'`;
    expect(Number(localMax.seq)).toBeGreaterThan(0);
    const before = {
      a: await revisionOf(storeA),
      b: await revisionOf(storeB),
    };
    const out = await brand.generateVariants(
      franchiseId,
      polo,
      {
        axes: [
          { key: 'colour', label: 'Colour', values: ['Navy', 'White'] },
          { key: 'size', label: 'Size', values: ['M', 'L'] },
        ],
        styleCode: style,
        barcode: 'internal',
      } as never,
      hq,
    );
    expect(out.addedIds).toHaveLength(4);
    poloItem = out.item;
    const codes = await prisma.$queryRaw<
      { scopeKey: string; kind: string; code: string }[]
    >`
      SELECT k.scope_key AS "scopeKey", k.kind, k.code FROM catalog_codes k
        JOIN catalogs c ON c.id = k.catalog_id
       WHERE c.franchise_id = ${franchiseId} AND k.target_kind = 'variant'`;
    expect(codes).toHaveLength(8);
    expect(new Set(codes.map((c) => c.scopeKey))).toEqual(
      new Set([`f:${franchiseId}`]),
    );
    for (const c of codes.filter((x) => x.kind === 'barcode')) {
      expect(validEan13(c.code)).toBe(true);
      expect(Number(c.code.slice(2, 12))).toBeGreaterThan(Number(localMax.seq));
    }
    expect(codes.filter((c) => c.kind === 'sku').map((c) => c.code)).toContain(
      `${style}-NAVY-M`,
    );
    // Every member bumped, its menu and price book carry the variants.
    for (const [id, rev] of [
      [storeA, before.a],
      [storeB, before.b],
    ] as const) {
      const now = await revisionOf(id);
      expect(now).toBeGreaterThan(rev);
      const item = await wireItem(id, polo);
      expect(item?.variants).toHaveLength(4);
      const [book] = await prisma.$queryRaw<{ pricing: PriceBook }[]>`
        SELECT pricing FROM menu_revisions
         WHERE business_id = ${id} AND revision = ${now}`;
      expect(JSON.stringify(book.pricing)).toContain(
        variantOf(poloItem, 'Navy', 'M').id,
      );
    }
    // GET menu at an outlet with brand variants: still ≤ 2 statements.
    const { count } = await countQueries(() => menu.getMenu(storeA));
    expect(count).toBeLessThanOrEqual(2);
    // The non-member never sees it.
    expect(await wireItem(loner, polo)).toBeUndefined();
    // No stock at HQ: stockLink is refused.
    expect(
      await codeOf(
        brand.generateVariants(
          franchiseId,
          polo,
          {
            axes: [
              { key: 'colour', label: 'Colour', values: ['Navy'] },
              { key: 'size', label: 'Size', values: ['M'] },
            ],
            barcode: 'none',
            stockLink: true,
          } as never,
          hq,
        ),
      ),
    ).toMatchObject({ status: 400 });
  });

  it('2. codes clash across brand and local, both ways, and nothing is written', async () => {
    const navyM = variantOf(poloItem, 'Navy', 'M');
    const brandBefore = await prisma.catalogVariant.findMany({
      where: { itemId: polo },
      select: { id: true, sku: true },
      orderBy: { id: 'asc' },
    });
    // HQ puts store A's local SKU on a brand variant.
    expect(
      await codeOf(
        brand.updateVariant(franchiseId, polo, navyM.id, { sku: localSku }, hq),
      ),
    ).toMatchObject({ status: 409, code: 'CATALOG_ID_COLLISION' });
    // HQ's generator would make store A's local SKU.
    expect(
      await codeOf(
        brand.generateVariants(
          franchiseId,
          polo,
          {
            axes: [
              { key: 'colour', label: 'Colour', values: ['Navy', 'Red'] },
              { key: 'size', label: 'Size', values: ['M'] },
            ],
            skuPattern: `LOC-${run}-{size}`,
            barcode: 'none',
          } as never,
          hq,
        ),
      ),
    ).toMatchObject({ status: 409, code: 'VARIANT_GEN_CODE_CLASH' });
    expect(
      await prisma.catalogVariant.findMany({
        where: { itemId: polo },
        select: { id: true, sku: true },
        orderBy: { id: 'asc' },
      }),
    ).toEqual(brandBefore);
    // Store A puts a brand variant's SKU (or barcode) on its own variant.
    const tee = (await wireItem(storeA, localTee))!;
    const teeM = tee.variants!.find((v) => v.values.size === 'M')!;
    for (const patch of [{ sku: navyM.sku }, { barcode: navyM.barcode }]) {
      expect(
        (
          await codeOf(
            outletVariants.updateVariant(storeA, localTee, teeM.id, patch, hq),
          )
        ).status,
      ).toBe(409);
    }
    // Store A's own generator continues after the brand's internal codes.
    const cat = (await menu.createCategory(storeA, { name: 'More' }, hq)).id;
    const cap = (
      await menu.createItem(
        storeA,
        { name: 'Cap', price: 299, categoryId: cat },
        hq,
      )
    ).id;
    const gen = await outletGen.generate(
      storeA,
      cap,
      {
        axes: [{ key: 'size', label: 'Size', values: ['Free'] }],
        skuPattern: `CAP-${run}-{size}`,
        barcode: 'internal',
      } as never,
      hq,
    );
    const brandMax = Math.max(
      ...poloItem.variants!.map((v) => Number(v.barcode!.slice(2, 12))),
    );
    expect(Number(gen.item.variants![0].barcode!.slice(2, 12))).toBeGreaterThan(
      brandMax,
    );
  });

  it('3. a variant override within the band; outside is a 400; a brand price change clears one now out of band', async () => {
    await brand.setPolicy(
      franchiseId,
      { pricePolicy: 'band', priceBandPct: 10 } as never,
      hq,
    );
    const navyM = variantOf(poloItem, 'Navy', 'M');
    // Brand price inherited from the item: 999 → band 899.10–1098.90.
    expect(
      await codeOf(
        overrides.set(
          storeA,
          'variant',
          navyM.id,
          { price: 850 },
          asManager as never,
          hq,
        ),
      ),
    ).toMatchObject({ status: 400, code: 'CATALOG_PRICE_OUT_OF_BAND' });
    await overrides.set(
      storeA,
      'variant',
      navyM.id,
      { price: 950 },
      asManager as never,
      hq,
    );
    expect(variantOf((await wireItem(storeA, polo))!, 'Navy', 'M').price).toBe(
      950,
    );
    // Store B is untouched.
    expect(
      variantOf((await wireItem(storeB, polo))!, 'Navy', 'M').price,
    ).toBeUndefined();
    // HQ prices Navy M at 1200: 950 is outside 1080–1320 now, so cleared.
    await brand.updateVariant(franchiseId, polo, navyM.id, { price: 1200 }, hq);
    const ov = await prisma.catalogOutletOverride.findFirst({
      where: { businessId: storeA, targetKind: 'variant', targetId: navyM.id },
      select: { price: true },
    });
    expect(ov?.price ?? null).toBeNull();
    expect(variantOf((await wireItem(storeA, polo))!, 'Navy', 'M').price).toBe(
      1200,
    );
    // An in-band override on a variant priced by its item survives a brand
    // write that doesn't move its price.
    const whiteL = variantOf(poloItem, 'White', 'L');
    await overrides.set(
      storeA,
      'variant',
      whiteL.id,
      { price: 1050 },
      asManager as never,
      hq,
    );
    await brand.updateVariant(franchiseId, polo, navyM.id, { price: 1199 }, hq);
    expect(variantOf((await wireItem(storeA, polo))!, 'White', 'L').price).toBe(
      1050,
    );
    // In the band but above the variant's MRP: refused.
    await brand.updateVariant(franchiseId, polo, navyM.id, { mrp: 1250 }, hq);
    expect(
      await codeOf(
        overrides.set(
          storeA,
          'variant',
          navyM.id,
          { price: 1300 },
          asManager as never,
          hq,
        ),
      ),
    ).toMatchObject({
      status: 400,
      code: 'CATALOG_PRICE_ABOVE_MRP',
      details: { mrp: '1250' },
    });
    // HQ gives White L an MRP of 1000: the 1050 override is cleared.
    await brand.updateVariant(franchiseId, polo, whiteL.id, { mrp: 1000 }, hq);
    // Back to the item's price (no price of its own on the wire).
    expect(
      variantOf((await wireItem(storeA, polo))!, 'White', 'L').price,
    ).toBeUndefined();
  });

  it('4. a sale right after publish deducts 1 pc: the stock link is made in the order transaction, once', async () => {
    // A new size, published now: no outlet has a stock link for it.
    const out = await brand.generateVariants(
      franchiseId,
      polo,
      {
        axes: [
          { key: 'colour', label: 'Colour', values: ['Navy'] },
          { key: 'size', label: 'Size', values: ['XL'] },
        ],
        barcode: 'internal',
      } as never,
      hq,
    );
    poloItem = out.item;
    const navyXl = variantOf(poloItem, 'Navy', 'XL');
    expect(await stockLinkOf(storeA, navyXl.id)).toBeNull();

    // Warm-up: the outlet's first order pays its one-time costs (series,
    // counters), so the counts below compare like with like.
    const tee = (await wireItem(storeA, localTee))!;
    await s.orders.createOrder(
      storeA,
      hq,
      'Owner',
      {
        orderType: 'counter',
        idempotencyKey: `rx39-${run}-warm`,
        items: [
          {
            menuItemId: localTee,
            variantId: tee.variants![0].id,
            name: 'Local tee',
            quantity: 1,
            basePrice: 499,
          },
        ],
      } as never,
      { actorRole: 'restaurant_owner', quota: null },
    );
    const first = await countQueries(() => sell(storeA, navyXl.id, 'a1'));
    const sale = first.result;
    expect(sale.order.id).toBeDefined();
    const link = await stockLinkOf(storeA, navyXl.id);
    expect(link).toMatchObject({ sku: navyXl.sku, kind: 'retail' });
    expect(Number(link!.stockBase)).toBe(-1);
    const moves = await prisma.stockTransaction.findMany({
      where: { businessId: storeA, inventoryItemId: link!.id, kind: 'sale' },
      select: { qtyBase: true },
    });
    expect(moves.map((m) => Number(m.qtyBase))).toEqual([-1]);

    // Below zero, the stock item sells the variant out (it gates
    // availability, RX-13): the till asks before selling more.
    expect(await codeOf(sell(storeA, navyXl.id, 'a2'))).toMatchObject({
      status: 409,
      code: 'ITEM_OUT_OF_STOCK',
    });
    // Stock arrives (counted at 5); the next sale reuses the same
    // stock item.
    await prisma.inventoryItem.update({
      where: { id: link!.id },
      data: { stockBase: 5, currentStock: 5 },
    });
    await s.stock.recompute(
      prisma as never,
      storeA,
      { inventoryItemIds: [link!.id] },
      0,
    );
    const linked = await countQueries(() => sell(storeA, navyXl.id, 'a3'));
    // The lazy link costs a handful of statements once (probe, lock,
    // re-probe, SKUs, three inserts, the recipe reload); a linked sale pays
    // nothing for it.
    console.log(
      `RX-39 POST orders statements: first touch ${first.count}, linked ${linked.count}`,
    );
    expect(first.count - linked.count).toBeLessThanOrEqual(11);
    const again = await stockLinkOf(storeA, navyXl.id);
    expect(again!.id).toBe(link!.id);
    expect(Number(again!.stockBase)).toBe(4);
    expect(
      await prisma.inventoryItem.count({
        where: { businessId: storeA, sku: navyXl.sku },
      }),
    ).toBe(1);

    // Two tills selling the next new size at once: one stock item, one
    // recipe, both sales deducted.
    const twin = await brand.generateVariants(
      franchiseId,
      polo,
      {
        axes: [
          { key: 'colour', label: 'Colour', values: ['Navy'] },
          { key: 'size', label: 'Size', values: ['XXL'] },
        ],
        barcode: 'none',
      } as never,
      hq,
    );
    poloItem = twin.item;
    const navyXxl = variantOf(poloItem, 'Navy', 'XXL');
    await Promise.all([
      sell(storeA, navyXxl.id, 'p1'),
      sell(storeA, navyXxl.id, 'p2'),
    ]);
    const shared = await stockLinkOf(storeA, navyXxl.id);
    expect(Number(shared!.stockBase)).toBe(-2);
    expect(
      await prisma.recipe.count({
        where: { businessId: storeA, menuItemId: polo, optionId: navyXxl.id },
      }),
    ).toBe(1);
    expect(
      await prisma.inventoryItem.count({
        where: { businessId: storeA, sku: navyXxl.sku },
      }),
    ).toBe(1);

    // A restaurant member sells it without a stock item (variants are
    // retail SKUs; nothing sells out under it).
    await sell(cafeD, navyXl.id, 'd1', 'takeaway');
    expect(await stockLinkOf(cafeD, navyXl.id)).toBeNull();

    // Store B never sold it: nothing made there. Store C (no inventory)
    // sells it without a stock item.
    expect(await stockLinkOf(storeB, navyXl.id)).toBeNull();
    await sell(storeC, navyXl.id, 'c1');
    expect(await stockLinkOf(storeC, navyXl.id)).toBeNull();
  });

  it('5. HQ stock by style resolves the brand variant at the outlet that stocked it', async () => {
    const navyXl = variantOf(poloItem, 'Navy', 'XL');
    const stock = await hqReports.stock(franchiseId, hq, {
      by: 'style',
      variants: true,
      q: style,
    });
    expect(stock.brandCatalog).toBe(true);
    const row = stock.rows.find((r) => r.key === polo)!;
    expect(row).toBeDefined();
    const v = row.variants!.find((x) => x.variantId === navyXl.id)!;
    expect(v.cells.map((c) => c.businessId)).toEqual([storeA]);
  });

  it('6. isolation: a non-member can’t override, an outlet route can’t write a brand variant, a viewer can’t write', async () => {
    const navyM = variantOf(poloItem, 'Navy', 'M');
    expect(
      (
        await codeOf(
          overrides.set(
            loner,
            'variant',
            navyM.id,
            { price: 1000 },
            asManager as never,
            hq,
          ),
        )
      ).status,
    ).toBe(404);
    expect(
      (
        await codeOf(
          outletVariants.updateVariant(
            storeA,
            polo,
            navyM.id,
            { price: 1 },
            hq,
          ),
        )
      ).status,
    ).toBe(404);
    expect(
      (
        await codeOf(
          brand.updateVariant(
            franchiseId,
            polo,
            navyM.id,
            { price: 1 },
            viewer,
          ),
        )
      ).status,
    ).toBe(403);
    const still = await prisma.catalogVariant.findFirstOrThrow({
      where: { id: navyM.id },
      select: { price: true },
    });
    expect(Number(still.price)).toBe(1199);
  });
});
