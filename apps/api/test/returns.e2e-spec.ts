/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-argument -- service results are read loosely in this golden net */
// ORD-4 golden net: line returns with server-computed amounts, against a REAL
// database (pos_test), through the real Order, Payment, Tax, CashDrawer and
// inventory services (helpers/golden-services.ts) plus the returns service
// wired to the payment service's RETURN_REFUNDS port, as in the app.
//
// 1. Lookup by invoice number, tenant-scoped; the returnable view.
// 2. Partial quantity: 1 of 3 shirts, valued from the stored pricing, refunded
//    to the payment holding most, a credit note, the unit back in stock, the
//    cash out of the drawer.
// 3. Multiple payments: the rest of the bill over UPI then cash (largest
//    first), one credit note per payment, the order fully refunded.
// 4. Concurrent over-return: two returns of the same units race; exactly one
//    wins, the cap holds.
// 5. FY boundary: a March invoice returned now takes a credit note of the
//    current FY's series.
// 6. Credit-note series: consecutive across returns and plain refunds, apart
//    from the invoice series.
// 7. The legacy refund body: recomputed (rounded), over-refund refused.
// 8. sales_daily parity: the rollup of today equals the live figures.
// 9. Tenant isolation.
// 10. Query counts of POST returns (reported).
//
// Opt-in, and it refuses any database but pos_test:
//
//   DATABASE_URL=<pos_test url> pnpm --filter api exec jest \
//     --config ./test/jest-e2e.json test/returns.e2e-spec.ts
import { randomBytes, randomUUID } from 'crypto';

process.env.FIELD_ENCRYPTION_KEY ??= randomBytes(32).toString('hex');
process.env.BLIND_INDEX_KEY ??= randomBytes(32).toString('hex');

import { PrismaService } from 'src/modules/prisma/prisma.service';
import { recordMenuRevision } from 'src/lib/sync/price-book';
import { orderQuotaHintOf, resolveEntitlement } from 'src/lib/billing';
import {
  businessDayWindow,
  recomputeSalesDay,
  salesFigures,
} from 'src/lib/reporting';
import { ReturnsService } from 'src/modules/returns/returns.service';
import { seedCatalogFromBlob } from './helpers/seed-catalog';
import { goldenServices, type GoldenServices } from './helpers/golden-services';
import { countQueries, describeStatements } from './helpers/query-count';
import { purgeBusinesses, rowsLeft } from './helpers/golden-cleanup';

const url = process.env.DATABASE_URL ?? '';
const enabled = /\/pos_test(\?|$)/.test(url);
const d = enabled ? describe : describe.skip;

const TZ = 'Asia/Kolkata';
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

const MENU = {
  categories: [
    { id: 'c-wear', name: 'Wear', requiresKitchen: false, isActive: true },
  ],
  items: [
    {
      id: 'm-shirt',
      categoryId: 'c-wear',
      name: 'Shirt',
      price: 1000,
      isAvailable: true,
    },
    {
      id: 'm-cap',
      categoryId: 'c-wear',
      name: 'Cap',
      price: 500,
      isAvailable: true,
    },
  ],
  modifierGroups: [],
  groups: [],
};

const today = () =>
  new Intl.DateTimeFormat('en-CA', { timeZone: TZ }).format(new Date());

d('ORD-4 returns on pos_test', () => {
  let prisma: PrismaService;
  let s: GoldenServices;
  let returns: ReturnsService;
  const run = randomUUID().slice(0, 8);
  const ownerId = randomUUID();
  const businessId = randomUUID();
  const otherBusinessId = randomUUID();
  const drawerId = randomUUID();
  const shirtStockId = randomUUID();
  let quota: Awaited<ReturnType<typeof orderQuotaHintOf>> = null;
  const counted: Record<string, number> = {};

  beforeAll(async () => {
    prisma = new PrismaService();
    await prisma.$connect();
    s = goldenServices(prisma);
    returns = new ReturnsService(prisma, s.payments);
    await prisma.user.create({
      data: { id: ownerId, email: `ord4-${run}@example.test`, name: 'Owner' },
    });
    for (const [id, slug] of [
      [businessId, `ord4-${run}`],
      [otherBusinessId, `ord4-other-${run}`],
    ]) {
      await prisma.business.create({
        data: {
          id,
          name: `ORD-4 ${slug}`,
          slug,
          type: 'cafe',
          timezone: TZ,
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
    }
    const menu = await seedCatalogFromBlob(prisma, businessId, MENU);
    await recordMenuRevision(prisma, businessId, menu.revision, MENU);
    await prisma.inventoryItem.create({
      data: {
        id: shirtStockId,
        businessId,
        name: 'Shirt (stock)',
        sku: `SHIRT-${run}`,
        category: 'apparel',
        currentStock: 50,
        minimumStock: 0,
        unit: 'pc',
        costPerUnit: 400,
        totalValue: 20000,
        baseUnit: 'pc',
        displayUnit: 'pc',
        stockBase: 50,
        avgCostBase: 400,
      },
    });
    const recipe = await prisma.recipe.create({
      data: { businessId, ownerType: 'catalog_item', menuItemId: 'm-shirt' },
    });
    await prisma.recipeLine.create({
      data: {
        businessId,
        recipeId: recipe.id,
        inventoryItemId: shirtStockId,
        qty: 1,
        unit: 'pc',
        qtyBase: 1,
      },
    });
    await prisma.cashDrawerSession.create({
      data: {
        id: drawerId,
        businessId,
        openedById: ownerId,
        status: 'open',
        openingAmount: 5000,
        openedAt: new Date(Date.now() - 3600_000),
      },
    });
    const now = new Date();
    quota = orderQuotaHintOf(
      await resolveEntitlement(prisma, businessId, now),
      now,
    );
  });

  afterAll(async () => {
    if (!prisma) return;
    process.stdout.write(`ORD-4 query counts: ${JSON.stringify(counted)}\n`);
    await purgeBusinesses(prisma, [businessId, otherBusinessId]);
    await prisma.user.deleteMany({ where: { id: ownerId } });
    expect(await rowsLeft(prisma, [businessId, otherBusinessId])).toEqual({});
    await prisma.$disconnect();
  });

  /** An instant counter sale (ORD-3): paid, invoiced, completed. */
  const sell = async (
    items: Array<{
      menuItemId: string;
      name: string;
      quantity: number;
      basePrice: number;
    }>,
    payments: Array<Record<string, unknown>>,
  ) => {
    const res = (await s.orders.createOrder(
      businessId,
      ownerId,
      'Owner',
      {
        orderType: 'counter',
        idempotencyKey: `ord4-${run}-${randomUUID().slice(0, 8)}`,
        items,
        settle: { payments },
      } as never,
      { actorRole: 'restaurant_owner', quota },
    )) as any;
    return prisma.order.findFirstOrThrow({
      where: { id: res.order.id, businessId },
    });
  };
  const SHIRT = {
    menuItemId: 'm-shirt',
    name: 'Shirt',
    quantity: 3,
    basePrice: 1000,
  };
  const CAP = { menuItemId: 'm-cap', name: 'Cap', quantity: 1, basePrice: 500 };
  const lineId = (order: { items: unknown }, menuItemId: string) =>
    (order.items as Array<{ id: string; menuItemId: string }>).find(
      (l) => l.menuItemId === menuItemId,
    ).id;
  const shirtStock = async () =>
    Number(
      (
        await prisma.inventoryItem.findUniqueOrThrow({
          where: { id: shirtStockId },
          select: { stockBase: true },
        })
      ).stockBase,
    );
  const cnCounter = async () =>
    prisma.gstNoteCounter.findMany({
      where: { businessId },
      select: { financialYear: true, lastNumber: true },
    });
  const ret = (
    orderId: string,
    lines: Array<{ orderLineId: string; qty: number; restock?: boolean }>,
    extra: Record<string, unknown> = {},
  ) =>
    returns.createReturn(
      businessId,
      ownerId,
      {
        orderId,
        lines,
        idempotencyKey: `ord4-ret-${randomUUID()}`,
        ...extra,
      },
      undefined,
      { role: 'restaurant_owner' },
    );

  let billA: Awaited<ReturnType<typeof sell>>;
  const creditNotes: string[] = [];

  it('1. finds a bill by its invoice number (this business only) and values what can come back', async () => {
    // 3 shirts + 1 cap = 3500 + 5 % GST = 3675: cash 2000, UPI 1675.
    billA = await sell(
      [SHIRT, CAP],
      [
        { method: 'cash', amount: 2000 },
        { method: 'upi', amount: 1675 },
      ],
    );
    expect(Number((billA.pricing as any).total)).toBe(3675);
    expect(billA.invoiceNumber).toMatch(/^INV\d{4}\/\d{6}$/);

    // `GET …/orders/by-invoice`: the lookup, then the order detail.
    const foundId = await returns.orderIdByInvoice(
      businessId,
      billA.invoiceNumber,
    );
    expect(foundId).toBe(billA.id);
    const found = await s.orders.getOrderById(businessId, foundId);
    expect(found.order.invoiceNumber).toBe(billA.invoiceNumber);
    await expect(
      returns.orderIdByInvoice(otherBusinessId, billA.invoiceNumber),
    ).rejects.toMatchObject({ status: 404 });

    const view = await returns.getReturnable(businessId, billA.id);
    expect(view).toMatchObject({ returnable: true, refundable: 3675 });
    expect(
      view.lines.map((l) => [
        l.name,
        l.quantity,
        l.returnableQty,
        l.totalValue,
      ]),
    ).toEqual([
      ['Shirt', 3, 3, 3150],
      ['Cap', 1, 1, 525],
    ]);
  });

  it('2. partial quantity: 1 of 3 shirts is worth 1050, refunded to the payment holding most, back in stock', async () => {
    const stockBefore = await shirtStock();
    const { result: res, count } = await countQueries(() =>
      ret(billA.id, [
        { orderLineId: lineId(billA, 'm-shirt'), qty: 1, restock: true },
      ]),
    );
    counted['POST returns (1 line, 1 cash payment, restock)'] = count;
    expect(res.salesReturn).toMatchObject({
      taxableValue: '1000.00',
      taxValue: '50.00',
      totalValue: '1050.00',
    });
    expect(res.salesReturn.refunds).toHaveLength(1);
    const [refund] = res.salesReturn.refunds;
    expect(refund).toMatchObject({ amount: 1050, method: 'cash' });
    expect(refund.creditNoteNumber).toMatch(/^INV\d{4}\/C000001$/);
    creditNotes.push(refund.creditNoteNumber);
    expect(res.orderPaymentStatus).toBe('partially_refunded');
    expect(res.drawerRecorded).toBe(true);
    expect(await shirtStock()).toBe(stockBefore + 1);
    const drawer = await prisma.cashDrawerSession.findUniqueOrThrow({
      where: { id: drawerId },
    });
    expect(drawer.cashOut).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ type: 'refund', amount: 1050 }),
      ]),
    );
    // A bill with a return can't be reopened (and then re-priced).
    await expect(
      s.orders.recallOrder(
        businessId,
        billA.id,
        ownerId,
        { source: 'orders' },
        {
          role: 'restaurant_owner',
          userId: ownerId,
        },
      ),
    ).rejects.toMatchObject({
      response: { code: 'ORDER_RECALL_NOT_ALLOWED' },
    });
    const row = await prisma.refund.findFirstOrThrow({
      where: { id: refund.refundId, businessId },
    });
    expect(Number(row.creditNoteAmount)).toBe(1050);
  });

  // CH-FX1: QA-F1 RCP-5 (#368) made a return ONE GST credit note on its
  // first refund (CGST s.34 / Rule 53); this suite still expected one per
  // refund. Updated: [C000002, null] here, and the series below shifts by one.
  it('3. multiple payments: the rest goes back over UPI then cash (largest holding first), one credit note for the return', async () => {
    const res = await ret(billA.id, [
      { orderLineId: lineId(billA, 'm-shirt'), qty: 2 },
      { orderLineId: lineId(billA, 'm-cap'), qty: 1 },
    ]);
    // 2 shirts 2100 + cap 525 = 2625; UPI holds 1675, cash 950.
    expect(res.salesReturn.totalValue).toBe('2625.00');
    expect(res.salesReturn.refunds.map((r) => [r.method, r.amount])).toEqual([
      ['upi', 1675],
      ['cash', 950],
    ]);
    const numbers = res.salesReturn.refunds.map((r) => r.creditNoteNumber);
    expect(numbers).toEqual([expect.stringMatching(/\/C000002$/), null]);
    creditNotes.push(numbers[0]);
    expect(res.orderPaymentStatus).toBe('refunded');
    // B1: the one credit note carries the returned lines' own taxable value
    // and tax, the whole return exactly (the cash refund carries none).
    const notes = await prisma.refund.findMany({
      where: {
        businessId,
        id: { in: res.salesReturn.refunds.map((r) => r.refundId) },
      },
    });
    const sum = (k: 'creditNoteTaxable' | 'creditNoteTax') =>
      Math.round(notes.reduce((s, n) => s + Number(n[k]), 0) * 100) / 100;
    expect(sum('creditNoteTaxable')).toBe(2500);
    expect(sum('creditNoteTax')).toBe(125);
    // Nothing left: the bill can't take another return.
    await expect(
      ret(billA.id, [{ orderLineId: lineId(billA, 'm-cap'), qty: 1 }]),
    ).rejects.toMatchObject({
      response: { code: 'RETURN_ORDER_NOT_RETURNABLE' },
    });
    const view = await returns.getReturnable(businessId, billA.id);
    expect(view.lines.every((l) => l.returnableQty === 0)).toBe(true);
  });

  it('4. concurrent over-return: two returns of the same units race, exactly one wins', async () => {
    const bill = await sell(
      [{ ...SHIRT, quantity: 2 }, CAP],
      [{ method: 'cash', amount: 2625 }],
    );
    const shirt = lineId(bill, 'm-shirt');
    const outcomes = await Promise.allSettled([
      ret(bill.id, [{ orderLineId: shirt, qty: 2 }]),
      ret(bill.id, [{ orderLineId: shirt, qty: 2 }]),
    ]);
    const won = outcomes.filter((o) => o.status === 'fulfilled');
    const lost = outcomes.filter(
      (o): o is PromiseRejectedResult => o.status === 'rejected',
    );
    expect(won).toHaveLength(1);
    expect(lost).toHaveLength(1);
    expect(lost[0].reason).toMatchObject({
      response: { code: 'RETURN_LINE_INVALID', details: { returnableQty: 0 } },
    });
    const sum = await prisma.salesReturnLine.aggregate({
      where: { businessId, orderId: bill.id, orderLineId: shirt },
      _sum: { quantity: true },
    });
    expect(sum._sum.quantity).toBe(2);
    expect(
      await prisma.refund.count({
        where: { businessId, payment: { orderId: bill.id } },
      }),
    ).toBe(1);
    creditNotes.push(
      (won[0] as PromiseFulfilledResult<any>).value.salesReturn.refunds[0]
        .creditNoteNumber,
    );
  });

  it('5. FY boundary: a March invoice returned now gets a credit note of the current FY series', async () => {
    const bill = await sell([CAP], [{ method: 'cash', amount: 525 }]);
    // Invoiced on 31 Mar 2026 (FY 2025-26) in the business zone.
    await prisma.order.update({
      where: { id: bill.id },
      data: {
        invoiceNumber: `INV2526/9${run.slice(0, 5).replace(/\D/g, '0')}`,
        invoicedAt: new Date('2026-03-31T12:00:00+05:30'),
        suppliedAt: null,
      },
    });
    const res = await ret(bill.id, [
      { orderLineId: lineId(bill, 'm-cap'), qty: 1 },
    ]);
    const [refund] = res.salesReturn.refunds;
    expect(refund.creditNoteFinancialYear).toBe('2026-27');
    expect(refund.creditNoteNumber).toBe('INV2627/C000004');
    creditNotes.push(refund.creditNoteNumber);
  });

  it('6. one consecutive credit-note series for returns and plain refunds, apart from invoices', async () => {
    const invoiceCounterBefore = await prisma.invoiceCounter.findMany({
      where: { businessId },
    });
    const bill = await sell([CAP], [{ method: 'cash', amount: 525 }]);
    const pay = await prisma.payment.findFirstOrThrow({
      where: { orderId: bill.id, businessId },
    });
    await s.payments.processRefund(businessId, pay.id, ownerId, {
      amount: 100,
      refundMethod: 'cash',
      reason: 'goodwill',
      idempotencyKey: `ord4-legacy-${run}-a`,
    });
    const legacyRow = await prisma.refund.findFirstOrThrow({
      where: { businessId, paymentId: pay.id },
    });
    creditNotes.push(legacyRow.creditNoteNumber);
    expect(creditNotes.map((n) => n.slice(-6))).toEqual([
      '000001',
      '000002',
      '000003',
      '000004',
      '000005',
    ]);
    expect(await cnCounter()).toEqual([
      { financialYear: '2026-27', lastNumber: 5 },
    ]);
    // Credit notes don't move the invoice series (the sale above took one invoice).
    const after = await prisma.invoiceCounter.findMany({
      where: { businessId },
    });
    expect(after[0].lastNumber).toBe(invoiceCounterBefore[0].lastNumber + 1);
  });

  it('7. the legacy refund body: the server records its own (rounded) amount; only an over-refund fails', async () => {
    const bill = await sell([CAP], [{ method: 'cash', amount: 525 }]);
    const pay = await prisma.payment.findFirstOrThrow({
      where: { orderId: bill.id, businessId },
    });
    const res = await s.payments.processRefund(businessId, pay.id, ownerId, {
      amount: 100.004,
      refundMethod: 'cash',
      reason: 'old dialog',
      idempotencyKey: `ord4-legacy-${run}-b`,
    });
    expect(res.refundAmount).toBe(100);
    await expect(
      s.payments.processRefund(businessId, pay.id, ownerId, {
        amount: 425.01,
        refundMethod: 'cash',
        idempotencyKey: `ord4-legacy-${run}-c`,
      }),
    ).rejects.toMatchObject({
      status: 400,
      response: {
        code: 'REFUND_EXCEEDS_REFUNDABLE',
        details: { refundable: 425 },
      },
    });
    // A return now can take at most what the payment holds.
    await expect(
      ret(bill.id, [{ orderLineId: lineId(bill, 'm-cap'), qty: 1 }]),
    ).rejects.toMatchObject({
      response: {
        code: 'RETURN_EXCEEDS_REFUNDABLE',
        details: { value: 525, refundable: 425 },
      },
    });
  });

  it('8. sales_daily parity: today rolled up equals the live figures, credit notes included', async () => {
    const day = today();
    await prisma.$transaction((tx) =>
      recomputeSalesDay(tx as never, businessId, day, TZ),
    );
    const rows = await prisma.salesDaily.findMany({
      where: { businessId, businessDay: new Date(`${day}T00:00:00Z`) },
    });
    const sum = (
      k:
        | 'invoiceValue'
        | 'creditNoteValue'
        | 'creditNoteTax'
        | 'creditNoteTaxable'
        | 'tax'
        | 'taxableValue',
    ) => Math.round(rows.reduce((t, r) => t + Number(r[k]), 0) * 100) / 100;
    const live = await salesFigures(prisma, {
      scope: businessId,
      currency: 'INR',
      window: businessDayWindow(day, TZ),
    });
    expect(sum('invoiceValue')).toBeCloseTo(live.grossSales, 2);
    expect(sum('creditNoteValue')).toBeCloseTo(live.refunds, 2);
    expect(sum('creditNoteTax')).toBeCloseTo(live.creditNoteTax, 2);
    expect(sum('creditNoteTaxable')).toBeCloseTo(
      live.creditNoteTaxableValue,
      2,
    );
    // The day's credit notes are the returns and refunds made today.
    const refunds = await prisma.refund.aggregate({
      where: { businessId, status: 'completed' },
      _sum: { creditNoteAmount: true },
    });
    expect(live.refunds).toBeCloseTo(Number(refunds._sum.creditNoteAmount), 2);
    expect(live.refunds).toBeGreaterThan(0);
  });

  it('9. tenant isolation: another business sees and can return nothing of this one', async () => {
    const [mine] = (await returns.listReturns(businessId, {})).returns;
    expect(mine).toBeDefined();
    expect((await returns.listReturns(otherBusinessId, {})).returns).toEqual(
      [],
    );
    await expect(
      returns.getReturn(otherBusinessId, mine.id),
    ).rejects.toMatchObject({ status: 404 });
    await expect(
      returns.getReturnable(otherBusinessId, billA.id),
    ).rejects.toMatchObject({
      status: 404,
    });
    await expect(
      returns.createReturn(
        otherBusinessId,
        ownerId,
        {
          orderId: billA.id,
          lines: [{ orderLineId: lineId(billA, 'm-cap'), qty: 1 }],
          idempotencyKey: `ord4-x-${run}`,
        },
        undefined,
        { role: 'restaurant_owner' },
      ),
    ).rejects.toMatchObject({ status: 404 });
    expect(
      await prisma.salesReturn.count({
        where: { businessId: otherBusinessId },
      }),
    ).toBe(0);
  });

  it('10. query count of POST returns over two payments (reported)', async () => {
    const bill = await sell(
      [{ ...SHIRT, quantity: 1 }],
      [
        { method: 'cash', amount: 600 },
        { method: 'card', amount: 450 },
      ],
    );
    const { count, result, statements } = await countQueries(() =>
      ret(bill.id, [{ orderLineId: lineId(bill, 'm-shirt'), qty: 1 }]),
    );
    expect(result.salesReturn.refunds).toHaveLength(2);
    counted['POST returns (1 line, 2 payments, no restock)'] = count;
    if (process.env.ORD4_DUMP) {
      process.stdout.write(`${describeStatements(statements)}\n`);
    }
  });

  it('11. B2: a unit an amount refund already put back on the shelf cannot be refunded again by a return', async () => {
    const bill = await sell(
      [{ ...SHIRT, quantity: 1 }, CAP],
      [{ method: 'cash', amount: 1575 }],
    );
    const pay = await prisma.payment.findFirstOrThrow({
      where: { orderId: bill.id, businessId },
    });
    await s.payments.processRefund(businessId, pay.id, ownerId, {
      amount: 1050,
      refundMethod: 'cash',
      reason: 'shirt back',
      idempotencyKey: `ord4-legacy-${run}-restock`,
      restock: [{ orderLineId: lineId(bill, 'm-shirt'), qty: 1 }],
    });
    await expect(
      ret(bill.id, [{ orderLineId: lineId(bill, 'm-shirt'), qty: 1 }]),
    ).rejects.toMatchObject({
      response: { code: 'RETURN_LINE_INVALID', details: { returnableQty: 0 } },
    });
    // The cap still comes back normally.
    const res = await ret(bill.id, [
      { orderLineId: lineId(bill, 'm-cap'), qty: 1 },
    ]);
    expect(res.salesReturn.totalValue).toBe('525.00');
  });

  it('12. TAX-2: a tax-inclusive line returned in full refunds exactly its inclusive price', async () => {
    const biz = await prisma.business.findUniqueOrThrow({
      where: { id: businessId },
      select: { settings: true },
    });
    const settings = biz.settings as Record<string, any>;
    await prisma.business.update({
      where: { id: businessId },
      data: {
        settings: {
          ...settings,
          tax: { ...settings.tax, pricesIncludeTax: true },
        },
      },
    });
    try {
      // Two caps at ₹500 inclusive of 5 % GST: the bill is ₹1,000.
      const bill = await sell(
        [{ ...CAP, quantity: 2 }],
        [{ method: 'cash', amount: 1000 }],
      );
      expect(Number((bill.pricing as any).total)).toBe(1000);
      const one = await ret(bill.id, [
        { orderLineId: lineId(bill, 'm-cap'), qty: 1 },
      ]);
      expect(one.salesReturn.totalValue).toBe('500.00');
      const rest = await ret(bill.id, [
        { orderLineId: lineId(bill, 'm-cap'), qty: 1 },
      ]);
      expect(rest.salesReturn.totalValue).toBe('500.00');
      expect(rest.orderPaymentStatus).toBe('refunded');
      const notes = await prisma.refund.findMany({
        where: { businessId, payment: { orderId: bill.id } },
      });
      expect(
        notes.reduce(
          (s, n) => s + Number(n.creditNoteTaxable) + Number(n.creditNoteTax),
          0,
        ),
      ).toBeCloseTo(1000, 2);
    } finally {
      await prisma.business.update({
        where: { id: businessId },
        data: { settings },
      });
    }
  });
});
