/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-argument -- service results are read loosely in this golden net */
// ORD-5 golden net: exchanges and return credit, against a REAL database
// (pos_test), through the real Order, Payment, Tax, CashDrawer and inventory
// services (helpers/golden-services.ts) plus the returns service wired to the
// payment service's RETURN_REFUNDS port, as in the app.
//
// 1. An exchange return: 1 of 2 shirts back as credit. One GST credit note
//    (credit-note series, the line's own taxable value and tax), refund
//    method `exchange_credit`, nothing out of the drawer, credit 1050 held.
// 2. The exchange sale: an instant counter sale of a cap + a shirt (1575)
//    paid 1050 return credit + 525 cash. The credit is used up, only the 525
//    goes into the drawer.
// 3. Partial use: a credit bigger than the next sale keeps its remainder,
//    spent by a normal `POST payments` on a later bill.
// 4. Double spend: two sales race to spend the same credit in full; exactly
//    one wins, the balance never goes negative.
// 5. Drawer variance: the drawer's expected cash is opening + real cash only.
// 6. Money figures: payment summary counts only real money (cash), no
//    return_credit payment and no exchange_credit refund.
// 7. sales_daily parity: rollup = live; net sales = invoices − credit notes
//    (no double counting across return + exchange sale).
// 8. Tenant isolation: another business can't read or spend the credit.
// 9. Offline: a synced command can't spend credit (unit-tested in sync specs;
//    here: the payment path refuses an offline context).
// 10. Query counts (reported).
//
// Opt-in, and it refuses any database but pos_test:
//
//   DATABASE_URL=<pos_test url> pnpm --filter api exec jest \
//     --config ./test/jest-e2e.json test/exchange.e2e-spec.ts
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
import { drawerTotals } from 'src/modules/cash-drawer/cash-drawer.totals';
import { ReturnsService } from 'src/modules/returns/returns.service';
import { seedCatalogFromBlob } from './helpers/seed-catalog';
import { goldenServices, type GoldenServices } from './helpers/golden-services';
import { countQueries } from './helpers/query-count';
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

d('ORD-5 exchanges and return credit on pos_test', () => {
  let prisma: PrismaService;
  let s: GoldenServices;
  let returns: ReturnsService;
  const run = randomUUID().slice(0, 8);
  const ownerId = randomUUID();
  const businessId = randomUUID();
  const otherBusinessId = randomUUID();
  const drawerId = randomUUID();
  const OPENING = 5000;
  let quota: Awaited<ReturnType<typeof orderQuotaHintOf>> = null;
  let otherQuota: Awaited<ReturnType<typeof orderQuotaHintOf>> = null;
  const counted: Record<string, number> = {};
  /** Real cash that went into / out of the drawer, as the test made it. */
  let cashIn = 0;

  beforeAll(async () => {
    prisma = new PrismaService();
    await prisma.$connect();
    s = goldenServices(prisma);
    returns = new ReturnsService(prisma, s.payments);
    await prisma.user.create({
      data: { id: ownerId, email: `ord5-${run}@example.test`, name: 'Owner' },
    });
    for (const [id, slug] of [
      [businessId, `ord5-${run}`],
      [otherBusinessId, `ord5-other-${run}`],
    ]) {
      await prisma.business.create({
        data: {
          id,
          name: `ORD-5 ${slug}`,
          slug,
          type: 'cafe',
          timezone: TZ,
          currency: 'INR',
          ownerId,
          address: { country: 'IN', state: 'Maharashtra', city: 'Pune' },
          contact: {},
          businessInfo: {},
          enabledFeatures: ['pos', 'orders', 'menu'],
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
          },
        },
      });
      await prisma.businessUser.create({
        data: { businessId: id, userId: ownerId, role: 'restaurant_owner' },
      });
      const menu = await seedCatalogFromBlob(prisma, id, MENU);
      await recordMenuRevision(prisma, id, menu.revision, MENU);
    }
    await prisma.cashDrawerSession.create({
      data: {
        id: drawerId,
        businessId,
        openedById: ownerId,
        status: 'open',
        openingAmount: OPENING,
        openedAt: new Date(Date.now() - 3600_000),
      },
    });
    const now = new Date();
    quota = orderQuotaHintOf(
      await resolveEntitlement(prisma, businessId, now),
      now,
    );
    otherQuota = orderQuotaHintOf(
      await resolveEntitlement(prisma, otherBusinessId, now),
      now,
    );
  });

  afterAll(async () => {
    if (!prisma) return;
    process.stdout.write(`ORD-5 query counts: ${JSON.stringify(counted)}\n`);
    await purgeBusinesses(prisma, [businessId, otherBusinessId]);
    await prisma.user.deleteMany({ where: { id: ownerId } });
    expect(await rowsLeft(prisma, [businessId, otherBusinessId])).toEqual({});
    await prisma.$disconnect();
  });

  type Line = {
    menuItemId: string;
    name: string;
    quantity: number;
    basePrice: number;
  };
  const SHIRT: Line = {
    menuItemId: 'm-shirt',
    name: 'Shirt',
    quantity: 1,
    basePrice: 1000,
  };
  const CAP: Line = {
    menuItemId: 'm-cap',
    name: 'Cap',
    quantity: 1,
    basePrice: 500,
  };

  /** An instant counter sale (ORD-3): paid, invoiced, completed. */
  const sell = async (
    items: Line[],
    payments: Array<Record<string, unknown>>,
    biz = businessId,
  ) => {
    const res = (await s.orders.createOrder(
      biz,
      ownerId,
      'Owner',
      {
        orderType: 'counter',
        idempotencyKey: `ord5-${run}-${randomUUID().slice(0, 8)}`,
        items,
        settle: { payments },
      } as never,
      {
        actorRole: 'restaurant_owner',
        quota: biz === businessId ? quota : otherQuota,
      },
    )) as any;
    return prisma.order.findFirstOrThrow({
      where: { id: res.order.id, businessId: biz },
    });
  };
  /** A counter order left open (no settle), paid later by POST payments. */
  const openOrder = async (items: Line[]) => {
    const res = (await s.orders.createOrder(
      businessId,
      ownerId,
      'Owner',
      {
        orderType: 'takeaway',
        idempotencyKey: `ord5-${run}-${randomUUID().slice(0, 8)}`,
        items,
      } as never,
      { actorRole: 'restaurant_owner', quota },
    )) as any;
    return prisma.order.findFirstOrThrow({
      where: { id: res.order.id, businessId },
    });
  };
  const lineId = (order: { items: unknown }, menuItemId: string) =>
    (order.items as Array<{ id: string; menuItemId: string }>).find(
      (l) => l.menuItemId === menuItemId,
    ).id;
  const exchange = (orderId: string, orderLineId: string, qty = 1) =>
    returns.createReturn(
      businessId,
      ownerId,
      {
        orderId,
        lines: [{ orderLineId, qty }],
        refundMethod: 'exchange_credit',
        idempotencyKey: `ord5-ret-${randomUUID()}`,
      },
      undefined,
      { role: 'restaurant_owner' },
    );
  const drawer = async () =>
    drawerTotals(
      (await prisma.cashDrawerSession.findUniqueOrThrow({
        where: { id: drawerId },
      })) as never,
    );
  const balanceOf = async (creditId: string) =>
    Number(
      (
        await prisma.salesReturn.findFirstOrThrow({
          where: { id: creditId, businessId },
          select: { creditBalance: true },
        })
      ).creditBalance,
    );

  let billA: Awaited<ReturnType<typeof sell>>;
  let creditA: string;

  it('1. an exchange return: credit note issued, no money out, the value held as credit', async () => {
    // 2 shirts = 2000 + 5 % = 2100, cash.
    billA = await sell(
      [{ ...SHIRT, quantity: 2 }],
      [{ method: 'cash', amount: 2100 }],
    );
    cashIn += 2100;
    const drawerBefore = await drawer();
    const { result: res, count } = await countQueries(() =>
      exchange(billA.id, lineId(billA, 'm-shirt'), 1),
    );
    counted['POST returns exchange_credit (1 line, 1 payment)'] = count;
    expect(res.salesReturn).toMatchObject({
      settlement: 'exchange_credit',
      taxableValue: '1000.00',
      taxValue: '50.00',
      totalValue: '1050.00',
      creditAmount: '1050.00',
      creditBalance: '1050.00',
      creditExpiresAt: null,
    });
    expect(res.drawerRecorded).toBeUndefined();
    const [refund] = res.salesReturn.refunds;
    expect(refund).toMatchObject({ amount: 1050, method: 'exchange_credit' });
    expect(refund.creditNoteNumber).toMatch(/^INV\d{4}\/C000001$/);
    // GST: the note carries the returned line's own taxable value and tax.
    const row = await prisma.refund.findFirstOrThrow({
      where: { id: refund.refundId, businessId },
    });
    expect(row.method).toBe('exchange_credit');
    expect(Number(row.creditNoteAmount)).toBe(1050);
    expect(Number(row.creditNoteTaxable)).toBe(1000);
    expect(Number(row.creditNoteTax)).toBe(50);
    // Nothing left the drawer.
    expect((await drawer()).expectedAmount).toBe(drawerBefore.expectedAmount);
    expect(res.orderPaymentStatus).toBe('partially_refunded');
    creditA = res.salesReturn.id;
    expect(await returns.getCredit(businessId, creditA)).toMatchObject({
      creditId: creditA,
      orderId: billA.id,
      creditAmount: 1050,
      creditBalance: 1050,
      usable: true,
      redemptions: [],
    });
  });

  it('2. the exchange sale: return credit + cash in one instant sale; only the cash goes in the drawer', async () => {
    const before = await drawer();
    const { result: sale, count } = await countQueries(() =>
      sell(
        [SHIRT, CAP],
        [
          { method: 'return_credit', amount: 1050, returnCreditId: creditA },
          { method: 'cash', amount: 525 },
        ],
      ),
    );
    counted['POST orders instant sale (return_credit + cash)'] = count;
    cashIn += 525;
    expect(Number((sale.pricing as any).total)).toBe(1575);
    expect(sale).toMatchObject({ status: 'completed', paymentStatus: 'paid' });
    expect(sale.invoiceNumber).toMatch(/^INV\d{4}\/\d{6}$/);
    expect(await balanceOf(creditA)).toBe(0);
    const after = await drawer();
    expect(after.expectedAmount).toBeCloseTo(before.expectedAmount + 525, 2);
    expect(after.salesCount).toBe(before.salesCount + 1);
    const credit = await returns.getCredit(businessId, creditA);
    expect(credit).toMatchObject({ creditBalance: 0, usable: false });
    expect(credit.redemptions).toEqual([
      expect.objectContaining({
        orderId: sale.id,
        amount: 1050,
        balanceAfter: 0,
      }),
    ]);
    // STAFF (the controller passes withRedemptions: false) see the balance only.
    expect(
      (await returns.getCredit(businessId, creditA, { withRedemptions: false }))
        .redemptions,
    ).toEqual([]);
    // Spent: refused.
    await expect(
      sell(
        [CAP],
        [{ method: 'return_credit', amount: 525, returnCreditId: creditA }],
      ),
    ).rejects.toMatchObject({
      response: { code: 'RETURN_CREDIT_INSUFFICIENT' },
    });
  });

  let creditB: string;

  it('3. partial use: the remainder stays on the credit and a later POST payments spends it', async () => {
    // The second shirt of bill A back as credit: 1050.
    const res = await exchange(billA.id, lineId(billA, 'm-shirt'), 1);
    creditB = res.salesReturn.id;
    expect(res.orderPaymentStatus).toBe('refunded');
    // A cap (525) paid with credit: 525 left.
    await sell(
      [CAP],
      [{ method: 'return_credit', amount: 525, returnCreditId: creditB }],
    );
    expect(await balanceOf(creditB)).toBe(525);
    // A normal order paid by POST payments with the rest of the credit.
    const order = await openOrder([CAP]);
    const { result: paid, count } = await countQueries(() =>
      s.payments.createPayment(businessId, ownerId, {
        orderId: order.id,
        amount: 525,
        method: 'return_credit',
        returnCreditId: creditB,
        idempotencyKey: `ord5-pay-${randomUUID()}`,
      } as never),
    );
    counted['POST payments return_credit'] = count;
    expect(paid.orderPaymentStatus).toBe('paid');
    expect(
      (paid as { drawerRecorded?: boolean }).drawerRecorded,
    ).toBeUndefined();
    expect(await balanceOf(creditB)).toBe(0);
  });

  it('4. double spend: two sales race to spend one credit in full, exactly one wins', async () => {
    const bill = await sell([SHIRT], [{ method: 'cash', amount: 1050 }]);
    cashIn += 1050;
    const res = await exchange(bill.id, lineId(bill, 'm-shirt'), 1);
    const creditC = res.salesReturn.id;
    const outcomes = await Promise.allSettled([
      sell(
        [SHIRT],
        [{ method: 'return_credit', amount: 1050, returnCreditId: creditC }],
      ),
      sell(
        [SHIRT],
        [{ method: 'return_credit', amount: 1050, returnCreditId: creditC }],
      ),
    ]);
    const won = outcomes.filter((o) => o.status === 'fulfilled');
    const lost = outcomes.filter(
      (o): o is PromiseRejectedResult => o.status === 'rejected',
    );
    expect(won).toHaveLength(1);
    expect(lost).toHaveLength(1);
    expect(lost[0].reason).toMatchObject({
      response: { code: 'RETURN_CREDIT_INSUFFICIENT' },
    });
    expect(await balanceOf(creditC)).toBe(0);
    const spent = await prisma.returnCreditRedemption.aggregate({
      where: { businessId, returnId: creditC },
      _sum: { amount: true },
      _count: { _all: true },
    });
    expect(spent._count._all).toBe(1);
    expect(Number(spent._sum.amount)).toBe(1050);
    // The losing sale rolled back whole: no order, no payment, no invoice.
    const creditPayments = await prisma.payment.count({
      where: { businessId, method: 'return_credit' },
    });
    expect(creditPayments).toBe(4);
  });

  it('5. drawer variance: expected cash is the opening float plus real cash only', async () => {
    const t = await drawer();
    expect(t.refundsCount).toBe(0);
    expect(t.cashOutTotal).toBe(0);
    expect(t.expectedAmount).toBeCloseTo(OPENING + cashIn, 2);
    // Counting exactly that leaves no variance.
    expect(t.expectedAmount - (OPENING + cashIn)).toBeCloseTo(0, 2);
  });

  it('6. money figures: only real money counts (no return_credit payment, no exchange_credit refund)', async () => {
    const { summary } = await s.payments.getPaymentSummary(businessId, {
      date: today(),
    } as never);
    expect(summary.grossAmount).toBeCloseTo(cashIn, 2);
    expect(summary.refundedAmount).toBe(0);
    expect(summary.netAmount).toBeCloseTo(cashIn, 2);
    expect(summary.byMethod.cash.net).toBeCloseTo(cashIn, 2);
    expect(summary.byMethod.return_credit.gross).toBe(0);
    expect(summary.byMethod.other.refunds).toBe(0);
  });

  it('7. sales_daily parity: rollup = live, and net sales = invoices − credit notes (no double count)', async () => {
    const day = today();
    await prisma.$transaction((tx) =>
      recomputeSalesDay(tx as never, businessId, day, TZ),
    );
    const rows = await prisma.salesDaily.findMany({
      where: { businessId, businessDay: new Date(`${day}T00:00:00Z`) },
    });
    const sum = (k: 'invoiceValue' | 'creditNoteValue' | 'creditNoteTax') =>
      Math.round(rows.reduce((t, r) => t + Number(r[k]), 0) * 100) / 100;
    const live = await salesFigures(prisma, {
      scope: businessId,
      currency: 'INR',
      window: businessDayWindow(day, TZ),
    });
    expect(sum('invoiceValue')).toBeCloseTo(live.grossSales, 2);
    expect(sum('creditNoteValue')).toBeCloseTo(live.refunds, 2);
    expect(sum('creditNoteTax')).toBeCloseTo(live.creditNoteTax, 2);
    // Invoices: bill A 2100, exchange sale 1575, cap 525, cap 525, bill 1050,
    // the race winner 1050 = 6825. Credit notes: three exchange returns of a
    // shirt, 1050 each = 3150.
    const invoices = await prisma.order.aggregate({
      where: { businessId, invoiceNumber: { not: null } },
      _count: { _all: true },
    });
    expect(invoices._count._all).toBe(6);
    expect(live.grossSales).toBeCloseTo(6825, 2);
    expect(live.refunds).toBeCloseTo(3150, 2);
    // Net sales = what really left the shop: 6825 − 3150 = 3675, which is
    // the cash taken (2100 + 525 + 1050) — revenue counted once.
    expect(live.grossSales - live.refunds).toBeCloseTo(cashIn, 2);
  });

  it('8. tenant isolation: another business can neither read nor spend the credit', async () => {
    const capBill = await sell([CAP], [{ method: 'cash', amount: 525 }]);
    const res = await exchange(capBill.id, lineId(capBill, 'm-cap'));
    cashIn += 525;
    const creditD = res.salesReturn.id;
    await expect(
      returns.getCredit(otherBusinessId, creditD),
    ).rejects.toMatchObject({ status: 404 });
    await expect(
      sell(
        [CAP],
        [{ method: 'return_credit', amount: 525, returnCreditId: creditD }],
        otherBusinessId,
      ),
    ).rejects.toMatchObject({
      response: { code: 'RETURN_CREDIT_NOT_FOUND' },
    });
    expect(await balanceOf(creditD)).toBe(525);
    expect(
      await prisma.returnCreditRedemption.count({
        where: { businessId: otherBusinessId },
      }),
    ).toBe(0);
    expect(
      await prisma.order.count({ where: { businessId: otherBusinessId } }),
    ).toBe(0);
  });

  it('9. offline: a payment built from a synced command cannot spend credit', async () => {
    const order = await openOrder([CAP]);
    const creditD = (
      await prisma.salesReturn.findFirstOrThrow({
        where: { businessId, creditBalance: { gt: 0 } },
      })
    ).id;
    await expect(
      s.payments.createPayment(
        businessId,
        ownerId,
        {
          orderId: order.id,
          amount: 525,
          method: 'return_credit',
          returnCreditId: creditD,
          idempotencyKey: `ord5-off-${randomUUID()}`,
        } as never,
        undefined,
        { online: false, fields: {} } as never,
      ),
    ).rejects.toMatchObject({
      response: { code: 'OFFLINE_RETURN_CREDIT_NOT_ALLOWED' },
    });
    expect(await balanceOf(creditD)).toBe(525);
  });
  it('10. a credit payment on a bill the customer walks away from is refunded back onto its credit, never as money', async () => {
    const creditD = (
      await prisma.salesReturn.findFirstOrThrow({
        where: { businessId, creditBalance: { gt: 0 } },
      })
    ).id;
    const before = await drawer();
    const order = await openOrder([{ ...SHIRT }]);
    const paid = await s.payments.createPayment(businessId, ownerId, {
      orderId: order.id,
      amount: 525,
      method: 'return_credit',
      returnCreditId: creditD,
      idempotencyKey: `ord5-walk-${randomUUID()}`,
    } as never);
    expect(paid.orderPaymentStatus).toBe('partial');
    expect(await balanceOf(creditD)).toBe(0);
    await expect(
      s.payments.processRefund(businessId, paid.payment.id, ownerId, {
        amount: 525,
        refundMethod: 'cash',
        reason: 'walked away',
        idempotencyKey: `ord5-walk-cash-${run}`,
      } as never),
    ).rejects.toMatchObject({
      response: { code: 'RETURN_CREDIT_REFUND_AS_CREDIT' },
    });
    await s.payments.processRefund(businessId, paid.payment.id, ownerId, {
      amount: 525,
      refundMethod: 'return_credit',
      reason: 'walked away',
      idempotencyKey: `ord5-walk-credit-${run}`,
    } as never);
    expect(await balanceOf(creditD)).toBe(525);
    expect((await drawer()).expectedAmount).toBe(before.expectedAmount);
    // The bill holds nothing now: it can be cancelled, the credit stays whole.
    const cancelled: any = await s.orders.updateOrderStatus(
      businessId,
      order.id,
      ownerId,
      { status: 'cancelled', reason: 'walked away' } as never,
      { role: 'restaurant_owner', name: 'Owner' },
    );
    expect(cancelled.order).toMatchObject({ status: 'cancelled' });
    expect(await balanceOf(creditD)).toBe(525);
  });
});
