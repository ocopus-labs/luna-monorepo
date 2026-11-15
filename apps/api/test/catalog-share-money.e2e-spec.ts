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
import { createOfflineContext } from 'src/lib/sync/offline-context';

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
  const codes = {
    km: `KM-${run}`.toUpperCase(),
    kl: `KL-${run}`.toUpperCase(),
    thread: `THREAD-${run}`.toUpperCase(),
  };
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
  /** The brand item's ids after the share (its sizes, add-ons). */
  let yIds = { item: '', m: '', l: '', gift: '', pocket: '' };
  const deviceId = randomUUID();
  /** N4: A's catalog revision and a moment before the share (an offline capture). */
  const offlineAt = { revision: 0, capturedAt: new Date() };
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

  const stockItem = ({
    id,
    businessId,
    sku,
    qty = 10,
  }: {
    id: string;
    businessId: string;
    sku: string;
    qty?: number;
  }) =>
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
  const recipe = async (link: {
    businessId: string;
    menuItemId: string | null;
    optionId: string;
    stockId: string;
  }) => {
    const { businessId } = link;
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
  /** Every test stock item's on-hand, by its key in `stock`. */
  const levels = async () => {
    const rows = await prisma.inventoryItem.findMany({
      where: { id: { in: Object.values(stock) } },
      select: { id: true, stockBase: true },
    });
    const of = (id: string) =>
      Number(rows.find((r) => r.id === id)?.stockBase ?? NaN);
    return {
      am: of(stock.am),
      al: of(stock.al),
      bm: of(stock.bm),
      bl: of(stock.bl),
      thread: of(stock.thread),
    };
  };

  /** One own item (with its library groups) through the CAT-3 writer. */
  const seed = async ({
    businessId,
    item,
    groups = [],
  }: {
    businessId: string;
    item: Partial<MenuItem>;
    groups?: MenuData['modifierGroups'];
  }): Promise<MenuItem> => {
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
  const sell = async ({
    businessId,
    lines,
    total,
  }: {
    businessId: string;
    lines: Line[];
    total: number;
  }) => {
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

    await seedStores();
    await seedBeforeShare();
    await seedOffline();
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
    const y = brandRead.menu.items.find(
      (i) => i.id === out.items[0].brandItemId,
    ) as MenuItem;
    yIds = {
      item: y.id,
      m: (y.variants ?? []).find((v) => v.values.size === 'M')!.id,
      l: (y.variants ?? []).find((v) => v.values.size === 'L')!.id,
      gift: (y.modifiers?.addOns ?? []).find((o) => o.name === 'Gift wrap')!.id,
      pocket: brandRead.menu.modifierGroups
        .find((g) => g.name === 'Extras')!
        .options.find((o) => o.name === 'Extra pocket')!.id,
    };
  });

  const SIZES = { variantAxes: [{ key: 'size', label: 'Size' }] };
  const sized = (m: { price?: number }, l: { price?: number }) => [
    {
      id: randomUUID(),
      values: { size: 'M' },
      sku: codes.km,
      barcode: barcodeM,
      barcodeFormat: 'ean13',
      sortOrder: 0,
      ...m,
    },
    {
      id: randomUUID(),
      values: { size: 'L' },
      sku: codes.kl,
      sortOrder: 1,
      ...l,
    },
  ];
  const addOn = (name: string, price: number, sortOrder = 0) => ({
    id: randomUUID(),
    name,
    price,
    sortOrder,
  });

  /** A: X with sizes, a gift wrap and the "Extras" library group; B: S. */
  async function seedStores() {
    const now = new Date().toISOString();
    const pocket = addOn('Extra pocket', 30);
    x = await seed({
      businessId: storeA,
      item: {
        ...SIZES,
        mrp: 1299,
        variants: sized({}, { price: 1100 }),
        modifiers: { addOns: [addOn('Gift wrap', 50)] },
        modifierGroupIds: [`g-${run}`],
      },
      groups: [
        {
          id: `g-${run}`,
          name: 'Extras',
          required: false,
          multiSelect: true,
          options: [pocket],
          sortOrder: 1,
          createdAt: now,
          updatedAt: now,
        },
      ],
    });
    sItem = await seed({
      businessId: storeB,
      item: {
        ...SIZES,
        price: 950,
        variants: sized({}, { price: 1080 }),
        modifiers: {
          addOns: [addOn('Gift wrap', 30), addOn('Name tag', 10, 1)],
        },
      },
    });
    await seedStock(pocket.id);
  }

  /** Stock items, size stock recipes at both stores, the pocket's thread at A. */
  async function seedStock(pocketId: string) {
    const [xm, xl] = x.variants ?? [];
    const [sm, sl] = sItem.variants ?? [];
    const rows = [
      {
        id: stock.am,
        businessId: storeA,
        sku: codes.km,
        item: x.id,
        opt: xm.id,
      },
      {
        id: stock.al,
        businessId: storeA,
        sku: codes.kl,
        item: x.id,
        opt: xl.id,
      },
      {
        id: stock.bm,
        businessId: storeB,
        sku: codes.km,
        item: sItem.id,
        opt: sm.id,
      },
      {
        id: stock.bl,
        businessId: storeB,
        sku: codes.kl,
        item: sItem.id,
        opt: sl.id,
      },
      {
        id: stock.thread,
        businessId: storeA,
        sku: codes.thread,
        item: null,
        opt: pocketId,
      },
    ];
    for (const r of rows) {
      await stockItem({ id: r.id, businessId: r.businessId, sku: r.sku });
      await recipe({
        businessId: r.businessId,
        menuItemId: r.item,
        optionId: r.opt,
        stockId: r.id,
      });
    }
  }

  /** N4: A's shared till, an open drawer, and its revision before the share. */
  async function seedOffline() {
    await prisma.device.create({
      data: {
        id: deviceId,
        businessId: storeA,
        kind: 'shared',
        name: 'Till A',
        platform: 'android',
        publicKey: 'test-key',
        keyAlgorithm: 'p256',
        mode: 'counter',
        registeredBy: owner,
      },
    });
    await prisma.cashDrawerSession.create({
      data: {
        businessId: storeA,
        openedById: owner,
        status: 'open',
        openingAmount: 0,
        openedAt: new Date(Date.now() - 3600_000),
      },
    });
    const head = await prisma.catalogHead.findFirstOrThrow({
      where: { businessId: storeA },
      select: { revision: true },
    });
    offlineAt.revision = head.revision;
    offlineAt.capturedAt = new Date();
  }

  /** Before the share: a bill at B (S, M) and an open order at A (X, M). */
  async function seedBeforeShare() {
    const [sm] = sItem.variants ?? [];
    preShareBill = (
      await sell({
        businessId: storeB,
        lines: [
          {
            menuItemId: sItem.id,
            variantId: sm.id,
            name: 'Cotton kurta',
            quantity: 1,
            basePrice: 950,
          },
        ],
        total: 950,
      })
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
            variantId: (x.variants ?? [])[0].id,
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
  }

  afterAll(async () => {
    if (!prisma) return;
    await deleteTestFranchiseAuditRows(prisma, [brandF]);
    await purgeBusinesses(prisma, [storeA, storeB]);
    await prisma.catalog.deleteMany({ where: { franchiseId: brandF } });
    await prisma.franchise.deleteMany({ where: { id: brandF } });
    await prisma.user.deleteMany({ where: { id: owner } });
    await prisma.$disconnect();
  });

  const line = (variantId: string, basePrice: number, addOns?: Line[]) => ({
    menuItemId: yIds.item,
    variantId,
    name: 'Cotton kurta',
    quantity: 1,
    basePrice,
    ...(addOns && { modifiers: { addOns } }),
  });

  it('9 + C1/C2: the sibling’s till sells the brand item at its own prices, GST inside, and deducts its own stock', async () => {
    const before = await levels();
    const gift = { id: yIds.gift, name: 'Gift wrap', price: 30 };
    const sale = await sell({
      businessId: storeB,
      lines: [line(yIds.m, 950, [gift]), line(yIds.l, 1080)],
      total: 950 + 30 + 1080,
    });
    const items = sale.items as Array<{ totalPrice: number }>;
    expect(items.map((l) => l.totalPrice)).toEqual([980, 1080]);
    const pricing = sale.pricing as any;
    expect(pricing).toMatchObject({ total: 2060, taxInclusive: true });
    // 5% GST inside each line's own price (back-calculated, to the paisa).
    const taxed = pricing.taxBreakdown.items.map((t: any, i: number) => [
      t.taxRate,
      Math.abs(t.taxableValue * 1.05 - [980, 1080][i]) < 0.02,
    ]);
    expect(taxed).toEqual([
      [5, true],
      [5, true],
    ]);
    const after = await levels();
    expect([after.bm, after.bl]).toEqual([before.bm - 1, before.bl - 1]);
  });

  it('9: the source’s till sells it at the source’s prices and deducts the source’s stock', async () => {
    const before = await levels();
    const sale = await sell({
      businessId: storeA,
      lines: [line(yIds.l, 1100)],
      total: 1100,
    });
    expect((sale.pricing as any).total).toBe(1100);
    expect((await levels()).al).toBe(before.al - 1);
  });

  it('2: the option the brand item lacks was in the review', () => {
    expect(reviewDropped).toEqual(['Name tag']);
  });

  it('7 (H3): the source’s library add-on still deducts its stock on the brand item', async () => {
    const before = await levels();
    const pocket = { id: yIds.pocket, name: 'Extra pocket', price: 30 };
    await sell({
      businessId: storeA,
      lines: [line(yIds.m, 1000, [pocket])],
      total: 1030,
    });
    expect((await levels()).thread).toBe(before.thread - 1);
  });

  it('5 (H2): an open order citing the old item, sent to the kitchen after the share, still deducts', async () => {
    const before = await levels();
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
    expect((await levels()).am).toBe(before.am - 1);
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
    const brandRead = await brand.get(brandF, owner);
    const z = await brand.createItem(
      brandF,
      {
        name: 'Stole',
        price: 500,
        categoryId: brandRead.menu.categories[0].id,
        styleCode: `ST${run}`,
        taxCode: '6214',
      },
      owner,
    );
    await prisma.$transaction((tx) =>
      repo.writeOverrideInTx(tx, storeB, {
        catalogId: brandRead.catalog.id,
        targetKind: 'item',
        targetId: z.id,
        price: '700',
        hidden: true,
      }),
    );
    await seed({
      businessId: storeB,
      item: {
        name: 'House stole',
        price: 450,
        styleCode: `st${run}`,
        taxCode: '6214',
        variants: [],
      },
    });
    const preview = await share.previewMatch(caller, {});
    expect(preview.links.map((l) => l.brandItemId)).toEqual([z.id]);
    await share.match(caller, { planHash: preview.planHash });
    const sale = await sell({
      businessId: storeB,
      lines: [{ menuItemId: z.id, name: 'Stole', quantity: 1, basePrice: 450 }],
      total: 450,
    });
    expect((sale.pricing as any).total).toBe(450);
    const menuB = await s.menu.getMenu(storeB);
    expect(menuB.items.some((i) => i.id === z.id)).toBe(true);
  });

  /** N4: an offline sale at A citing X, captured before the share, synced now. */
  const syncOffline = (o: { capturedAt: Date; grantIssuedAt: Date }) => {
    const commandId = randomUUID();
    const orderId = randomUUID();
    const offline = createOfflineContext({
      businessId: storeA,
      commandId,
      kind: 'order.create',
      deviceId,
      seq: 1,
      hash: 'c'.repeat(64),
      prevHash: '',
      capturedAt: o.capturedAt,
      grantId: randomUUID(),
      online: false,
      actor: { userId: owner, name: 'Owner', role: 'restaurant_owner' },
      grant: {
        claims: { limits: { cashPerPeriod: 100_000 } },
        issuedAt: o.grantIssuedAt,
        expiresAt: new Date(Date.now() + 3600_000),
      },
      menuRevision: offlineAt.revision,
      fields: {
        orderId,
        lineIds: [randomUUID()],
        capturedUnitPrices: [1000],
        paymentIds: [randomUUID()],
      },
    } as never);
    const [xm] = x.variants ?? [];
    const run = s.orders.createOrder(
      storeA,
      owner,
      'Owner',
      {
        orderType: 'counter',
        idempotencyKey: commandId,
        items: [
          {
            menuItemId: x.id,
            variantId: xm.id,
            name: 'Cotton kurta',
            quantity: 1,
          },
        ],
        settle: { payments: [{ method: 'cash', amount: 1000 }] },
      } as never,
      { actorRole: 'restaurant_owner', quota: quota[storeA] },
      { offline },
    );
    return { offline, orderId, run };
  };

  /** After the share the brand item moves on (GST 12 %, HSN 6204, MRP 1,399). */
  const brandMovesOn = async (price?: number) => {
    await brand.updateItem(
      brandF,
      yIds.item,
      {
        taxCode: '6204',
        customTaxRate: 12,
        mrp: 1399,
        ...(price !== undefined && { price }),
      } as never,
      owner,
    );
  };

  /** One N4 sale synced; the order's single line and the sale's flags. */
  const syncedLine = async (verified: boolean) => {
    const sale = syncOffline({
      capturedAt: offlineAt.capturedAt,
      // Verified: the device could have held R (grant before the share).
      grantIssuedAt: verified
        ? new Date(offlineAt.capturedAt.getTime() - 3600_000)
        : new Date(),
    });
    await sale.run;
    const order = await prisma.order.findFirstOrThrow({
      where: { id: sale.orderId, businessId: storeA },
    });
    expect(order).toMatchObject({ status: 'completed', paymentStatus: 'paid' });
    const [lineRow] = order.items as Array<Record<string, unknown>>;
    return { lineRow, flags: [...sale.offline.flags] };
  };

  /** Stock follows the line to A's M stock item, exactly once. */
  const deductedOnce = async (
    lineRow: Record<string, unknown>,
    before: Awaited<ReturnType<typeof levels>>,
  ) => {
    expect((await levels()).am).toBe(before.am - 1);
    const moves = await prisma.stockTransaction.count({
      where: {
        businessId: storeA,
        orderLineId: lineRow.id as string,
        kind: 'sale',
      },
    });
    expect(moves).toBe(1);
  };

  it('N4 (round 3), verified: an offline sale citing the old item is booked exactly as captured, flagged item_shared, deducted once', async () => {
    await brandMovesOn();
    const before = await levels();
    const { lineRow, flags } = await syncedLine(true);
    const [xm] = x.variants ?? [];
    // Exactly as captured: X, its size, its price, GST and MRP (not Y's now).
    expect(lineRow).toMatchObject({
      menuItemId: x.id,
      variantId: xm.id,
      totalPrice: 1000,
      taxCode: '6211',
      taxRate: 5,
      mrp: 1299,
    });
    expect(flags).toEqual(['item_shared']);
    // Stock follows X → Y (the alias) to A's M stock item.
    await deductedOnce(lineRow, before);
  });

  it('N4 (round 4, R3-1), unverified: the old book is not trusted; priced as the brand item today, repriced + item_shared, deducted once', async () => {
    await brandMovesOn(1050);
    try {
      // Y as A sells it today (A keeps its own MRP for it).
      const yAtA = (await s.menu.getMenu(storeA)).items.find(
        (i) => i.id === yIds.item,
      );
      const before = await levels();
      const { lineRow, flags } = await syncedLine(false);
      // Not the old book's 1000 / HSN 6211 / 5 %: the brand item today.
      expect(lineRow).toMatchObject({
        menuItemId: yIds.item,
        variantId: yIds.m,
        totalPrice: 1050,
        taxCode: '6204',
        taxRate: 12,
        mrp: Number(yAtA?.mrp),
      });
      expect(flags).toEqual(
        expect.arrayContaining(['item_shared', 'repriced']),
      );
      await deductedOnce(lineRow, before);
    } finally {
      await brandMovesOn(1000);
    }
  });

  /**
   * N1 setup: B already sells the shared "Extra pocket" at 35 (an override),
   * a second brand item (W) uses the same group, and B's own waistcoat
   * (same style code) has its own "Extras" group with the pocket at 25.
   */
  async function seedSharedAddOnCase() {
    const brandRead = await brand.get(brandF, owner);
    const extras = brandRead.menu.modifierGroups.find(
      (g) => g.name === 'Extras',
    )!;
    // B already sells the pocket at 35 (an override of the brand add-on).
    await prisma.$transaction((tx) =>
      repo.writeOverrideInTx(tx, storeB, {
        catalogId: brandRead.catalog.id,
        targetKind: 'option',
        targetId: yIds.pocket,
        price: '35',
      }),
    );
    const w = await brand.createItem(
      brandF,
      {
        name: 'Waistcoat',
        price: 800,
        categoryId: brandRead.menu.categories[0].id,
        styleCode: `WC${run}`,
        modifierGroupIds: [extras.id],
      },
      owner,
    );
    const now = new Date().toISOString();
    await seed({
      businessId: storeB,
      item: {
        name: 'House waistcoat',
        price: 800,
        styleCode: `wc${run}`,
        variants: [],
        modifierGroupIds: [`gb-${run}`],
      },
      groups: [
        {
          id: `gb-${run}`,
          name: 'Extras',
          required: false,
          multiSelect: true,
          options: [addOn('Extra pocket', 25)],
          sortOrder: 1,
          createdAt: now,
          updatedAt: now,
        },
      ],
    });
    return w;
  }

  it('N1: a match never reprices a shared add-on another brand item sells here', async () => {
    const w = await seedSharedAddOnCase();
    const preview = await share.previewMatch(caller, {});
    const link = preview.links.find((l) => l.brandItemId === w.id)!;
    expect(link.libraryChanges).toMatchObject([
      { name: 'Extra pocket', before: '25', after: '35' },
    ]);
    await share.match(caller, { planHash: preview.planHash });
    const pocket = { id: yIds.pocket, name: 'Extra pocket', price: 35 };
    // The other brand item on the group keeps B's 35, and so does the matched one.
    const other = await sell({
      businessId: storeB,
      lines: [line(yIds.m, 950, [pocket])],
      total: 985,
    });
    expect((other.pricing as any).total).toBe(985);
    const matched = await sell({
      businessId: storeB,
      lines: [
        {
          menuItemId: w.id,
          name: 'Waistcoat',
          quantity: 1,
          basePrice: 800,
          modifiers: { addOns: [pocket] },
        },
      ],
      total: 835,
    });
    expect((matched.pricing as any).total).toBe(835);
  });
});
