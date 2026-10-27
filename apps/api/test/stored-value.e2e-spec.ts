/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access -- service results are read loosely in this golden net */
// RX-48 golden net: store credit wallets and gift vouchers, against a REAL
// database (pos_test), through the real Order, Payment, Returns, CashDrawer,
// StoredValue and ledger services (helpers/golden-services.ts).
//
// 1. Top-up in cash: the wallet holds it, the drawer's expected cash rises
//    (a receipt, not a sale), a retry with the same key tops up once.
// 2. Store credit as a tender: a partial spend in an instant sale; the rest
//    stays; the receipt names the wallet and the balance left; no drawer.
// 3. Double spend: two sales race for more than the wallet holds; exactly one
//    wins, the balance never goes below zero.
// 4. Refund back to the wallet (never as money): the balance returns; a cash
//    refund of a wallet payment is refused.
// 5. A return settled to the wallet: credit note issued, nothing out of the
//    drawer, the bill's customer credited, settlement `store_credit`.
// 6. Gift voucher: sold for cash, code shown once and stored only as a hash;
//    balance check by code; partial redemption; a typo is caught; the code
//    of another business doesn't exist there.
// 7. Voucher double redemption: two payments race; one wins.
// 8. Refund back onto the voucher.
// 9. Expiry: an expired voucher is refused; the sweep closes it as unclaimed
//    income; it leaves the liability.
// 10. Void (cash back out of the drawer) and replace (a lost code): the old
//     code stops working, the new one carries the balance.
// 11. Money figures: stored-value tenders are not money received.
// 12. Books: everything projects; the trial balance balances; Customer
//     wallets = Σ wallet balances; Gift vouchers outstanding = Σ live voucher
//     balances; unclaimed income = what expired or was forfeited; no output
//     tax on any stored-value entry (Circular 243/37/2024-GST).
// 13. Tally: the liability ledgers and GV voucher numbers; vouchers balance.
//
// Opt-in, and it refuses any database but pos_test:
//
//   DATABASE_URL=<pos_test url> pnpm --filter api exec jest \
//     --config ./test/jest-e2e.json test/stored-value.e2e-spec.ts
import { randomBytes, randomUUID } from 'crypto';

process.env.FIELD_ENCRYPTION_KEY ??= randomBytes(32).toString('hex');
process.env.BLIND_INDEX_KEY ??= randomBytes(32).toString('hex');

import { Logger } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { normalizeVoucherCode } from '@ocopus/domain';
import { PrismaService } from 'src/modules/prisma/prisma.service';
import { recordMenuRevision } from 'src/lib/sync/price-book';
import { orderQuotaHintOf, resolveEntitlement } from 'src/lib/billing';
import { formatDateOnlyInTz } from 'src/lib/common/utils/date.util';
import { buildEncryptedCustomerPii } from 'src/lib/crypto/customer-pii';
import { hashVoucherCode } from 'src/lib/stored-value';
import { drawerTotals } from 'src/modules/cash-drawer/cash-drawer.totals';
import { ReturnsService } from 'src/modules/returns/returns.service';
import { StoredValueService } from 'src/modules/stored-value';
import { LedgerProjector, LedgerService } from 'src/modules/ledger';
import { AccountingService } from 'src/modules/accounting';
import {
  all,
  childText,
  parseXml,
} from 'src/modules/accounting/tally/tally-xml.testing';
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

const codeOf = async (p: Promise<unknown>) => {
  try {
    await p;
    return 'ok';
  } catch (e) {
    return (e as { response?: { code?: string } }).response?.code ?? String(e);
  }
};

d('RX-48 store credit wallets and gift vouchers on pos_test', () => {
  let prisma: PrismaService;
  let s: GoldenServices;
  let returns: ReturnsService;
  let sv: StoredValueService;
  const run = randomUUID().slice(0, 8);
  const ownerId = randomUUID();
  const businessId = randomUUID();
  const otherBusinessId = randomUUID();
  const drawerId = randomUUID();
  const OPENING = 5000;
  const OWNER = { userId: ownerId, role: 'restaurant_owner' };
  const STAFF = { userId: ownerId, role: 'staff' };
  let quota: Awaited<ReturnType<typeof orderQuotaHintOf>> = null;
  let otherQuota: Awaited<ReturnType<typeof orderQuotaHintOf>> = null;
  const counted: Record<string, number> = {};
  let customerId = '';
  /** Real cash into (+) and out of (−) the drawer, as the test made it. */
  let cashNet = 0;
  /** Expired or forfeited voucher balances (unclaimed income). */
  let breakage = 0;

  beforeAll(async () => {
    Logger.overrideLogger(['error']);
    prisma = new PrismaService();
    await prisma.$connect();
    s = goldenServices(prisma);
    returns = new ReturnsService(prisma, s.payments);
    sv = new StoredValueService(prisma, s.drawers);
    await prisma.user.create({
      data: { id: ownerId, email: `rx48-${run}@example.test`, name: 'Owner' },
    });
    for (const [id, slug] of [
      [businessId, `rx48-${run}`],
      [otherBusinessId, `rx48-other-${run}`],
    ]) {
      await prisma.business.create({
        data: {
          id,
          name: `RX-48 ${slug}`,
          slug,
          type: 'retail',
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
        } as never,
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
    const customer = await prisma.customer.create({
      data: {
        businessId,
        name: `Asha ${run}`,
        createdBy: ownerId,
        ...buildEncryptedCustomerPii({
          phone: '+919812345678',
          email: null,
          address: null,
          taxId: null,
        }),
      } as never,
    });
    customerId = customer.id;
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
    process.stdout.write(`RX-48 query counts: ${JSON.stringify(counted)}\n`);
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
    opts: { biz?: string; customer?: boolean } = {},
  ) => {
    const biz = opts.biz ?? businessId;
    const res = (await s.orders.createOrder(
      biz,
      ownerId,
      'Owner',
      {
        orderType: 'counter',
        ...(opts.customer !== false && biz === businessId && { customerId }),
        idempotencyKey: `rx48-${run}-${randomUUID().slice(0, 8)}`,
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
  /** A counter order left open, paid later by POST payments. */
  const openOrder = async (items: Line[]) => {
    const res = (await s.orders.createOrder(
      businessId,
      ownerId,
      'Owner',
      {
        orderType: 'takeaway',
        customerId,
        idempotencyKey: `rx48-${run}-${randomUUID().slice(0, 8)}`,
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
  const drawer = async () =>
    drawerTotals(
      await prisma.cashDrawerSession.findUniqueOrThrow({
        where: { id: drawerId },
      }),
    );
  const wallet = async () =>
    Number((await sv.walletBalance(businessId, customerId)).balance);
  const pay = (orderId: string, body: Record<string, unknown>) =>
    s.payments.createPayment(businessId, ownerId, {
      orderId,
      idempotencyKey: `rx48-pay-${randomUUID()}`,
      ...body,
    } as never);

  it('1. a cash top-up: the wallet holds it, the drawer counts it as a receipt, a retry tops up once', async () => {
    const before = await drawer();
    const body = {
      amount: 1000,
      method: 'cash' as const,
      idempotencyKey: `rx48-${run}-topup-1`,
    };
    const { result: res, count } = await countQueries(() =>
      sv.topUp(businessId, customerId, body, STAFF),
    );
    counted['POST wallets/:id/top-ups (cash)'] = count;
    cashNet += 1000;
    expect(res.wallet).toMatchObject({ exists: true, balance: '1000.00' });
    expect(res.entry).toMatchObject({ kind: 'top_up', amount: '1000.00' });
    const again = await sv.topUp(businessId, customerId, body, STAFF);
    expect(again.idempotentReplay).toBe(true);
    expect(await wallet()).toBe(1000);
    // Another body under the same key is refused.
    expect(
      await codeOf(
        sv.topUp(businessId, customerId, { ...body, amount: 5 }, STAFF),
      ),
    ).toBe('IDEMPOTENCY_KEY_REUSED');
    const after = await drawer();
    expect(after.receiptsTotal).toBeCloseTo(before.receiptsTotal + 1000, 2);
    expect(after.salesCount).toBe(before.salesCount);
    expect(after.expectedAmount).toBeCloseTo(before.expectedAmount + 1000, 2);
    // A UPI top-up names no drawer.
    await sv.topUp(
      businessId,
      customerId,
      {
        amount: 500,
        method: 'upi',
        reference: '123456789012',
        idempotencyKey: `rx48-${run}-topup-2`,
      },
      STAFF,
    );
    expect(await wallet()).toBe(1500);
    expect((await drawer()).expectedAmount).toBeCloseTo(
      after.expectedAmount,
      2,
    );
    // A typo guard: more than 2,00,000 or not whole paise.
    expect(
      await codeOf(
        sv.topUp(
          businessId,
          customerId,
          { amount: 10.005, method: 'upi', idempotencyKey: `rx48-${run}-bad` },
          STAFF,
        ),
      ),
    ).toBe('WALLET_TOP_UP_INVALID');
    // Another business's customer: not found.
    expect(
      await codeOf(
        sv.topUp(
          otherBusinessId,
          customerId,
          { amount: 1, method: 'upi', idempotencyKey: `rx48-${run}-x` },
          STAFF,
        ),
      ),
    ).toBe('WALLET_NOT_FOUND');
  });

  let walletSaleId = '';

  it('2. store credit as a tender: a partial spend; the rest stays; no drawer', async () => {
    const before = await drawer();
    const { result: sale, count } = await countQueries(() =>
      sell(
        [SHIRT, CAP],
        [
          { method: 'store_credit', amount: 1000 },
          { method: 'cash', amount: 575 },
        ],
      ),
    );
    counted['POST orders instant sale (store_credit + cash)'] = count;
    cashNet += 575;
    walletSaleId = sale.id;
    expect(sale).toMatchObject({ paymentStatus: 'paid', status: 'completed' });
    expect(sale.invoiceNumber).toMatch(/^INV\d{4}\/\d{6}$/);
    expect(await wallet()).toBe(500);
    const p = await prisma.payment.findFirstOrThrow({
      where: { businessId, orderId: sale.id, method: 'store_credit' },
    });
    expect((p.receipt as any).storedValue).toMatchObject({
      kind: 'wallet',
      balanceAfter: 500,
    });
    const after = await drawer();
    expect(after.expectedAmount).toBeCloseTo(before.expectedAmount + 575, 2);
    // A bill with no customer can't use store credit; nothing is written.
    const orders = await prisma.order.count({ where: { businessId } });
    expect(
      await codeOf(
        sell([CAP], [{ method: 'store_credit', amount: 525 }], {
          customer: false,
        }),
      ),
    ).toBe('WALLET_CUSTOMER_REQUIRED');
    expect(await prisma.order.count({ where: { businessId } })).toBe(orders);
    // More than the wallet holds: refused.
    expect(
      await codeOf(sell([SHIRT], [{ method: 'store_credit', amount: 1050 }])),
    ).toBe('WALLET_INSUFFICIENT');
    // Two store credit tenders in one sale, or one inside a split: refused.
    expect(
      await codeOf(
        sell(
          [CAP],
          [
            { method: 'store_credit', amount: 25 },
            { method: 'store_credit', amount: 500 },
          ],
        ),
      ),
    ).toBe('WALLET_TENDER_INVALID');
  });

  it('3. double spend: two sales race for more than the wallet holds; exactly one wins', async () => {
    expect(await wallet()).toBe(500);
    const outcomes = await Promise.allSettled([
      sell(
        [CAP],
        [
          { method: 'store_credit', amount: 400 },
          { method: 'cash', amount: 125 },
        ],
      ),
      sell(
        [CAP],
        [
          { method: 'store_credit', amount: 400 },
          { method: 'cash', amount: 125 },
        ],
      ),
    ]);
    const won = outcomes.filter((o) => o.status === 'fulfilled');
    const lost = outcomes.filter(
      (o): o is PromiseRejectedResult => o.status === 'rejected',
    );
    expect(won).toHaveLength(1);
    expect(lost).toHaveLength(1);
    expect(lost[0].reason).toMatchObject({
      response: { code: 'WALLET_INSUFFICIENT' },
    });
    cashNet += 125;
    expect(await wallet()).toBe(100);
    // The statement adds up: Σ entries = the balance, never below zero.
    const st = await sv.walletStatement(businessId, customerId, {
      limit: 50,
      offset: 0,
    });
    const sum = st.entries.reduce((t, e) => t + Number(e.amount), 0);
    expect(Math.round(sum * 100) / 100).toBe(100);
    expect(st.entries.every((e) => Number(e.balanceAfter) >= 0)).toBe(true);
    const spends = await prisma.walletEntry.count({
      where: { businessId, kind: 'spend' },
    });
    expect(spends).toBe(2);
  });

  it('4. a wallet payment is refunded back to the wallet, never as money', async () => {
    const p = await prisma.payment.findFirstOrThrow({
      where: { businessId, orderId: walletSaleId, method: 'store_credit' },
    });
    expect(
      await codeOf(
        s.payments.processRefund(businessId, p.id, ownerId, {
          amount: 100,
          refundMethod: 'cash',
          reason: 'Price adjusted',
          idempotencyKey: `rx48-${run}-rf-cash`,
        } as never),
      ),
    ).toBe('WALLET_REFUND_TO_WALLET');
    await s.payments.processRefund(businessId, p.id, ownerId, {
      amount: 200,
      refundMethod: 'store_credit',
      reason: 'Price adjusted',
      idempotencyKey: `rx48-${run}-rf-wallet`,
    } as never);
    expect(await wallet()).toBe(300);
    const back = await prisma.walletEntry.findFirstOrThrow({
      where: { businessId, kind: 'refund', paymentId: p.id },
    });
    expect(Number(back.amount)).toBe(200);
    expect(back.refundId).toBeTruthy();
  });

  it('5. a return settled to the wallet: credit note, nothing out of the drawer, the customer credited', async () => {
    const bill = await sell([SHIRT], [{ method: 'cash', amount: 1050 }]);
    cashNet += 1050;
    const before = await drawer();
    const res = await returns.createReturn(
      businessId,
      ownerId,
      {
        orderId: bill.id,
        lines: [{ orderLineId: lineId(bill, 'm-shirt'), qty: 1 }],
        refundMethod: 'store_credit',
        idempotencyKey: `rx48-ret-${randomUUID()}`,
      } as never,
      undefined,
      { role: 'restaurant_owner' },
    );
    expect(res.salesReturn.settlement).toBe('store_credit');
    expect(res.walletAmount).toBe(1050);
    expect(res.walletBalanceAfter).toBe(1350);
    const [refund] = res.salesReturn.refunds;
    expect(refund).toMatchObject({ amount: 1050, method: 'store_credit' });
    expect(refund.creditNoteNumber).toMatch(/^INV\d{4}\/C\d{6}$/);
    expect((await drawer()).expectedAmount).toBeCloseTo(
      before.expectedAmount,
      2,
    );
    expect(await wallet()).toBe(1350);
    // No customer on the bill: refused before anything is written.
    const walkIn = await sell([CAP], [{ method: 'cash', amount: 525 }], {
      customer: false,
    });
    cashNet += 525;
    expect(
      await codeOf(
        returns.createReturn(
          businessId,
          ownerId,
          {
            orderId: walkIn.id,
            lines: [{ orderLineId: lineId(walkIn, 'm-cap'), qty: 1 }],
            refundMethod: 'store_credit',
            idempotencyKey: `rx48-ret-${randomUUID()}`,
          } as never,
          undefined,
          { role: 'restaurant_owner' },
        ),
      ),
    ).toBe('WALLET_CUSTOMER_REQUIRED');
    expect(
      await prisma.salesReturn.count({
        where: { businessId, orderId: walkIn.id },
      }),
    ).toBe(0);
  });

  let code = '';
  let voucherId = '';

  it('6. a gift voucher: sold for cash, the code shown once and stored only as a hash; partial redemption', async () => {
    const before = await drawer();
    const issued = await sv.issueVoucher(
      businessId,
      {
        amount: 1000,
        method: 'cash',
        idempotencyKey: `rx48-${run}-gv-1`,
      },
      STAFF,
    );
    cashNet += 1000;
    code = issued.code!;
    voucherId = issued.voucher.id;
    expect(code).toMatch(/^[0-9A-Z]{5}-[0-9A-Z]{5}-[0-9A-Z]{5}$/);
    expect(issued.voucher).toMatchObject({
      number: 'GV-0001',
      faceValue: '1000.00',
      balance: '1000.00',
      status: 'active',
      spendable: true,
    });
    expect((await drawer()).receiptsTotal).toBeCloseTo(
      before.receiptsTotal + 1000,
      2,
    );
    // Only the salted hash is stored; the code is nowhere in the row.
    const row = await prisma.giftVoucher.findFirstOrThrow({
      where: { id: voucherId, businessId },
    });
    const canonical = normalizeVoucherCode(code);
    expect(row.codeHash).toBe(hashVoucherCode(businessId, canonical));
    expect(JSON.stringify(row)).not.toContain(canonical);
    // A retry replays the voucher without the code (it can't be shown again).
    const replay = await sv.issueVoucher(
      businessId,
      { amount: 1000, method: 'cash', idempotencyKey: `rx48-${run}-gv-1` },
      STAFF,
    );
    expect(replay.idempotentReplay).toBe(true);
    expect(replay.code).toBeUndefined();
    expect(await prisma.giftVoucher.count({ where: { businessId } })).toBe(1);
    // Balance check by code (any case, no dashes).
    expect(
      await sv.checkVoucher(businessId, {
        code: canonical.toLowerCase(),
      }),
    ).toMatchObject({ number: 'GV-0001', balance: '1000.00', spendable: true });
    // A typo is caught by the check symbol before any lookup.
    const typo = `${canonical.slice(0, 3)}${canonical[3] === 'A' ? 'B' : 'A'}${canonical.slice(4)}`;
    expect(await codeOf(sv.checkVoucher(businessId, { code: typo }))).toBe(
      'VOUCHER_CODE_INVALID',
    );
    // Another business doesn't have it.
    expect(await codeOf(sv.checkVoucher(otherBusinessId, { code }))).toBe(
      'VOUCHER_NOT_FOUND',
    );
    expect(
      await codeOf(
        sell(
          [CAP],
          [{ method: 'gift_voucher', amount: 525, voucherCode: code }],
          {
            biz: otherBusinessId,
          },
        ),
      ),
    ).toBe('VOUCHER_NOT_FOUND');
    // Partial redemption by POST payments: 300 of 1000.
    const order = await openOrder([CAP]);
    const { result: paid, count } = await countQueries(() =>
      pay(order.id, { amount: 300, method: 'gift_voucher', voucherCode: code }),
    );
    counted['POST payments gift_voucher'] = count;
    expect(paid.orderPaymentStatus).toBe('partial');
    expect((await sv.checkVoucher(businessId, { code })).balance).toBe(
      '700.00',
    );
    const p = await prisma.payment.findFirstOrThrow({
      where: { businessId, orderId: order.id, method: 'gift_voucher' },
    });
    expect((p.receipt as any).storedValue).toMatchObject({
      kind: 'voucher',
      voucherNumber: 'GV-0001',
      balanceAfter: 700,
    });
    expect(JSON.stringify(p)).not.toContain(canonical);
    // The rest of the bill in cash.
    await pay(order.id, { amount: 225, method: 'cash', cashReceived: 225 });
    cashNet += 225;
  });

  it('7. voucher double redemption: two payments race for its balance; one wins', async () => {
    const a = await openOrder([SHIRT]);
    const b = await openOrder([SHIRT]);
    const outcomes = await Promise.allSettled([
      pay(a.id, { amount: 600, method: 'gift_voucher', voucherCode: code }),
      pay(b.id, { amount: 600, method: 'gift_voucher', voucherCode: code }),
    ]);
    const lost = outcomes.filter(
      (o): o is PromiseRejectedResult => o.status === 'rejected',
    );
    expect(lost).toHaveLength(1);
    expect(lost[0].reason).toMatchObject({
      response: { code: 'VOUCHER_INSUFFICIENT' },
    });
    expect((await sv.checkVoucher(businessId, { code })).balance).toBe(
      '100.00',
    );
    // Settle both bills so nothing is left open (the loser in cash).
    for (const o of [a, b]) {
      const row = await prisma.order.findFirstOrThrow({
        where: { id: o.id, businessId },
        select: { balanceDue: true },
      });
      const due = Number(row.balanceDue);
      await pay(o.id, { amount: due, method: 'cash', cashReceived: due });
      cashNet += due;
    }
  });

  it('8. a voucher payment is refunded back onto the voucher', async () => {
    const p = await prisma.payment.findFirstOrThrow({
      where: { businessId, method: 'gift_voucher', amount: 600 },
    });
    expect(
      await codeOf(
        s.payments.processRefund(businessId, p.id, ownerId, {
          amount: 100,
          refundMethod: 'cash',
          reason: 'Wrong size',
          idempotencyKey: `rx48-${run}-gv-rf-cash`,
        } as never),
      ),
    ).toBe('VOUCHER_REFUND_TO_VOUCHER');
    await s.payments.processRefund(businessId, p.id, ownerId, {
      amount: 100,
      refundMethod: 'gift_voucher',
      reason: 'Wrong size',
      idempotencyKey: `rx48-${run}-gv-rf`,
    } as never);
    expect((await sv.checkVoucher(businessId, { code })).balance).toBe(
      '200.00',
    );
  });

  it('9. expiry: an expired voucher is refused; the sweep closes it as unclaimed income', async () => {
    const issued = await sv.issueVoucher(
      businessId,
      {
        amount: 400,
        method: 'upi',
        reference: '998877665544',
        expiresOn: formatDateOnlyInTz(new Date(), TZ),
        idempotencyKey: `rx48-${run}-gv-2`,
      },
      STAFF,
    );
    expect(issued.voucher.expiresAt).toBeTruthy();
    // Past its expiry (the test moves the clock back on the row).
    await prisma.giftVoucher.updateMany({
      where: { id: issued.voucher.id, businessId },
      data: { expiresAt: new Date(Date.now() - 60_000) },
    });
    expect(
      await codeOf(
        sell(
          [CAP],
          [
            { method: 'gift_voucher', amount: 400, voucherCode: issued.code },
            { method: 'cash', amount: 125 },
          ],
        ),
      ),
    ).toBe('VOUCHER_EXPIRED');
    const listed = await sv.listVouchers(
      businessId,
      {},
      { limit: 50, offset: 0 },
    );
    expect(listed.awaitingExpiry).toBe('400.00');
    // An expiry in the past can't be set at issue.
    expect(
      await codeOf(
        sv.issueVoucher(
          businessId,
          {
            amount: 100,
            method: 'upi',
            expiresOn: '2020-01-01',
            idempotencyKey: `rx48-${run}-gv-old`,
          },
          STAFF,
        ),
      ),
    ).toBe('VOUCHER_ISSUE_INVALID');
    expect(await sv.expireOne(businessId, issued.voucher.id)).toBe(true);
    // Idempotent: closing it again does nothing.
    expect(await sv.expireOne(businessId, issued.voucher.id)).toBe(false);
    breakage += 400;
    const closed = await sv.voucherDetail(businessId, issued.voucher.id);
    expect(closed).toMatchObject({
      status: 'expired',
      balance: '0.00',
      closedAmount: '400.00',
      spendable: false,
    });
    expect(closed.entries.map((e) => e.kind)).toEqual(['issue', 'expire']);
    const after = await sv.listVouchers(
      businessId,
      {},
      { limit: 50, offset: 0 },
    );
    expect(after.awaitingExpiry).toBe('0.00');
    expect(after.liability).toBe('200.00');
  });

  it('10. void (cash back out of the drawer, MANAGER+) and replace (a lost code)', async () => {
    const issued = await sv.issueVoucher(
      businessId,
      { amount: 300, method: 'card', idempotencyKey: `rx48-${run}-gv-3` },
      STAFF,
    );
    // STAFF can't void.
    expect(
      await codeOf(
        sv.voidVoucher(
          businessId,
          issued.voucher.id,
          { settlement: 'cash', reason: 'Customer changed mind' },
          { userId: randomUUID(), role: 'staff' },
        ),
      ),
    ).toBe('ROLE_REQUIRED');
    const before = await drawer();
    const voided = await sv.voidVoucher(
      businessId,
      issued.voucher.id,
      { settlement: 'cash', reason: 'Customer changed mind' },
      OWNER,
    );
    cashNet -= 300;
    expect(voided).toMatchObject({
      status: 'voided',
      balance: '0.00',
      closedAmount: '300.00',
      voidSettlement: 'cash',
    });
    const after = await drawer();
    expect(after.payoutsTotal).toBeCloseTo(before.payoutsTotal + 300, 2);
    expect(
      await codeOf(
        sell(
          [CAP],
          [
            { method: 'gift_voucher', amount: 100, voucherCode: issued.code },
            { method: 'cash', amount: 425 },
          ],
        ),
      ),
    ).toBe('VOUCHER_NOT_ACTIVE');
    // A forfeited void is unclaimed income.
    const forfeit = await sv.issueVoucher(
      businessId,
      { amount: 150, method: 'upi', idempotencyKey: `rx48-${run}-gv-4` },
      STAFF,
    );
    await sv.voidVoucher(
      businessId,
      forfeit.voucher.id,
      { settlement: 'forfeit', reason: 'Reported stolen, not handed over' },
      OWNER,
    );
    breakage += 150;
    // Replace GV-0001 (200 left): the old code stops, the new one carries it.
    const replaced = await sv.replaceVoucher(
      businessId,
      voucherId,
      { reason: 'Customer lost the card' },
      OWNER,
    );
    expect(replaced.code).toBeTruthy();
    expect(replaced.code).not.toBe(code);
    expect(replaced.voucher).toMatchObject({
      faceValue: '200.00',
      balance: '200.00',
      replacedFromNumber: 'GV-0001',
    });
    expect(await codeOf(sv.checkVoucher(businessId, { code }))).toBe('ok');
    expect((await sv.checkVoucher(businessId, { code })).status).toBe(
      'replaced',
    );
    expect(
      await codeOf(
        sell(
          [CAP],
          [
            { method: 'gift_voucher', amount: 100, voucherCode: code },
            { method: 'cash', amount: 425 },
          ],
        ),
      ),
    ).toBe('VOUCHER_NOT_ACTIVE');
    code = replaced.code!;
    // Spend 125 of the new code.
    await sell(
      [CAP],
      [
        { method: 'gift_voucher', amount: 125, voucherCode: code },
        { method: 'cash', amount: 400 },
      ],
    );
    cashNet += 400;
    expect((await sv.checkVoucher(businessId, { code })).balance).toBe('75.00');
    // GV-0001 is closed now: its ₹300 payment can't go back onto it, and
    // never as money, but it can go to the bill's customer's store credit.
    const gv1 = await prisma.payment.findFirstOrThrow({
      where: { businessId, method: 'gift_voucher', amount: 300 },
    });
    expect(
      await codeOf(
        s.payments.processRefund(businessId, gv1.id, ownerId, {
          amount: 50,
          refundMethod: 'gift_voucher',
          reason: 'Damaged',
          idempotencyKey: `rx48-${run}-gv1-rf-v`,
        } as never),
      ),
    ).toBe('VOUCHER_NOT_ACTIVE');
    expect(
      await codeOf(
        s.payments.processRefund(businessId, gv1.id, ownerId, {
          amount: 50,
          refundMethod: 'cash',
          reason: 'Damaged',
          idempotencyKey: `rx48-${run}-gv1-rf-c`,
        } as never),
      ),
    ).toBe('VOUCHER_REFUND_TO_VOUCHER');
    const walletBefore = await wallet();
    await s.payments.processRefund(businessId, gv1.id, ownerId, {
      amount: 50,
      refundMethod: 'store_credit',
      reason: 'Damaged',
      idempotencyKey: `rx48-${run}-gv1-rf-w`,
    } as never);
    expect(await wallet()).toBe(walletBefore + 50);
  });

  it('11. money figures: stored-value tenders are not money received', async () => {
    const day = formatDateOnlyInTz(new Date(), TZ);
    const { summary } = await s.payments.getPaymentSummary(businessId, {
      from: day,
      to: day,
    });
    expect(summary.byMethod.store_credit.gross).toBe(0);
    expect(summary.byMethod.gift_voucher.gross).toBe(0);
    const t = await drawer();
    expect(t.expectedAmount).toBeCloseTo(OPENING + cashNet, 2);
  });

  it('12. books: balanced; the liabilities match the balances; unclaimed income; no output tax on stored value', async () => {
    const projector = new LedgerProjector(prisma);
    for (let i = 0; i < 10; i++) {
      const t = await projector.drain(500, {
        businessId,
        onError: (k, e) => {
          throw new Error(
            `${k}: ${e instanceof Error ? e.message : 'unknown'}`,
          );
        },
      });
      if (t.units === 0) break;
    }
    const tb = await new LedgerService(prisma).trialBalance(businessId, {
      asOf: formatDateOnlyInTz(new Date(Date.now() + 86_400_000), TZ),
    });
    expect(tb.balanced).toBe(true);
    const net = (code: string) => {
      const r = tb.rows.find((x) => x.account.code === code);
      return r ? Math.round((r.credit - r.debit) * 100) / 100 : 0;
    };
    const wallets = await prisma.customerWallet.aggregate({
      where: { businessId },
      _sum: { balance: true },
    });
    expect(net('wallet_liability')).toBeCloseTo(
      Number(wallets._sum.balance ?? 0),
      2,
    );
    const live = await prisma.giftVoucher.aggregate({
      where: { businessId, status: 'active' },
      _sum: { balance: true },
    });
    expect(net('gift_voucher_liability')).toBeCloseTo(
      Number(live._sum.balance ?? 0),
      2,
    );
    expect(net('voucher_breakage')).toBeCloseTo(breakage, 2);
    // No tax line on any stored-value entry.
    const taxed = await prisma.$queryRaw<{ n: number }[]>`
      SELECT count(*)::int AS n FROM journal_lines l
      JOIN journal_entries e ON e.id = l.entry_id AND e.business_id = l.business_id
      JOIN ledger_accounts a ON a.id = l.account_id AND a.business_id = l.business_id
      WHERE l.business_id = ${businessId}
        AND e.source_type IN ('wallet_entry', 'gift_voucher')
        AND a.code LIKE 'tax.%'`;
    expect(taxed[0].n).toBe(0);
    const entries = await prisma.journalEntry.count({
      where: {
        businessId,
        sourceType: { in: ['wallet_entry', 'gift_voucher'] },
      },
    });
    // 2 top-ups + 5 voucher sales + 2 voids + 1 expiry (the replacement posts nothing).
    expect(entries).toBe(2 + 4 + 2 + 1);
    // Re-projecting changes nothing.
    const again = await projector.drain(500, { businessId });
    expect(again.posted).toBe(0);
    expect(again.reversed).toBe(0);
  });

  it('13. Tally: the liability ledgers, GV voucher numbers, vouchers that balance', async () => {
    const accounting = new AccountingService(prisma);
    const made = await accounting.createExport(
      businessId,
      'tally',
      '2026-01-01',
      formatDateOnlyInTz(new Date(Date.now() + 86_400_000), TZ),
      { userId: ownerId },
      { planChecked: true },
    );
    const xml = (
      await accounting.downloadExport(
        businessId,
        made.id,
        { userId: ownerId },
        { provider: 'tally' },
      )
    ).buffer.toString('utf-8');
    const doc = parseXml(xml);
    const ledgers = all(doc, 'LEDGER');
    const parent = (name: string) =>
      childText(
        ledgers.find((l) => l.attrs.NAME === name),
        'PARENT',
      );
    expect(parent('Customer wallets (store credit)')).toBe(
      'Current Liabilities',
    );
    expect(parent('Gift vouchers outstanding')).toBe('Current Liabilities');
    expect(parent('Unclaimed gift vouchers')).toBe('Indirect Incomes');
    const numbers = all(doc, 'VOUCHER').map((v) =>
      childText(v, 'VOUCHERNUMBER'),
    );
    expect(numbers).toContain('GV-0001');
    expect(numbers).toContain('GV-0002/X');
    // Every voucher balances.
    for (const v of all(doc, 'VOUCHER')) {
      const amounts = all(v, 'ALLLEDGERENTRIES.LIST').map((e) =>
        Number(childText(e, 'AMOUNT') ?? 0),
      );
      const sum = amounts.reduce((t, a) => t + a, 0);
      expect(Math.abs(sum)).toBeLessThan(0.005);
    }
    expect(xml).not.toContain('9812345678');
    expect(xml).not.toContain(normalizeVoucherCode(code));
  });

  it('14. the CHECKs hold: no negative wallet, no voucher above its face value', async () => {
    const bad = await prisma.$queryRaw<{ n: number }[]>(Prisma.sql`
      SELECT (SELECT count(*) FROM customer_wallets WHERE business_id = ${businessId} AND balance < 0)
           + (SELECT count(*) FROM gift_vouchers WHERE business_id = ${businessId} AND (balance < 0 OR balance > face_value))
           AS n`);
    expect(Number(bad[0].n)).toBe(0);
    await expect(
      prisma.customerWallet.updateMany({
        where: { businessId, customerId },
        data: { balance: -1 },
      }),
    ).rejects.toThrow();
  });
});
