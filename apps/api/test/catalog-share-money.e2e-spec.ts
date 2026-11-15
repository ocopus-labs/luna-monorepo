/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-return, @typescript-eslint/no-unnecessary-type-assertion -- order pricing JSON and seeded rows are read loosely here, as in the golden nets */
// ML-5 review (C1, C2, H1, H2, H3, M1) through the real money paths, against
// a REAL database (pos_test): the real OrderService instant sale (server
// reprice, inclusive GST, stock deduction), order consumption, offline-sync
// alias pricing and the returns barcode lookup, after "Share with all
// locations".
//
// Two company stores of one brand sell the same kurta (same SKUs):
// - A (the source): X at 1000, M (own SKU + barcode) and L 1100, add-on
//   "Gift wrap" 50, library group "Extras" › "Extra pocket" 30 with a
//   thread stock recipe, size stock recipes;
// - B (the sibling): S at 950, M (no own price), L 1080, "Gift wrap" 30 and
//   "Name tag" 10 (the brand item lacks it), size stock recipes; a bill of
//   S M sold before the share.
//
//   9. after the share, B's till sells the brand item at B's own prices
//      (M 950 through the item override, L 1080, gift 30), GST 5% inside, and
//      deducts B's size stock; A's sells at A's;
//   2. the dropped "Name tag" is in the review;
//   5. an open order at A with an X line, sent to the kitchen after the
//      share, deducts A's M stock;
//   7. A's "Extra pocket" on the brand item still deducts thread;
//  10. B's pre-share bill is found by the variant's barcode;
//   4. match onto a brand item B had overridden (700, hidden): B's own price
//      and the item shows again.
//
// Opt-in, and it refuses any database but pos_test:
//
//   DATABASE_URL=<pos_test url> pnpm --filter api exec jest \
//     --config ./test/jest-e2e.json test/catalog-share-money.e2e-spec.ts --forceExit
import { Logger } from '@nestjs/common';
import { randomUUID } from 'crypto';
import { PrismaService } from 'src/modules/prisma/prisma.service';
import { orderQuotaHintOf, resolveEntitlement } from 'src/lib/billing';
import type { MenuData, MenuItem } from 'src/modules/menu/interfaces';
import {
  BrandCatalogRepository,
  CatalogAdoptRepository,
  CatalogReader,
  CatalogRepository,
} from 'src/modules/catalog';
import { FranchiseService } from 'src/modules/franchise/franchise.service';
import { BrandCatalogService } from 'src/modules/franchise/brand-catalog.service';
import { BrandShareService } from 'src/modules/franchise/brand-share.service';
import { MenuService } from 'src/modules/menu/menu.service';
import { OrderConsumptionService } from 'src/modules/inventory/order-consumption.service';
import { ReturnsLookupService } from 'src/modules/returns/returns-lookup.service';
import { goldenServices, type GoldenServices } from './helpers/golden-services';
import { purgeBusinesses } from './helpers/golden-cleanup';
import { coverFranchises } from './helpers/franchise-coverage';
import { deleteTestFranchiseAuditRows } from './helpers/audit-maintenance';

const url = process.env.DATABASE_URL ?? '';
const enabled = /\/pos_test(\?|$)/.test(url);
const d = enabled ? describe : describe.skip;

type Line = Record<string, unknown>;
type Sale = { pricing: unknown; items: unknown };

d('ML-5 share: real till, stock, offline and returns paths on pos_test', () => {
  jest.setTimeout(300_000);
  let prisma: PrismaService;
  let s: GoldenServices;
  let repo: CatalogRepository;
  let brand: BrandCatalogService;
  let share: BrandShareService;
  const run = randomUUID().slice(0, 8);
  const owner = randomUUID();
  const brandF = randomUUID();
  const storeA = randomUUID();
  const storeB = randomUUID();
  const code = (c: string) => `${c}-${run}`.toUpperCase();
  const barcodeM = `29${String(Date.now()).slice(-10)}7`;
  const stock = {
    am: randomUUID(),
    al: randomUUID(),
    bm: randomUUID(),
    bl: randomUUID(),
    thread: randomUUID(),
  };
  const caller = { franchiseId: brandF, userId: owner };
  let x: MenuItem;
  let sItem: MenuItem;
  let y: MenuItem;
  let openOrder = '';
  let preShareBill = '';
  let reviewDropped: string[] = [];
  const quota: Record<
    string,
    Awaited<ReturnType<typeof orderQuotaHintOf>>
  > = {};

  const business = (id: string) =>
    prisma.business.create({
      data: {
        id,
        name: `ML5 money ${id.slice(0, 4)} ${run}`,
        slug: `ml5m-${id.slice(0, 8)}-${run}`,
        type: 'clothing',
        timezone: 'Asia/Kolkata',
        currency: 'INR',
        ownerId: owner,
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
            pricesIncludeTax: true,
          },
          inventory: { deductFromSales: true },
        },
        franchiseId: brandF,
        franchiseRelation: 'company',
        hqAccess: 'manager',
        franchiseJoinedAt: new Date(),
      },
    });

  const stockItem = (id: string, businessId: string, sku: string, qty = 10) =>
    prisma.inventoryItem.create({
      data: {
        id,
        businessId,
        name: `Stock ${sku}`,
        sku,
        category: 'Retail',
        kind: 'retail',
        currentStock: qty,
        minimumStock: 0,
        unit: 'pc',
        costPerUnit: 400,
        totalValue: qty * 400,
        baseUnit: 'pc',
        displayUnit: 'piece',
        stockBase: qty,
        avgCostBase: 400,
      },
    });
  const recipe = async (
    businessId: string,
    link: { menuItemId: string | null; optionId: string; stockId: string },
  ) => {
    const r = await prisma.recipe.create({
      data: {
        businessId,
        ownerType: 'catalog_option',
        menuItemId: link.menuItemId,
        optionId: link.optionId,
        mode: link.menuItemId ? 'replace' : 'add',
      },
    });
    await prisma.recipeLine.create({
      data: {
        businessId,
        recipeId: r.id,
        inventoryItemId: link.stockId,
        qty: 1,
        unit: 'pc',
        qtyBase: 1,
      },
    });
  };
  const onHand = async (id: string) =>
    Number(
      (await prisma.inventoryItem.findUniqueOrThrow({ where: { id } }))
        .stockBase,
    );

  /** One own item (with its library groups) through the CAT-3 writer. */
  const seed = async (
    businessId: string,
    item: Partial<MenuItem>,
    groups: MenuData['modifierGroups'] = [],
  ): Promise<MenuItem> => {
    const now = new Date().toISOString();
    const id = randomUUID();
    const out = await repo.write(businessId, (draft: MenuData) => {
      const cat = {
        id: randomUUID(),
        name: 'Kurtas',
        sortOrder: 1,
        isActive: true,
        requiresKitchen: false,
        createdAt: now,
        updatedAt: now,
      };
      draft.categories.push(cat);
      draft.modifierGroups.push(...groups);
      draft.items.push({
        id,
        name: 'Cotton kurta',
        categoryId: cat.id,
        price: 1000,
        isAvailable: true,
        sortOrder: 1,
        taxCode: '6211',
        customTaxRate: 5,
        createdAt: now,
        updatedAt: now,
        ...item,
      } as MenuItem);
      return id;
    });
    return out.menu.items.find((i) => i.id === id) as MenuItem;
  };

  /** A counter sale through the real OrderService (server reprice, GST, stock). */
  const sell = async (businessId: string, lines: Line[], total: number) => {
    const res = (await s.orders.createOrder(
      businessId,
      owner,
      'Owner',
      {
        orderType: 'counter',
        idempotencyKey: `ml5m-${randomUUID().slice(0, 8)}`,
        items: lines,
        settle: { payments: [{ method: 'upi', amount: total }] },
      } as never,
      { actorRole: 'restaurant_owner', quota: quota[businessId] },
    )) as { order: { id: string } };
    return prisma.order.findFirstOrThrow({
      where: { id: res.order.id, businessId },
    }) as Promise<Sale & { id: string }>;
  };

  beforeAll(async () => {
    Logger.overrideLogger(['error']);
    prisma = new PrismaService();
    await prisma.$connect();
    s = goldenServices(prisma);
    repo = new CatalogRepository(prisma);
    const brandRepo = new BrandCatalogRepository(prisma, repo);
    const emitter = { emit: () => true };
    const menu = new MenuService(
      prisma,
      {} as never,
      { saveLegacyIngredients: () => Promise.resolve(undefined) } as never,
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
    );
    share = new BrandShareService(
      franchises,
      prisma,
      brandRepo,
      repo,
      new CatalogAdoptRepository(repo),
      s.stock,
      emitter as never,
    );

    await prisma.user.create({
      data: { id: owner, email: `ml5m-${run}@example.test`, name: 'Vikram' },
    });
    await prisma.franchise.create({
      data: {
        id: brandF,
        name: `Mehta ${run}`,
        slug: `ml5m-${run}`,
        ownerId: owner,
      },
    });
    await prisma.franchiseUser.create({
      data: { franchiseId: brandF, userId: owner, role: 'franchise_owner' },
    });
    for (const b of [storeA, storeB]) {
      await business(b);
      await prisma.businessUser.create({
        data: { businessId: b, userId: owner, role: 'restaurant_owner' },
      });
    }
    await coverFranchises(prisma, [brandF]);
    for (const b of [storeA, storeB]) {
      const now = new Date();
      quota[b] = orderQuotaHintOf(
        await resolveEntitlement(prisma, b, now),
        now,
      );
    }

    const sizes = {
      variantAxes: [{ key: 'size', label: 'Size' }],
    };
    const pocket = randomUUID();
    const nowIso = new Date().toISOString();
    x = await seed(
      storeA,
      {
        ...sizes,
        variants: [
          {
            id: randomUUID(),
            values: { size: 'M' },
            sku: code('KM'),
            barcode: barcodeM,
            barcodeFormat: 'ean13',
            sortOrder: 0,
          },
          {
            id: randomUUID(),
            values: { size: 'L' },
            sku: code('KL'),
            price: 1100,
            sortOrder: 1,
          },
        ],
        modifiers: {
          addOns: [
            { id: randomUUID(), name: 'Gift wrap', price: 50, sortOrder: 0 },
          ],
        },
        modifierGroupIds: [`g-${run}`],
      },
      [
        {
          id: `g-${run}`,
          name: 'Extras',
          required: false,
          multiSelect: true,
          options: [
            { id: pocket, name: 'Extra pocket', price: 30, sortOrder: 0 },
          ],
          sortOrder: 1,
          createdAt: nowIso,
          updatedAt: nowIso,
        },
      ],
    );
    sItem = await seed(storeB, {
      ...sizes,
      price: 950,
      variants: [
        {
          id: randomUUID(),
          values: { size: 'M' },
          sku: code('KM'),
          barcode: barcodeM,
          barcodeFormat: 'ean13',
          sortOrder: 0,
        },
        {
          id: randomUUID(),
          values: { size: 'L' },
          sku: code('KL'),
          price: 1080,
          sortOrder: 1,
        },
      ],
      modifiers: {
        addOns: [
          { id: randomUUID(), name: 'Gift wrap', price: 30, sortOrder: 0 },
          { id: randomUUID(), name: 'Name tag', price: 10, sortOrder: 1 },
        ],
      },
    });
    await stockItem(stock.am, storeA, code('KM'));
    await stockItem(stock.al, storeA, code('KL'));
    await stockItem(stock.bm, storeB, code('KM'));
    await stockItem(stock.bl, storeB, code('KL'));
    await stockItem(stock.thread, storeA, code('THREAD'), 100);
    const [xm, xl] = x.variants ?? [];
    const [sm, sl] = sItem.variants ?? [];
    await recipe(storeA, {
      menuItemId: x.id,
      optionId: xm.id,
      stockId: stock.am,
    });
    await recipe(storeA, {
      menuItemId: x.id,
      optionId: xl.id,
      stockId: stock.al,
    });
    await recipe(storeB, {
      menuItemId: sItem.id,
      optionId: sm.id,
      stockId: stock.bm,
    });
    await recipe(storeB, {
      menuItemId: sItem.id,
      optionId: sl.id,
      stockId: stock.bl,
    });
    await recipe(storeA, {
      menuItemId: null,
      optionId: pocket,
      stockId: stock.thread,
    });

    // Before the share: a bill at B (S, M) and an open order at A (X, M).
    preShareBill = (
      await sell(
        storeB,
        [
          {
            menuItemId: sItem.id,
            variantId: sm.id,
            name: 'Cotton kurta',
            quantity: 1,
            basePrice: 950,
          },
        ],
        950,
      )
    ).id;
    openOrder = randomUUID();
    await prisma.order.create({
      data: {
        id: openOrder,
        orderNumber: `ML5-${run}`,
        status: 'pending',
        paymentStatus: 'pending',
        businessId: storeA,
        orderType: 'takeaway',
        customerInfo: {},
        items: [
          {
            id: randomUUID(),
            menuItemId: x.id,
            variantId: xm.id,
            name: 'Cotton kurta',
            quantity: 1,
            unitPrice: 1000,
            totalPrice: 1000,
            status: 'pending',
          },
        ],
        pricing: { subtotal: 1000, total: 1000 },
        timestamps: {},
        currency: 'INR',
      },
    });

    const preview = await share.previewShare(caller, {
      businessId: storeA,
      itemIds: [x.id],
    });
    reviewDropped = preview.links.flatMap((l) => l.optionsDropped);
    expect(preview.summary.openOrders).toBe(1);
    const out = await share.share(caller, {
      businessId: storeA,
      itemIds: [x.id],
      planHash: preview.planHash,
    });
    const brandRead = await brand.get(brandF, owner);
    y = brandRead.menu.items.find(
      (i) => i.id === out.items[0].brandItemId,
    ) as MenuItem;
  });

  afterAll(async () => {
    if (!prisma) return;
    await deleteTestFranchiseAuditRows(prisma, [brandF]);
    await purgeBusinesses(prisma, [storeA, storeB]);
    await prisma.catalog.deleteMany({ where: { franchiseId: brandF } });
    await prisma.franchise.deleteMany({ where: { id: brandF } });
    await prisma.user.deleteMany({ where: { id: owner } });
    await prisma.$disconnect();
  });

  const yVariant = (size: string) =>
    (y.variants ?? []).find((v) => v.values.size === size)!.id;
  const yAddOn = (name: string) =>
    (y.modifiers?.addOns ?? []).find((o) => o.name === name)!;

  it('9 + C1/C2: the sibling’s till sells the brand item at its own prices, GST inside, and deducts its own stock', async () => {
    const bm = await onHand(stock.bm);
    const bl = await onHand(stock.bl);
    const gift = yAddOn('Gift wrap');
    const sale = await sell(
      storeB,
      [
        {
          menuItemId: y.id,
          variantId: yVariant('M'),
          name: 'Cotton kurta',
          quantity: 1,
          basePrice: 950,
          modifiers: { addOns: [{ id: gift.id, name: gift.name, price: 30 }] },
        },
        {
          menuItemId: y.id,
          variantId: yVariant('L'),
          name: 'Cotton kurta',
          quantity: 1,
          basePrice: 1080,
        },
      ],
      950 + 30 + 1080,
    );
    const items = sale.items as Array<{
      totalPrice: number;
      variantId: string;
    }>;
    expect(items.map((l) => l.totalPrice)).toEqual([980, 1080]);
    const pricing = sale.pricing as any;
    expect(pricing).toMatchObject({ total: 2060, taxInclusive: true });
    // 5% GST inside each line's own price (back-calculated, to the paisa).
    const taxed = pricing.taxBreakdown.items.map((t: any) => [
      t.taxRate,
      Math.abs(
        t.taxableValue * 1.05 -
          [980, 1080][pricing.taxBreakdown.items.indexOf(t)],
      ) < 0.02,
    ]);
    expect(taxed).toEqual([
      [5, true],
      [5, true],
    ]);
    expect(await onHand(stock.bm)).toBe(bm - 1);
    expect(await onHand(stock.bl)).toBe(bl - 1);
  });

  it('9: the source’s till sells it at the source’s prices and deducts the source’s stock', async () => {
    const al = await onHand(stock.al);
    const sale = await sell(
      storeA,
      [
        {
          menuItemId: y.id,
          variantId: yVariant('L'),
          name: 'Cotton kurta',
          quantity: 1,
          basePrice: 1100,
        },
      ],
      1100,
    );
    expect((sale.pricing as any).total).toBe(1100);
    expect(await onHand(stock.al)).toBe(al - 1);
  });

  it('2: the option the brand item lacks was in the review', () => {
    expect(reviewDropped).toEqual(['Name tag']);
  });

  it('7 (H3): the source’s library add-on still deducts its stock on the brand item', async () => {
    const thread = await onHand(stock.thread);
    const pocket = (await brand.get(brandF, owner)).menu.modifierGroups
      .find((g) => g.name === 'Extras')!
      .options.find((o) => o.name === 'Extra pocket')!;
    await sell(
      storeA,
      [
        {
          menuItemId: y.id,
          variantId: yVariant('M'),
          name: 'Cotton kurta',
          quantity: 1,
          basePrice: 1000,
          modifiers: {
            addOns: [{ id: pocket.id, name: pocket.name, price: 30 }],
          },
        },
      ],
      1030,
    );
    expect(await onHand(stock.thread)).toBe(thread - 1);
  });

  it('5 (H2): an open order citing the old item, sent to the kitchen after the share, still deducts', async () => {
    const am = await onHand(stock.am);
    await prisma.order.update({
      where: { id: openOrder },
      data: { status: 'preparing' },
    });
    const consumption = new OrderConsumptionService(s.stock);
    await prisma.$transaction((tx) =>
      consumption.reconcile(tx, storeA, openOrder, {
        userId: owner,
        name: 'Owner',
      }),
    );
    expect(await onHand(stock.am)).toBe(am - 1);
  });

  it('10 (M1): the variant’s barcode finds the sibling’s bill from before the share', async () => {
    const found = await new ReturnsLookupService(prisma).findBills(
      storeB,
      { barcode: barcodeM },
      { userId: owner },
    );
    expect(found.bills.map((b) => b.orderId)).toContain(preShareBill);
  });

  it('4 (H1): a match onto a brand item the sibling had overridden keeps its own price and shows it again', async () => {
    const cat = (await brand.get(brandF, owner)).menu.categories[0].id;
    const z = await brand.createItem(
      brandF,
      {
        name: 'Stole',
        price: 500,
        categoryId: cat,
        styleCode: `ST${run}`,
        taxCode: '6214',
      },
      owner,
    );
    const brandCatalogId = (await brand.get(brandF, owner)).catalog.id;
    await prisma.$transaction((tx) =>
      repo.writeOverrideInTx(tx, storeB, {
        catalogId: brandCatalogId,
        targetKind: 'item',
        targetId: z.id,
        price: '700',
        hidden: true,
      }),
    );
    await seed(storeB, {
      name: 'House stole',
      price: 450,
      styleCode: `st${run}`,
      taxCode: '6214',
      variants: [],
    });
    const preview = await share.previewMatch(caller, {});
    expect(preview.links.map((l) => l.brandItemId)).toEqual([z.id]);
    await share.match(caller, { planHash: preview.planHash });
    const sale = await sell(
      storeB,
      [{ menuItemId: z.id, name: 'Stole', quantity: 1, basePrice: 450 }],
      450,
    );
    expect((sale.pricing as any).total).toBe(450);
    const menuB = await s.menu.getMenu(storeB);
    expect(menuB.items.some((i) => i.id === z.id)).toBe(true);
  });
});
