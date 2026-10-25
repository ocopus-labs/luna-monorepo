// CAT-9 acceptance (foundations plan §3.8 "CAT-9", §3.6, risk R10), against
// a REAL database (pos_test), through the real Menu, Order, Tax and
// inventory services (helpers/golden-services.ts):
//
// 1. Variant set written as rows: the item, axes, variants, values and codes;
//    the price book of the new revision is v2 and carries the variants;
//    `GET menu` stays ≤ 2 statements.
// 2. Old clients: `GET menu` without `x-ocopus-app-version` ≥ 2 serves the
//    variant item unavailable and without variants; the new client sees them.
// 3. The unified lookup (`catalog_codes`): variant barcode, variant SKU and
//    the item's own barcode.
// 4. A stale variant `expectedVersion` is a 409; a code a variant takes from
//    an item is a 409.
// 5. POS order lines reference the variant: price/name from the variant,
//    TAX-1 slab per variant (₹2,400 at 5 %, ₹2,800 at 18 %), a variant-less
//    line refused (`variant_required`), and the stock link (an option recipe
//    keyed by the variant id) deducts 1 pc of that variant's stock.
// 6. Query count of `POST orders` with variant lines (reported).
//
// Opt-in, and it refuses any database but pos_test:
//
//   DATABASE_URL=<pos_test url> pnpm --filter api exec jest \
//     --config ./test/jest-e2e.json test/catalog-variants.e2e-spec.ts --forceExit
import { randomBytes, randomUUID } from 'crypto';

process.env.FIELD_ENCRYPTION_KEY ??= randomBytes(32).toString('hex');
process.env.BLIND_INDEX_KEY ??= randomBytes(32).toString('hex');

import {
  BadRequestException,
  ConflictException,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { PrismaService } from 'src/modules/prisma/prisma.service';
import { recordMenuRevision } from 'src/lib/sync/price-book';
import { MenuController } from 'src/modules/menu/menu.controller';
import { MenuVariantService } from 'src/modules/menu/menu-variant.service';
import {
  BrandCatalogRepository,
  CatalogReader,
  CatalogRepository,
} from 'src/modules/catalog';
import { AuditLogService } from 'src/lib/common';
import { orderQuotaHintOf, resolveEntitlement } from 'src/lib/billing';
import { seedCatalogFromBlob } from './helpers/seed-catalog';
import { ReturnsService } from 'src/modules/returns/returns.service';
import { goldenServices, type GoldenServices } from './helpers/golden-services';
import { countQueries } from './helpers/query-count';
import { purgeBusinesses, rowsLeft } from './helpers/golden-cleanup';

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

const SHOP_MENU = {
  categories: [
    { id: 'c-wear', name: 'Clothing', requiresKitchen: false, isActive: true },
  ],
  items: [
    {
      id: 'm-tee',
      categoryId: 'c-wear',
      name: 'Cotton tee',
      price: 999,
      barcode: '8900000000017',
      taxCode: '61091000',
      customTaxRate: 5,
      isAvailable: true,
    },
    {
      id: 'm-jacket',
      categoryId: 'c-wear',
      name: 'Wool jacket',
      price: 2400,
      taxCode: '6201',
      customTaxRate: 5,
      isAvailable: true,
    },
    {
      id: 'm-socks',
      categoryId: 'c-wear',
      name: 'Socks',
      price: 199,
      taxCode: '6115',
      customTaxRate: 5,
      isAvailable: true,
    },
  ],
  modifierGroups: [],
  groups: [],
};

d('CAT-9 variants on pos_test', () => {
  let prisma: PrismaService;
  let s: GoldenServices;
  let variants: MenuVariantService;
  const run = randomUUID().slice(0, 8);
  const ownerId = randomUUID();
  const businessId = randomUUID();
  const otherId = randomUUID();
  const stockXxlId = randomUUID();
  const counted: Record<string, number> = {};
  let quota: Awaited<ReturnType<typeof orderQuotaHintOf>> = null;
  const owner = { role: 'restaurant_owner' } as never;

  beforeAll(async () => {
    Logger.overrideLogger(['error']);
    prisma = new PrismaService();
    await prisma.$connect();
    s = goldenServices(prisma);
    variants = new MenuVariantService(
      new CatalogRepository(prisma),
      new CatalogReader(prisma),
      new AuditLogService(prisma),
      { emit: () => true } as never,
    );
    await prisma.user.create({
      data: { id: ownerId, email: `cat9-${run}@example.test`, name: 'Owner' },
    });
    await prisma.business.create({
      data: {
        id: businessId,
        name: `Cat9 Shop ${run}`,
        slug: `cat9-${run}`,
        type: 'retail',
        timezone: 'Asia/Kolkata',
        currency: 'INR',
        ownerId,
        address: { country: 'IN', state: 'Maharashtra', city: 'Pune' },
        contact: {},
        businessInfo: {},
        enabledFeatures: ['pos', 'orders', 'menu', 'inventory'],
        settings: {
          businessHours: OPEN_ALL_WEEK,
          tax: {
            enabled: true,
            regime: 'gst_india',
            regionCode: '27',
            defaultTaxRate: 5,
            invoicePrefix: 'INV',
            financialYearStart: 4,
          },
          inventory: { deductFromSales: true },
        },
      },
    });
    await prisma.businessUser.create({
      data: { businessId, userId: ownerId, role: 'restaurant_owner' },
    });
    const menu = await seedCatalogFromBlob(prisma, businessId, SHOP_MENU);
    await recordMenuRevision(prisma, businessId, menu.revision, SHOP_MENU);
    const now = new Date();
    quota = orderQuotaHintOf(
      await resolveEntitlement(prisma, businessId, now),
      now,
    );
  });

  afterAll(async () => {
    if (!prisma) return;
    process.stdout.write(`CAT-9 query counts: ${JSON.stringify(counted)}\n`);
    await purgeBusinesses(prisma, [businessId, otherId]);
    await prisma.user.deleteMany({ where: { id: ownerId } });
    expect(await rowsLeft(prisma, [businessId, otherId])).toEqual({});
    await prisma.$disconnect();
  });

  it('1. a variant set is written as rows; the price book is v2; GET menu ≤ 2 statements', async () => {
    const tee = await variants.setItemVariants(
      businessId,
      'm-tee',
      {
        axes: [
          { key: 'size', label: 'Size' },
          { key: 'colour', label: 'Colour' },
        ],
        variants: [
          {
            values: { size: 'M', colour: 'Navy' },
            sku: `TEE-NV-M-${run}`,
            barcode: '2000000000015',
          },
          { values: { size: 'XL', colour: 'Navy' }, price: 1099 },
        ],
      },
      ownerId,
    );
    expect(tee.variants).toHaveLength(2);
    const jacket = await variants.setItemVariants(
      businessId,
      'm-jacket',
      {
        axes: [{ key: 'size', label: 'Size' }],
        variants: [
          { values: { size: 'M' } },
          { values: { size: 'XXL' }, price: 2800 },
        ],
      },
      ownerId,
    );
    const rows = await prisma.catalogVariant.findMany({
      where: { item: { catalog: { businessId } } },
      select: { itemId: true, price: true, version: true },
    });
    expect(rows).toHaveLength(4);
    const codes = await prisma.catalogCode.findMany({
      where: { catalog: { businessId }, targetKind: 'variant' },
      select: { kind: true, code: true },
    });
    expect(codes.map((c) => c.kind).sort()).toEqual(['barcode', 'sku']);
    const head = await prisma.catalogHead.findUniqueOrThrow({
      where: { businessId },
      select: { revision: true },
    });
    const [book] = await prisma.$queryRaw<
      {
        pricing: {
          v: number;
          items: Array<{ id: string; variants?: unknown[] }>;
        };
      }[]
    >`
      SELECT pricing FROM menu_revisions
       WHERE business_id = ${businessId} AND revision = ${head.revision}`;
    expect(book.pricing.v).toBe(2);
    expect(
      book.pricing.items.find((i) => i.id === 'm-jacket')?.variants,
    ).toHaveLength(2);

    await s.menu.getMenu(businessId); // warm the cache's stamp
    const { result, count } = await countQueries(() =>
      s.menu.getMenu(businessId),
    );
    counted['GET menu (warm)'] = count;
    expect(count).toBeLessThanOrEqual(2);
    expect(result.items.find((i) => i.id === 'm-jacket')?.variants).toEqual(
      jacket.variants,
    );
  });

  it('2. an old client gets variant items unavailable and without variants', async () => {
    const controller = new MenuController(s.menu);
    const req = (v?: string) =>
      ({ headers: v ? { 'x-ocopus-app-version': v } : {} }) as never;
    const old = await controller.getMenu(businessId, owner, req());
    const oldTee = old.items.find((i) => i.id === 'm-tee')!;
    expect(oldTee.isAvailable).toBe(false);
    expect(oldTee).not.toHaveProperty('variants');
    expect(old.items.find((i) => i.id === 'm-socks')?.isAvailable).toBe(true);
    const current = await controller.getMenu(businessId, owner, req('2'));
    expect(current.items.find((i) => i.id === 'm-tee')?.variants).toHaveLength(
      2,
    );
  });

  it('3. one lookup for a variant barcode, a variant SKU and the item barcode', async () => {
    const byBarcode = await variants.lookupCode(businessId, '2000000000015');
    expect(byBarcode.item.id).toBe('m-tee');
    expect(byBarcode.variantId).toBe(
      byBarcode.item.variants!.find((v) => v.values.size === 'M')!.id,
    );
    const bySku = await variants.lookupCode(businessId, `TEE-NV-M-${run}`);
    expect(bySku.variantId).toBe(byBarcode.variantId);
    const own = await variants.lookupCode(businessId, '8900000000017');
    expect(own).toMatchObject({ item: { id: 'm-tee' } });
    expect(own.variantId).toBeUndefined();
    await expect(variants.lookupCode(businessId, 'nothing')).rejects.toThrow();
  });

  it('4. a stale variant version and a clashing code are 409s', async () => {
    const tee = await s.menu.getItemById(businessId, 'm-tee');
    const xl = tee.variants!.find((v) => v.values.size === 'XL')!;
    await variants.updateVariant(
      businessId,
      'm-tee',
      xl.id,
      { price: 1149, expectedVersion: xl.version },
      ownerId,
    );
    await expect(
      variants.updateVariant(
        businessId,
        'm-tee',
        xl.id,
        { price: 1199, expectedVersion: xl.version },
        ownerId,
      ),
    ).rejects.toBeInstanceOf(ConflictException);
    // The item's own barcode can't become a variant's.
    await expect(
      variants.updateVariant(
        businessId,
        'm-tee',
        xl.id,
        { barcode: '8900000000017' },
        ownerId,
      ),
    ).rejects.toBeInstanceOf(ConflictException);
    // Back to its own price of 1099 for the order below.
    await variants.updateVariant(
      businessId,
      'm-tee',
      xl.id,
      { price: 1099 },
      ownerId,
    );
  });

  it('5. order lines reference the variant: price, name, slab per variant, stock per variant', async () => {
    const jacket = await s.menu.getItemById(businessId, 'm-jacket');
    const xxl = jacket.variants!.find((v) => v.values.size === 'XXL')!;
    const m = jacket.variants!.find((v) => v.values.size === 'M')!;
    // The XXL's stock link: 1 pc of its own stock item (an option recipe).
    await prisma.inventoryItem.create({
      data: {
        id: stockXxlId,
        businessId,
        name: 'Wool jacket XXL',
        sku: `JKT-XXL-${run}`,
        category: 'retail',
        currentStock: 5,
        minimumStock: 0,
        unit: 'pc',
        costPerUnit: 1200,
        totalValue: 6000,
        baseUnit: 'pc',
        displayUnit: 'piece',
        stockBase: 5,
        avgCostBase: 1200,
      },
    });
    const recipe = await prisma.recipe.create({
      data: {
        businessId,
        ownerType: 'catalog_option',
        menuItemId: 'm-jacket',
        optionId: xxl.id,
        mode: 'replace',
      },
    });
    await prisma.recipeLine.create({
      data: {
        businessId,
        recipeId: recipe.id,
        inventoryItemId: stockXxlId,
        qty: 1,
        unit: 'pc',
        qtyBase: 1,
      },
    });

    // A variant-less line of a variant item: refused, nothing written.
    await expect(
      s.orders.createOrder(
        businessId,
        ownerId,
        'Owner',
        {
          orderType: 'counter',
          idempotencyKey: `cat9-${run}-bad`,
          items: [
            {
              menuItemId: 'm-jacket',
              name: 'Wool jacket',
              quantity: 1,
              basePrice: 2400,
            },
          ],
        } as never,
        { actorRole: 'restaurant_owner', quota },
      ),
    ).rejects.toBeInstanceOf(BadRequestException);

    const { result: res, count } = await countQueries(() =>
      s.orders.createOrder(
        businessId,
        ownerId,
        'Owner',
        {
          orderType: 'counter',
          idempotencyKey: `cat9-${run}-1`,
          items: [
            {
              menuItemId: 'm-jacket',
              variantId: m.id,
              name: 'Wool jacket',
              quantity: 1,
              basePrice: 2400,
            },
            {
              menuItemId: 'm-jacket',
              variantId: xxl.id,
              name: 'Wool jacket',
              quantity: 1,
              basePrice: 2800,
            },
          ],
        } as never,
        { actorRole: 'restaurant_owner', quota },
      ),
    );
    counted['POST orders (2 variant lines, stock link)'] = count;
    const order = await prisma.order.findUniqueOrThrow({
      where: { id: res.order.id },
      select: { items: true, pricing: true },
    });
    const items = order.items as Array<Record<string, unknown>>;
    expect(items.map((i) => [i.name, i.basePrice, i.variantId])).toEqual([
      ['Wool jacket · M', 2400, m.id],
      ['Wool jacket · XXL', 2800, xxl.id],
    ]);
    expect(items[1].variant).toEqual({ id: xxl.id, label: 'XXL' });
    const tax = (
      order.pricing as { taxBreakdown: { items: Array<{ taxRate: number }> } }
    ).taxBreakdown;
    expect(tax.items.map((t) => t.taxRate)).toEqual([5, 18]);
    const stock = await prisma.inventoryItem.findUniqueOrThrow({
      where: { id: stockXxlId },
      select: { stockBase: true },
    });
    expect(Number(stock.stockBase)).toBe(4);
  });

  it('7. ORD-5 exchange of a variant line: the return line keeps the variant and restocks it; the new variant is paid with the credit', async () => {
    const returns = new ReturnsService(prisma, s.payments);
    await prisma.cashDrawerSession.create({
      data: {
        businessId,
        openedById: ownerId,
        status: 'open',
        openingAmount: 1000,
        openedAt: new Date(Date.now() - 3600_000),
      },
    });
    const jacket = await s.menu.getItemById(businessId, 'm-jacket');
    const xxl = jacket.variants!.find((v) => v.values.size === 'XXL')!;
    const m = jacket.variants!.find((v) => v.values.size === 'M')!;
    const stock = async () =>
      Number(
        (
          await prisma.inventoryItem.findUniqueOrThrow({
            where: { id: stockXxlId },
            select: { stockBase: true },
          })
        ).stockBase,
      );
    const sold = (await s.orders.createOrder(
      businessId,
      ownerId,
      'Owner',
      {
        orderType: 'counter',
        idempotencyKey: `cat9-${run}-x1`,
        items: [
          {
            menuItemId: 'm-jacket',
            variantId: xxl.id,
            name: 'Wool jacket',
            quantity: 1,
            basePrice: 2800,
          },
        ],
        settle: { payments: [{ method: 'cash', amount: 3304 }] },
      } as never,
      { actorRole: 'restaurant_owner', quota },
    )) as unknown as { order: { id: string; items: Array<{ id: string }> } };
    const afterSale = await stock();
    const line = sold.order.items[0];
    const res = await returns.createReturn(
      businessId,
      ownerId,
      {
        orderId: sold.order.id,
        lines: [{ orderLineId: line.id, qty: 1, restock: true }],
        refundMethod: 'exchange_credit',
        idempotencyKey: `cat9-ret-${run}`,
      } as never,
      undefined,
      { role: 'restaurant_owner' },
    );
    expect(await stock()).toBe(afterSale + 1);
    const [returned] = await prisma.salesReturnLine.findMany({
      where: { businessId, orderId: sold.order.id },
      select: { variantId: true, restock: true },
    });
    expect(returned).toEqual({ variantId: xxl.id, restock: true });
    const creditId = (res as { salesReturn: { id: string } }).salesReturn.id;
    // The exchange sale: the M (2,400 + 5 % = 2,520) paid from the 3,304 credit.
    const swap = (await s.orders.createOrder(
      businessId,
      ownerId,
      'Owner',
      {
        orderType: 'counter',
        idempotencyKey: `cat9-${run}-x2`,
        items: [
          {
            menuItemId: 'm-jacket',
            variantId: m.id,
            name: 'Wool jacket',
            quantity: 1,
            basePrice: 2400,
          },
        ],
        settle: {
          payments: [
            { method: 'return_credit', amount: 2520, returnCreditId: creditId },
          ],
        },
      } as never,
      { actorRole: 'restaurant_owner', quota },
    )) as unknown as { order: { id: string } };
    const row = await prisma.order.findUniqueOrThrow({
      where: { id: swap.order.id },
      select: { items: true, paymentStatus: true },
    });
    expect(row.paymentStatus).toBe('paid');
    expect((row.items as Array<{ variantId?: string }>)[0].variantId).toBe(
      m.id,
    );
  });

  it('6. tenant isolation: another business item, variant and code stay out of reach', async () => {
    await prisma.business.create({
      data: {
        id: otherId,
        name: `Cat9 Other ${run}`,
        slug: `cat9-o-${run}`,
        type: 'retail',
        ownerId,
        address: {},
        contact: {},
        businessInfo: {},
        settings: {},
      },
    });
    await seedCatalogFromBlob(prisma, otherId, {
      categories: [{ id: 'o-c', name: 'Other', isActive: true }],
      items: [
        { id: 'o-tee', categoryId: 'o-c', name: 'Other tee', price: 500 },
      ],
      modifierGroups: [],
      groups: [],
    });
    const other = await variants.setItemVariants(
      otherId,
      'o-tee',
      {
        axes: [{ key: 'size', label: 'Size' }],
        variants: [{ values: { size: 'M' }, barcode: `OTHER-${run}` }],
      },
      ownerId,
    );
    const otherVariant = other.variants![0];
    // Business A can't look up B's code, write B's item, or override B's variant.
    await expect(
      variants.lookupCode(businessId, `OTHER-${run}`),
    ).rejects.toThrow(NotFoundException);
    await expect(
      variants.setItemVariants(
        businessId,
        'o-tee',
        {
          axes: [{ key: 'size', label: 'Size' }],
          variants: [{ values: { size: 'L' } }],
        },
        ownerId,
      ),
    ).rejects.toThrow(NotFoundException);
    await expect(
      variants.updateVariant(
        businessId,
        'm-tee',
        otherVariant.id,
        { price: 1 },
        ownerId,
      ),
    ).rejects.toThrow(NotFoundException);
    const brand = new BrandCatalogRepository(
      prisma,
      new CatalogRepository(prisma),
    );
    await expect(
      brand.writeOutletOverride(
        businessId,
        'variant',
        otherVariant.id,
        { price: '1' },
        ownerId,
      ),
    ).rejects.toThrow(NotFoundException);
    // B's variant is untouched.
    const still = await prisma.catalogVariant.findFirstOrThrow({
      where: { id: otherVariant.id },
      select: { price: true },
    });
    expect(still.price).toBeNull();
  });
});
