/* eslint-disable @typescript-eslint/no-unnecessary-type-assertion, @typescript-eslint/no-unsafe-assignment -- real-DB test: narrowing after expects */
// RX-13 acceptance (retail-erp-plan §6 Lane C), against a REAL database
// (pos_test), through the real Menu, Order and inventory services:
//
// 1. The generator writes the colour × size matrix as rows (variants,
//    values, codes in `catalog_codes`), internal EAN-13s with a valid check
//    digit, SKUs from the pattern, the style code on the item; the price
//    book of the new revision carries the variants; `GET menu` ≤ 2.
// 2. `stockLink`: each variant gets its own retail stock item (pc) and a
//    1 pc `replace` recipe in the same transaction; on-hand reads back.
// 3. A generated barcode scans (`catalog/lookup`) to its variant; a sale of
//    it deducts 1 pc of that variant's stock.
// 4. Additive re-run keeps existing variants; a SKU another item uses is a
//    409 `VARIANT_GEN_CODE_CLASH` and nothing is written; price > MRP 400.
// 5. Item SKU / style code are writable through the item API (RX-19 reads).
// 6. Tenant isolation: another business can't generate on or read this item.
// 7. Perf at 3k variants (15 styles × 200, stock-linked): generate time per
//    style, GET menu cold/warm time and statements, POST orders with a
//    variant line (statements, time). Reported, with loose ceilings.
//
// Opt-in, and it refuses any database but pos_test:
//
//   DATABASE_URL=<pos_test url> pnpm --filter api exec jest \
//     --config ./test/jest-e2e.json test/catalog-variants-generate.e2e-spec.ts --forceExit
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
import { MenuVariantService } from 'src/modules/menu/menu-variant.service';
import { MenuVariantGenerateService } from 'src/modules/menu/menu-variant-generate.service';
import { validEan13 } from 'src/modules/menu/menu-variants';
import { CatalogReader, CatalogRepository } from 'src/modules/catalog';
import { AuditLogService } from 'src/lib/common';
import { orderQuotaHintOf, resolveEntitlement } from 'src/lib/billing';
import { seedCatalogFromBlob } from './helpers/seed-catalog';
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

const STYLES = 15;
const SHOP_MENU = {
  categories: [
    { id: 'c-wear', name: 'Menswear', requiresKitchen: false, isActive: true },
  ],
  items: [
    {
      id: 'g-jacket',
      categoryId: 'c-wear',
      name: 'Denim jacket',
      price: 2499,
      mrp: 2999,
      taxCode: '6201',
      customTaxRate: 5,
      isAvailable: true,
    },
    {
      id: 'g-old',
      categoryId: 'c-wear',
      name: 'Old jacket',
      price: 999,
      sku: 'OLD24-INDIGO-XL',
      isAvailable: true,
    },
    ...Array.from({ length: STYLES }, (_, s) => ({
      id: `g-style-${s}`,
      categoryId: 'c-wear',
      name: `Style ${s}`,
      price: 999,
      taxCode: '6109',
      customTaxRate: 5,
      isAvailable: true,
    })),
  ],
  modifierGroups: [],
  groups: [],
};

d('RX-13 variant generator on pos_test', () => {
  let prisma: PrismaService;
  let s: GoldenServices;
  let variants: MenuVariantService;
  let gen: MenuVariantGenerateService;
  const run = randomUUID().slice(0, 8);
  const ownerId = randomUUID();
  const businessId = randomUUID();
  const otherId = randomUUID();
  const perf: Record<string, number | string> = {};
  let quota: Awaited<ReturnType<typeof orderQuotaHintOf>> = null;

  const mkBusiness = async (id: string, tag: string) => {
    await prisma.business.create({
      data: {
        id,
        name: `RX13 ${tag} ${run}`,
        slug: `rx13-${tag}-${run}`,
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
      data: { businessId: id, userId: ownerId, role: 'restaurant_owner' },
    });
  };

  beforeAll(async () => {
    Logger.overrideLogger(['error']);
    prisma = new PrismaService();
    await prisma.$connect();
    s = goldenServices(prisma);
    const emitter = { emit: () => true } as never;
    variants = new MenuVariantService(
      new CatalogRepository(prisma),
      new CatalogReader(prisma),
      new AuditLogService(prisma),
      emitter,
    );
    gen = new MenuVariantGenerateService(
      prisma,
      new CatalogRepository(prisma),
      new CatalogReader(prisma),
      s.stock,
      emitter,
    );
    await prisma.user.create({
      data: { id: ownerId, email: `rx13-${run}@example.test`, name: 'Owner' },
    });
    await mkBusiness(businessId, 'shop');
    await mkBusiness(otherId, 'other');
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
    process.stdout.write(`RX-13 perf: ${JSON.stringify(perf)}\n`);
    await purgeBusinesses(prisma, [businessId, otherId]);
    await prisma.user.deleteMany({ where: { id: ownerId } });
    expect(await rowsLeft(prisma, [businessId, otherId])).toEqual({});
    await prisma.$disconnect();
  });

  it('1. the matrix is written as rows with internal EAN-13s, pattern SKUs, the style code; price book v2', async () => {
    const out = await gen.generate(
      businessId,
      'g-jacket',
      {
        axes: [
          { key: 'colour', label: 'Colour', values: ['Indigo', 'Black'] },
          { key: 'size', label: 'Size', values: ['M', 'L', 'XL'] },
        ],
        styleCode: 'DJ-24',
        barcode: 'internal',
        price: 2499,
        mrp: 2999,
      },
      ownerId,
    );
    expect(out.addedIds).toHaveLength(6);
    expect(out.item.styleCode).toBe('DJ-24');
    const vs = out.item.variants!;
    expect(vs.map((v) => v.sku)).toEqual([
      'DJ24-INDIGO-M',
      'DJ24-INDIGO-L',
      'DJ24-INDIGO-XL',
      'DJ24-BLACK-M',
      'DJ24-BLACK-L',
      'DJ24-BLACK-XL',
    ]);
    expect(
      vs.every((v) => /^20\d{11}$/.test(v.barcode!) && validEan13(v.barcode!)),
    ).toBe(true);
    expect(new Set(vs.map((v) => v.barcode)).size).toBe(6);

    const codes = await prisma.catalogCode.findMany({
      where: { catalog: { businessId }, targetKind: 'variant' },
      select: { kind: true },
    });
    expect(codes.filter((c) => c.kind === 'barcode')).toHaveLength(6);
    expect(codes.filter((c) => c.kind === 'sku')).toHaveLength(6);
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
    >`SELECT pricing FROM menu_revisions WHERE business_id = ${businessId} AND revision = ${head.revision}`;
    expect(book.pricing.v).toBe(2);
    expect(
      book.pricing.items.find((i) => i.id === 'g-jacket')?.variants,
    ).toHaveLength(6);

    await s.menu.getMenu(businessId);
    const { count } = await countQueries(() => s.menu.getMenu(businessId));
    expect(count).toBeLessThanOrEqual(2);
  });

  it('2. stockLink gives each variant its own piece-counted stock item and a 1 pc link, atomically', async () => {
    const out = await gen.generate(
      businessId,
      'g-jacket',
      {
        axes: [
          { key: 'colour', label: 'Colour', values: ['Indigo', 'Black'] },
          { key: 'size', label: 'Size', values: ['M', 'L', 'XL'] },
        ],
        barcode: 'internal',
        stockLink: true,
      },
      ownerId,
    );
    expect(out.addedIds).toEqual([]);
    expect(out.stockLinked).toBe(6);
    const recipes = await prisma.recipe.findMany({
      where: {
        businessId,
        ownerType: 'catalog_option',
        menuItemId: 'g-jacket',
      },
      include: { lines: { include: { inventoryItem: true } } },
    });
    expect(recipes).toHaveLength(6);
    for (const r of recipes) {
      expect(r.mode).toBe('replace');
      expect(r.lines).toHaveLength(1);
      expect(Number(r.lines[0].qtyBase)).toBe(1);
      const inv = r.lines[0].inventoryItem;
      expect(inv).toMatchObject({
        kind: 'retail',
        baseUnit: 'pc',
        restockOnReturn: true,
        businessId,
      });
      const v = out.item.variants!.find((x) => x.id === r.optionId)!;
      expect(inv.sku).toBe(v.sku);
      expect(inv.barcode).toBe(v.barcode);
    }
    // Idempotent: nothing left to link.
    const again = await gen.generate(
      businessId,
      'g-jacket',
      {
        axes: [
          { key: 'colour', label: 'Colour', values: ['Indigo'] },
          { key: 'size', label: 'Size', values: ['M'] },
        ],
        barcode: 'none',
        stockLink: true,
      },
      ownerId,
    );
    expect(again.stockLinked).toBe(0);
    const stock = await gen.variantStock(businessId, 'g-jacket');
    expect(stock).toHaveLength(6);
    expect(stock.every((x) => x.onHand === '0.000' && x.unit === 'piece')).toBe(
      true,
    );
  });

  it('3. a generated barcode scans to its variant, and a sale deducts 1 pc of its stock', async () => {
    const item = await s.menu.getItemById(businessId, 'g-jacket');
    const blackL = item.variants!.find(
      (v) => v.values.colour === 'Black' && v.values.size === 'L',
    )!;
    const found = await variants.lookupCode(businessId, blackL.barcode!);
    expect(found.variantId).toBe(blackL.id);
    const stock = (await gen.variantStock(businessId, 'g-jacket')).find(
      (x) => x.variantId === blackL.id,
    )!;
    await prisma.inventoryItem.update({
      where: { id: stock.inventoryItemId },
      data: { stockBase: 10, currentStock: 10 },
    });
    await s.stock.recompute(
      prisma as never,
      businessId,
      { inventoryItemIds: [stock.inventoryItemId] },
      0,
    );
    // Five sales, timed: the small-catalog baseline for test 7.
    const ms: number[] = [];
    for (let k = 0; k < 5; k++) {
      const t0 = performance.now();
      const res = await s.orders.createOrder(
        businessId,
        ownerId,
        'Owner',
        {
          orderType: 'counter',
          idempotencyKey: `rx13-${run}-base-${k}`,
          items: [
            {
              menuItemId: 'g-jacket',
              variantId: blackL.id,
              name: 'Denim jacket',
              quantity: 1,
              basePrice: 2499,
            },
          ],
        } as never,
        { actorRole: 'restaurant_owner', quota },
      );
      ms.push(performance.now() - t0);
      expect(res.order.id).toBeDefined();
    }
    ms.sort((a, b) => a - b);
    perf['POST orders median ms (5 runs, ~10 variants)'] = Math.round(ms[2]);
    const after = await prisma.inventoryItem.findUniqueOrThrow({
      where: { id: stock.inventoryItemId },
      select: { stockBase: true },
    });
    expect(Number(after.stockBase)).toBe(5);
  });

  it('4. a SKU another item uses is a 409 and nothing is written; price above MRP is a 400', async () => {
    const before = await prisma.catalogHead.findUniqueOrThrow({
      where: { businessId },
      select: { revision: true },
    });
    await expect(
      gen.generate(
        businessId,
        'g-jacket',
        {
          axes: [
            { key: 'colour', label: 'Colour', values: ['Indigo', 'Black'] },
            { key: 'size', label: 'Size', values: ['M', 'XXL'] },
          ],
          barcode: 'internal',
          skuPattern: '{style}-{colour}-{size}',
          stockLink: true,
        },
        ownerId,
      ),
    ).resolves.toMatchObject({ addedIds: expect.any(Array) });
    // OLD24-INDIGO-XL is the old jacket's own item SKU.
    await expect(
      gen.generate(
        businessId,
        'g-style-0',
        {
          axes: [
            { key: 'colour', label: 'Colour', values: ['Indigo'] },
            { key: 'size', label: 'Size', values: ['XL', 'S'] },
          ],
          styleCode: 'OLD-24',
          barcode: 'internal',
          stockLink: true,
        },
        ownerId,
      ),
    ).rejects.toMatchObject({ response: { code: 'VARIANT_GEN_CODE_CLASH' } });
    const style0 = await s.menu.getItemById(businessId, 'g-style-0');
    expect(style0.variants ?? []).toHaveLength(0);
    expect(style0.styleCode).toBeUndefined();
    await expect(
      gen.generate(
        businessId,
        'g-style-0',
        {
          axes: [{ key: 'size', label: 'Size', values: ['S'] }],
          styleCode: 'X',
          barcode: 'none',
          price: 1500,
          mrp: 1200,
        },
        ownerId,
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
    const head = await prisma.catalogHead.findUniqueOrThrow({
      where: { businessId },
      select: { revision: true },
    });
    // Only the successful additive call moved the revision.
    expect(head.revision).toBe(before.revision + 1);
  });

  it('5. item SKU and style code are writable through the item API; a taken SKU is a 409', async () => {
    const updated = await s.menu.updateItem(
      businessId,
      'g-style-1',
      { sku: ` ST1-${run} `, styleCode: 'ST-1' } as never,
      ownerId,
    );
    expect(updated).toMatchObject({ sku: `ST1-${run}`, styleCode: 'ST-1' });
    const found = await variants.lookupCode(businessId, `ST1-${run}`);
    expect(found.item.id).toBe('g-style-1');
    await expect(
      s.menu.updateItem(
        businessId,
        'g-style-2',
        { sku: 'DJ24-BLACK-M' } as never,
        ownerId,
      ),
    ).rejects.toBeInstanceOf(ConflictException);
    const cleared = await s.menu.updateItem(
      businessId,
      'g-style-1',
      { styleCode: '' } as never,
      ownerId,
    );
    expect(cleared.styleCode).toBeUndefined();
  });

  it('6. another business can’t generate on or read this item', async () => {
    await expect(
      gen.generate(
        otherId,
        'g-jacket',
        {
          axes: [{ key: 'size', label: 'Size', values: ['S'] }],
          barcode: 'none',
        },
        ownerId,
      ),
    ).rejects.toBeInstanceOf(NotFoundException);
    await expect(gen.variantStock(otherId, 'g-jacket')).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });

  it('7. perf at 3k variants: generate per style, GET menu, POST orders (reported)', async () => {
    const colours = Array.from({ length: 20 }, (_, i) => `Col${i}`);
    const sizes = Array.from({ length: 10 }, (_, i) => `Sz${i}`);
    const times: number[] = [];
    for (let i = 0; i < STYLES; i++) {
      const t0 = performance.now();
      const out = await gen.generate(
        businessId,
        `g-style-${i}`,
        {
          axes: [
            { key: 'colour', label: 'Colour', values: colours },
            { key: 'size', label: 'Size', values: sizes },
          ],
          styleCode: `PF${i}-${run}`,
          barcode: 'internal',
          stockLink: true,
        },
        ownerId,
      );
      times.push(performance.now() - t0);
      expect(out.item.variants).toHaveLength(200);
    }
    const total = await prisma.catalogVariant.count({
      where: { item: { catalog: { businessId } } },
    });
    perf.variants = total;
    expect(total).toBeGreaterThanOrEqual(3000);
    const sorted = [...times].sort((a, b) => a - b);
    perf['generate 200 + stock (first) ms'] = Math.round(times[0]);
    perf['generate 200 + stock (median) ms'] = Math.round(
      sorted[Math.floor(sorted.length / 2)],
    );
    perf['generate 200 + stock (last, ~3k in catalog) ms'] = Math.round(
      times[times.length - 1],
    );

    const { count: genCount } = await countQueries(() =>
      gen.generate(
        businessId,
        'g-style-0',
        {
          axes: [
            { key: 'colour', label: 'Colour', values: ['Col0'] },
            { key: 'size', label: 'Size', values: ['Sz0'] },
          ],
          barcode: 'none',
          stockLink: true,
        },
        ownerId,
      ),
    );
    perf['generate no-op statements'] = genCount;

    const reader = new CatalogReader(prisma);
    let t0 = performance.now();
    await reader.menu(businessId);
    perf['GET menu cold (fresh reader) ms'] = Math.round(
      performance.now() - t0,
    );
    await s.menu.getMenu(businessId);
    t0 = performance.now();
    const { result: menu, count } = await countQueries(() =>
      s.menu.getMenu(businessId),
    );
    perf['GET menu warm ms'] = Math.round(performance.now() - t0);
    perf['GET menu warm statements'] = count;
    expect(count).toBeLessThanOrEqual(2);
    perf['menu JSON KB'] = Math.round(JSON.stringify(menu).length / 1024);

    const style = await s.menu.getItemById(businessId, 'g-style-7');
    const v = style.variants![123];
    const stock = (await gen.variantStock(businessId, 'g-style-7')).find(
      (x) => x.variantId === v.id,
    )!;
    await prisma.inventoryItem.update({
      where: { id: stock.inventoryItemId },
      data: { stockBase: 10, currentStock: 10 },
    });
    await s.stock.recompute(
      prisma as never,
      businessId,
      { inventoryItemIds: [stock.inventoryItemId] },
      0,
    );
    const ms: number[] = [];
    let statements = 0;
    for (let k = 0; k < 5; k++) {
      t0 = performance.now();
      const { count: c } = await countQueries(() =>
        s.orders.createOrder(
          businessId,
          ownerId,
          'Owner',
          {
            orderType: 'counter',
            idempotencyKey: `rx13-${run}-perf-${k}`,
            items: [
              {
                menuItemId: 'g-style-7',
                variantId: v.id,
                name: 'Style 7',
                quantity: 1,
                basePrice: 999,
              },
            ],
          } as never,
          { actorRole: 'restaurant_owner', quota },
        ),
      );
      ms.push(performance.now() - t0);
      statements = c;
    }
    ms.sort((a, b) => a - b);
    perf['POST orders 1 variant line + stock statements'] = statements;
    perf['POST orders median ms (5 runs, 3k variants)'] = Math.round(ms[2]);
    perf['POST orders max ms'] = Math.round(ms[4]);
    // Loose ceilings: a regression guard, not a benchmark.
    expect(times[times.length - 1]).toBeLessThan(20_000);
  }, 600_000);
});
