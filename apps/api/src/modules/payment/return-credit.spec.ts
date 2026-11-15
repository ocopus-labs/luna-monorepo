/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-return, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-argument -- fake-db rows and jest mock args are untyped */
// ORD-5: exchanges and return credit, on the in-memory money db (real
// transaction rollback, row locks, the real credit-note allocator and the
// real cash drawer):
//  - an `exchange_credit` return: one refund + GST credit note per payment,
//    method `exchange_credit`, no money out of the drawer, the value as credit;
//  - a `return_credit` payment spends it under the credit's row lock: partial
//    use leaves the rest, a racing spend can't take the same credit twice,
//    nothing goes into the drawer;
//  - tied to the business, its currency, its expiry; never offline;
//  - credit never turns into money (cash refunds of it refused);
//  - money figures leave both legs out.
jest.mock('src/modules/inventory', () => ({
  RefundRestockService: class RefundRestockService {},
}));
jest.mock('src/modules/tax', () => ({
  TaxService: class TaxService {},
  assignCreditNoteNumberInTx: jest.requireActual(
    'src/modules/tax/utils/credit-note-number',
  ).assignCreditNoteNumberInTx,
}));
jest.mock('src/modules/cash-drawer', () => ({
  CashDrawerService: class CashDrawerService {},
}));
jest.mock('./razorpay/razorpay.service', () => ({
  RazorpayService: class RazorpayService {},
}));
jest.mock('./gateways/stripe.gateway', () => ({
  StripeGateway: class StripeGateway {},
}));
jest.mock('src/modules/prisma/prisma.service', () => ({
  PrismaService: class PrismaService {},
}));
jest.mock('src/lib/common', () => ({
  ...jest.requireActual('src/lib/common/utils/idempotency.util'),
  generatePaymentNumber: () => `PAY-${Math.random().toString(36).slice(2)}`,
  generateReceiptNumber: () => 'RCPT-TEST',
  AuditLogService: class AuditLogService {},
}));

import { Logger } from '@nestjs/common';
import { PaymentService } from './payment.service';
import { CashDrawerService } from 'src/modules/cash-drawer/cash-drawer.service';
import { assignInvoiceNumberInTx } from 'src/modules/tax/utils/invoice-number';
import { foldPaymentSummary } from './payment-summary';
import {
  assertCreditCovers,
  assertCreditCustomer,
  assertCreditPaysThisSale,
  creditUsable,
} from 'src/lib/orders/return-credit';
import type { ReturnRefundRequest } from 'src/lib/orders/returns';
import {
  createFakeMoneyDb,
  type FakeMoneyDb,
} from '../../../test/helpers/fake-money-db';

const BUSINESS = {
  id: 'r-1',
  timezone: 'Asia/Kolkata',
  settings: {
    tax: { enabled: true, invoicePrefix: 'INV', financialYearStart: 4 },
  },
};

const newOrder = (id: string, total: number, businessId = 'r-1') => ({
  id,
  businessId,
  orderNumber: `ORD-${id}`,
  paymentStatus: 'pending',
  status: 'active',
  balanceDue: total,
  invoiceNumber: null,
  pricing: { subtotal: total, taxRate: 0, taxAmount: 0, total },
});

const paidOrder = (overrides: Record<string, unknown> = {}) => ({
  id: 'o-src',
  businessId: 'r-1',
  orderNumber: 'ORD-src',
  paymentStatus: 'paid',
  status: 'completed',
  balanceDue: 0,
  invoiceNumber: 'INV2627/000007',
  pricing: { subtotal: 100, taxRate: 0, taxAmount: 0, total: 100 },
  ...overrides,
});

const credit = (overrides: Record<string, unknown> = {}) => ({
  id: 'cr-1',
  businessId: 'r-1',
  orderId: 'o-src',
  currency: 'INR',
  creditAmount: 100,
  creditBalance: 100,
  creditExpiresAt: null,
  ...overrides,
});

const OPEN_DRAWER = {
  id: 'd-open',
  businessId: 'r-1',
  status: 'open',
  openingAmount: 1000,
};

function setup(
  seed: {
    orders?: any[];
    payments?: any[];
    salesReturns?: any[];
  } = {},
) {
  const db: FakeMoneyDb = createFakeMoneyDb({
    orders: seed.orders ?? [
      paidOrder(),
      newOrder('o-1', 60),
      newOrder('o-2', 80),
    ],
    payments: seed.payments ?? [],
    salesReturns: seed.salesReturns ?? [credit()],
    restaurants: [BUSINESS, { id: 'r-2', settings: {} }],
    cashDrawerSessions: [OPEN_DRAWER],
  });
  const cashDrawer = new CashDrawerService(db.client);
  const drawerSpy = jest.spyOn(cashDrawer, 'recordTransaction');
  const service = new PaymentService(
    db.client,
    {
      generateInvoiceNumberInTx: (tx: never, id: string) =>
        assignInvoiceNumberInTx(tx, id),
    } as never,
    cashDrawer,
    {} as never,
    {} as never,
  );
  return { db, service, drawerSpy };
}

let seq = 0;
const creditPay = (
  orderId: string,
  amount: number,
  returnCreditId: string | undefined = 'cr-1',
) => ({
  orderId,
  amount,
  method: 'return_credit' as const,
  ...(returnCreditId && { returnCreditId }),
  idempotencyKey: `k-credit-${++seq}`,
});

const codeOf = async (p: Promise<unknown>) => {
  try {
    await p;
    return 'resolved';
  } catch (e: any) {
    return e?.response?.code ?? e?.message;
  }
};

beforeEach(() => {
  jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
  jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
});
afterEach(() => jest.restoreAllMocks());

describe('a return_credit payment spends the credit under its lock', () => {
  it('settles the bill, decrements the credit, records the spend; no drawer entry', async () => {
    const { db, service, drawerSpy } = setup();
    const res = await service.createPayment(
      'r-1',
      'staff-1',
      creditPay('o-1', 60),
    );
    expect(res.orderPaymentStatus).toBe('paid');
    expect((res as { drawerRecorded?: boolean }).drawerRecorded).toBeUndefined();
    expect(drawerSpy).not.toHaveBeenCalled();
    expect(db.salesReturns[0].creditBalance).toBe(40);
    expect(db.creditRedemptions).toEqual([
      expect.objectContaining({
        businessId: 'r-1',
        returnId: 'cr-1',
        orderId: 'o-1',
        paymentId: res.payment.id,
        amount: 60,
        balanceAfter: 40,
      }),
    ]);
    // The order lock first, then the credit's.
    expect(db.lockLog.slice(0, 2)).toEqual(['orders', 'sales_returns']);
    const p = db.payments.find((x) => x.id === res.payment.id)!;
    expect(p.method).toBe('return_credit');
    expect(p.receipt.returnCreditId).toBe('cr-1');
  });

  it('partial use leaves the remainder for a later sale; spent out, it is refused', async () => {
    const { db, service } = setup({
      orders: [
        paidOrder(),
        newOrder('o-1', 60),
        newOrder('o-2', 40),
        newOrder('o-3', 10),
      ],
    });
    await service.createPayment('r-1', 's', creditPay('o-1', 60));
    await service.createPayment('r-1', 's', creditPay('o-2', 40));
    expect(db.salesReturns[0].creditBalance).toBe(0);
    expect(
      await codeOf(service.createPayment('r-1', 's', creditPay('o-3', 10))),
    ).toBe('RETURN_CREDIT_INSUFFICIENT');
    expect(db.orders.find((o) => o.id === 'o-3')!.paymentStatus).toBe(
      'pending',
    );
  });

  it('a credit smaller than the bill pays part; the rest is paid another way', async () => {
    const { db, service } = setup({
      orders: [paidOrder(), newOrder('o-1', 150)],
    });
    const res = await service.createPayment(
      'r-1',
      's',
      creditPay('o-1', 100),
    );
    expect(res.orderPaymentStatus).toBe('partial');
    expect(res.remainingBalance).toBe(50);
    expect(db.salesReturns[0].creditBalance).toBe(0);
  });

  it('asking for more than the balance is refused and nothing is written', async () => {
    const { db, service } = setup({
      orders: [paidOrder(), newOrder('o-1', 150)],
    });
    expect(
      await codeOf(service.createPayment('r-1', 's', creditPay('o-1', 120))),
    ).toBe('RETURN_CREDIT_INSUFFICIENT');
    expect(db.payments).toHaveLength(0);
    expect(db.creditRedemptions).toHaveLength(0);
    expect(db.salesReturns[0].creditBalance).toBe(100);
  });

  it('double spend: a racing spend that commits while we wait for the lock leaves us only its remainder', async () => {
    const { db, service } = setup();
    // Another till spends 80 of the credit and commits before our lock.
    db.onLock('sales_returns', () => {
      db.salesReturns[0].creditBalance = 20;
      db.creditRedemptions.push({
        id: 'rcr-other',
        returnId: 'cr-1',
        paymentId: 'p-other',
        amount: 80,
      });
    });
    expect(
      await codeOf(service.createPayment('r-1', 's', creditPay('o-1', 60))),
    ).toBe('RETURN_CREDIT_INSUFFICIENT');
    // Our payment rolled back; the winner's spend stands.
    expect(db.payments).toHaveLength(0);
    expect(db.salesReturns[0].creditBalance).toBe(20);
    expect(db.creditRedemptions.map((r) => r.paymentId)).toEqual(['p-other']);
    expect(db.orders.find((o) => o.id === 'o-1')!.paymentStatus).toBe(
      'pending',
    );
  });

  it('idempotent replay: the same key twice spends the credit once; the same key on another credit is a 409', async () => {
    const { db, service } = setup({
      orders: [paidOrder(), newOrder('o-1', 60)],
      salesReturns: [credit(), credit({ id: 'cr-2' })],
    });
    const body = { ...creditPay('o-1', 60), idempotencyKey: 'k-replay' };
    const first = await service.createPayment('r-1', 's', body);
    const again: any = await service.createPayment('r-1', 's', body);
    expect(again.idempotentReplay).toBe(true);
    expect(again.payment.id).toBe(first.payment.id);
    expect(db.payments).toHaveLength(1);
    expect(db.creditRedemptions).toHaveLength(1);
    expect(db.salesReturns[0].creditBalance).toBe(40);
    expect(
      await codeOf(
        service.createPayment('r-1', 's', { ...body, returnCreditId: 'cr-2' }),
      ),
    ).toBe('IDEMPOTENCY_KEY_REUSED');
    expect(db.salesReturns[1].creditBalance).toBe(100);
  });

  it('idempotent replay that lands while waiting for the order lock: no second spend', async () => {
    const { db, service } = setup({
      orders: [paidOrder(), newOrder('o-1', 60)],
    });
    const body = { ...creditPay('o-1', 60), idempotencyKey: 'k-race' };
    await service.createPayment('r-1', 's', body);
    // A resend whose fast-path check missed the committed row: the re-check
    // under the order lock replays it.
    const real = db.client.payment.findFirst;
    let calls = 0;
    db.client.payment.findFirst = (args: any) =>
      args?.where?.idempotencyKey === 'k-race' && calls++ === 0
        ? Promise.resolve(null)
        : real(args);
    const again: any = await service.createPayment('r-1', 's', body);
    db.client.payment.findFirst = real;
    expect(again.idempotentReplay).toBe(true);
    expect(db.creditRedemptions).toHaveLength(1);
    expect(db.salesReturns[0].creditBalance).toBe(40);
  });

  it('refunds onto the credit are bounded by what the payment spent', async () => {
    const { db, service } = setup({
      orders: [paidOrder(), newOrder('o-1', 150)],
    });
    const paid = await service.createPayment('r-1', 's', creditPay('o-1', 100));
    const refund = (amount: number, key: string) =>
      service.processRefund('r-1', paid.payment.id, 'mgr-1', {
        amount,
        refundMethod: 'return_credit',
        idempotencyKey: key,
      } as never);
    await refund(40, 'k-r40');
    expect(db.salesReturns[0].creditBalance).toBe(40);
    await refund(60, 'k-r60');
    expect(db.salesReturns[0].creditBalance).toBe(100);
    expect(await codeOf(refund(1, 'k-r1'))).toBe('Payment is already fully refunded');
    expect(db.salesReturns[0].creditBalance).toBe(100);
  });

  it('one return credit per instant sale, in whole paise', async () => {
    const { service } = setup();
    await expect(
      service.prepareInstantSale('r-1', {
        payments: [
          { method: 'return_credit', amount: 30, returnCreditId: 'cr-1' },
          { method: 'return_credit', amount: 30, returnCreditId: 'cr-2' },
        ],
      }),
    ).rejects.toMatchObject({
      response: { code: 'RETURN_CREDIT_TENDER_INVALID' },
    });
    expect(
      await codeOf(
        service.createPayment('r-1', 's', creditPay('o-1', 10.005)),
      ),
    ).toBe('RETURN_CREDIT_TENDER_INVALID');
  });

  it('CQ-14: pays for the same customer, refuses another customer, keeps the remainder', async () => {
    const same = setup({
      orders: [
        paidOrder({ customerId: 'c-1' }),
        { ...newOrder('o-1', 60), customerId: 'c-1' },
      ],
    });
    await same.service.createPayment('r-1', 's', creditPay('o-1', 60));
    expect(same.db.salesReturns[0].creditBalance).toBe(40);
    // The sale's row is locked before the credit's (the payment's lock);
    // F-15: the customer check reads under it, no second lock or read.
    const creditAt = same.db.lockLog.indexOf('sales_returns');
    expect(same.db.lockLog.slice(0, creditAt)).toContain('orders');
    expect(same.db.lockLog.slice(creditAt + 1)).not.toContain('orders');

    const other = setup({
      orders: [
        paidOrder({ customerId: 'c-1' }),
        { ...newOrder('o-1', 60), customerId: 'c-2' },
      ],
    });
    expect(
      await codeOf(
        other.service.createPayment('r-1', 's', creditPay('o-1', 60)),
      ),
    ).toBe('RETURN_CREDIT_OTHER_CUSTOMER');
    // Refused under the lock: nothing spent, no payment kept.
    expect(other.db.salesReturns[0].creditBalance).toBe(100);
    expect(other.db.creditRedemptions).toHaveLength(0);
    expect(other.db.payments).toHaveLength(0);

    // A customer's credit on a sale with no customer: refused too.
    const anonymous = setup({
      orders: [paidOrder({ customerId: 'c-1' }), newOrder('o-1', 60)],
    });
    expect(
      await codeOf(anonymous.service.createPayment('r-1', 's', creditPay('o-1', 60))),
    ).toBe('RETURN_CREDIT_OTHER_CUSTOMER');
    expect(anonymous.db.salesReturns[0].creditBalance).toBe(100);

    // A bearer slip (the credit's bill had no customer) pays for anyone.
    const bearer = setup({
      orders: [paidOrder(), { ...newOrder('o-1', 60), customerId: 'c-2' }],
    });
    await bearer.service.createPayment('r-1', 's', creditPay('o-1', 60));
    expect(bearer.db.salesReturns[0].creditBalance).toBe(40);
  });

  it('CQ-14 / F-15: the credit lock reads its bill’s customer in the same statement, locking only the credit', async () => {
    const { db, service } = setup({
      orders: [
        paidOrder({ customerId: 'c-1' }),
        { ...newOrder('o-1', 60), customerId: 'c-1' },
      ],
    });
    const raw = jest.spyOn(db.client as any, '$queryRawUnsafe');
    const findMany = jest.spyOn(db.client.order as any, 'findMany');
    await service.createPayment('r-1', 's', creditPay('o-1', 60));
    const creditLock = raw.mock.calls.find(([sql]) =>
      String(sql).includes('"sales_returns"'),
    );
    expect(creditLock).toBeDefined();
    const [sql, creditId, businessId] = creditLock as unknown[];
    expect(sql).toMatch(
      /LEFT JOIN "orders" o ON o\."id" = sr\."order_id" AND o\."business_id" = sr\."business_id"/,
    );
    expect(sql).toMatch(/sr\."business_id" = \$2/);
    expect(sql).toMatch(/FOR UPDATE OF sr$/);
    expect([creditId, businessId]).toEqual(['cr-1', 'r-1']);
    // No separate read of the two bills any more.
    expect(findMany).not.toHaveBeenCalled();
  });

  it('CQ-14: assertCreditPaysThisSale fails closed without the credit’s bill', () => {
    const credit = { order_id: 'o-src', bill_id: 'o-src', bill_customer_id: 'c-1' };
    expect(() =>
      assertCreditPaysThisSale(credit, { id: 'o-sale', customerId: 'c-1' }),
    ).not.toThrow();
    const code = (fn: () => void) => {
      try {
        fn();
        return 'ok';
      } catch (e: any) {
        return e?.response?.code;
      }
    };
    expect(
      code(() => assertCreditPaysThisSale(credit, { id: 'o-src', customerId: 'c-1' })),
    ).toBe('RETURN_CREDIT_SAME_ORDER');
    expect(
      code(() => assertCreditPaysThisSale(credit, { id: 'o-sale', customerId: 'c-2' })),
    ).toBe('RETURN_CREDIT_OTHER_CUSTOMER');
    expect(
      code(() => assertCreditPaysThisSale(credit, { id: 'o-sale', customerId: null })),
    ).toBe('RETURN_CREDIT_OTHER_CUSTOMER');
    // The credit's bill can't be read: not found, never a bearer slip.
    expect(
      code(() =>
        assertCreditPaysThisSale(
          { order_id: 'o-src', bill_id: null, bill_customer_id: null },
          { id: 'o-sale', customerId: null },
        ),
      ),
    ).toBe('RETURN_CREDIT_NOT_FOUND');
    // A bearer slip pays for anyone.
    expect(
      code(() =>
        assertCreditPaysThisSale(
          { order_id: 'o-src', bill_id: 'o-src', bill_customer_id: null },
          { id: 'o-sale', customerId: 'c-9' },
        ),
      ),
    ).toBe('ok');
  });

  it('CQ-14: assertCreditCustomer', () => {
    expect(() => assertCreditCustomer('c-1', 'c-1')).not.toThrow();
    expect(() => assertCreditCustomer(null, 'c-1')).not.toThrow();
    expect(() => assertCreditCustomer(null, null)).not.toThrow();
    expect(() => assertCreditCustomer('c-1', null)).toThrow(
      expect.objectContaining({
        response: expect.objectContaining({ code: 'RETURN_CREDIT_OTHER_CUSTOMER' }),
      }),
    );
    expect(() => assertCreditCustomer('c-1', 'c-2')).toThrow(
      expect.objectContaining({
        response: expect.objectContaining({
          code: 'RETURN_CREDIT_OTHER_CUSTOMER',
        }),
      }),
    );
  });

  it('is tied to the business: another business’s credit is not found', async () => {
    const { db, service } = setup({
      orders: [paidOrder(), newOrder('o-1', 60)],
      salesReturns: [credit({ businessId: 'r-2' })],
    });
    expect(
      await codeOf(service.createPayment('r-1', 's', creditPay('o-1', 60))),
    ).toBe('RETURN_CREDIT_NOT_FOUND');
    expect(db.salesReturns[0].creditBalance).toBe(100);
  });

  it('refuses an expired credit, another currency, and the bill the credit came from', async () => {
    const expired = setup({
      salesReturns: [credit({ creditExpiresAt: new Date('2020-01-01') })],
    });
    expect(
      await codeOf(
        expired.service.createPayment('r-1', 's', creditPay('o-1', 60)),
      ),
    ).toBe('RETURN_CREDIT_EXPIRED');
    const usd = setup({ salesReturns: [credit({ currency: 'USD' })] });
    expect(
      await codeOf(usd.service.createPayment('r-1', 's', creditPay('o-1', 60))),
    ).toBe('RETURN_CREDIT_CURRENCY_MISMATCH');
    const same = setup({
      orders: [newOrder('o-1', 60)],
      salesReturns: [credit({ orderId: 'o-1' })],
    });
    expect(
      await codeOf(
        same.service.createPayment('r-1', 's', creditPay('o-1', 60)),
      ),
    ).toBe('RETURN_CREDIT_SAME_ORDER');
  });

  it('needs its credit id, carries no tip or cash, and is never split', async () => {
    const { service } = setup();
    expect(
      await codeOf(
        service.createPayment('r-1', 's', creditPay('o-1', 60, '')),
      ),
    ).toBe('RETURN_CREDIT_ID_REQUIRED');
    expect(
      await codeOf(
        service.createPayment('r-1', 's', {
          ...creditPay('o-1', 50),
          tipAmount: 10,
        }),
      ),
    ).toBe('RETURN_CREDIT_TENDER_INVALID');
    expect(
      await codeOf(
        service.createPayment('r-1', 's', {
          orderId: 'o-1',
          amount: 60,
          method: 'upi',
          returnCreditId: 'cr-1',
          idempotencyKey: 'k-upi-cr',
        }),
      ),
    ).toBe('RETURN_CREDIT_TENDER_INVALID');
    expect(
      await codeOf(
        service.createSplitPayment('r-1', 's', {
          orderId: 'o-1',
          idempotencyKey: 'k-split',
          payments: [
            { method: 'return_credit', amount: 30 },
            { method: 'upi', amount: 30 },
          ],
        } as never),
      ),
    ).toBe('RETURN_CREDIT_TENDER_INVALID');
  });

  it('is refused from a synced (offline) command: credits are server-held', async () => {
    const { db, service } = setup();
    expect(
      await codeOf(
        service.createPayment(
          'r-1',
          's',
          creditPay('o-1', 60),
          undefined,
          { online: false, fields: {} } as never,
        ),
      ),
    ).toBe('OFFLINE_RETURN_CREDIT_NOT_ALLOWED');
    expect(db.salesReturns[0].creditBalance).toBe(100);
  });

  it('an instant sale tender carries its credit id through to the payment', async () => {
    const { service } = setup();
    await expect(
      service.prepareInstantSale('r-1', {
        payments: [{ method: 'return_credit', amount: 60 }],
      }),
    ).rejects.toMatchObject({ response: { code: 'RETURN_CREDIT_ID_REQUIRED' } });
    await expect(
      service.prepareInstantSale(
        'r-1',
        { payments: [{ method: 'return_credit', amount: 60, returnCreditId: 'cr-1' }] },
        undefined,
        { online: true, fields: {} } as never,
      ),
    ).rejects.toMatchObject({
      response: { code: 'OFFLINE_RETURN_CREDIT_NOT_ALLOWED' },
    });
    await expect(
      service.prepareInstantSale('r-1', {
        payments: [{ method: 'return_credit', amount: 60, returnCreditId: 'cr-1' }],
      }),
    ).resolves.toBeUndefined();
  });
});

// ── The exchange return (RETURN_REFUNDS port) ───────────────────────────

const pay = (overrides: Record<string, unknown> = {}) => ({
  id: 'p-1',
  businessId: 'r-1',
  orderId: 'o-src',
  orderNumber: 'ORD-src',
  paymentNumber: 'PAY-1',
  amount: 100,
  method: 'cash',
  status: 'completed',
  refunds: [],
  ...overrides,
});

const returnReq = (
  overrides: Partial<ReturnRefundRequest> = {},
): ReturnRefundRequest => ({
  businessId: 'r-1',
  staffId: 'mgr-1',
  orderId: 'o-src',
  order: { ...paidOrder(), invoicedAt: null },
  returnId: 'ret-1',
  amount: 70,
  taxable: overrides.amount ?? 66.67,
  tax: overrides.amount ? 0 : 3.33,
  refundMethod: 'exchange_credit',
  restock: [],
  ...overrides,
});

describe('an exchange_credit return', () => {
  // The credit-note number carries the FY of the real clock (INV2627/…);
  // pin it (only Date) so this doesn't break on 1 April 2027.
  beforeEach(() => {
    jest.useFakeTimers({
      now: new Date('2026-10-25T10:00:00Z'),
      advanceTimers: true,
      doNotFake: [
        'nextTick',
        'setImmediate',
        'clearImmediate',
        'setTimeout',
        'clearTimeout',
        'setInterval',
        'clearInterval',
        'queueMicrotask',
        'hrtime',
        'performance',
      ],
    });
  });
  afterEach(() => {
    jest.useRealTimers();
  });

  it('issues ONE GST credit note for the return (QA-F1 RCP-5), no money out, the value as credit', async () => {
    const { db, service, drawerSpy } = setup({
      orders: [paidOrder()],
      payments: [
        pay({ id: 'p-cash', amount: 60 }),
        pay({ id: 'p-upi', paymentNumber: 'PAY-2', amount: 40, method: 'upi' }),
      ],
    });
    const out = await db.client.$transaction((tx: any) =>
      service.refundReturnTx(tx, returnReq()),
    );
    expect(out.creditAmount).toBe(70);
    expect(out.drawerRecorded).toBeUndefined();
    expect(drawerSpy).not.toHaveBeenCalled();
    expect(out.refunds.map((r) => [r.paymentId, r.amount, r.method])).toEqual(
      [
        ['p-cash', 60, 'exchange_credit'],
        ['p-upi', 10, 'exchange_credit'],
      ],
    );
    // GST-correct: one return, one note, numbered in the credit-note series
    // and carrying the returned goods' own taxable value and tax.
    expect(out.refunds.map((r) => r.creditNoteNumber)).toEqual([
      'INV2627/C000001',
      null,
    ]);
    const rows = db.refunds.map((r) => [
      r.method,
      Number(r.creditNoteAmount),
      Number(r.creditNoteTaxable),
      Number(r.creditNoteTax),
    ]);
    expect(rows).toEqual([
      ['exchange_credit', 70, 66.67, 3.33],
      ['exchange_credit', 0, 0, 0],
    ]);
    expect(out.orderPaymentStatus).toBe('partially_refunded');
  });

  it('works on a bill paid through a gateway (no gateway call: no money goes back)', async () => {
    const { db, service } = setup({
      orders: [paidOrder()],
      payments: [
        pay({
          id: 'p-rzp',
          method: 'upi',
          gateway: 'razorpay',
          gatewayType: 'razorpay',
          gatewayPaymentId: 'pay_1',
        }),
      ],
    });
    const out = await db.client.$transaction((tx: any) =>
      service.refundReturnTx(tx, returnReq({ amount: 30 })),
    );
    expect(out.refunds[0]).toMatchObject({
      method: 'exchange_credit',
      amount: 30,
    });
    expect(out.creditAmount).toBe(30);
  });

  it('a bill paid with return credit, returned to its original payments: credit comes back as credit, cash as cash', async () => {
    const { db, service, drawerSpy } = setup({
      orders: [paidOrder()],
      payments: [
        pay({ id: 'p-credit', amount: 70, method: 'return_credit' }),
        pay({ id: 'p-cash', paymentNumber: 'PAY-2', amount: 30 }),
      ],
    });
    const out = await db.client.$transaction((tx: any) =>
      service.refundReturnTx(
        tx,
        returnReq({ amount: 100, refundMethod: 'original' }),
      ),
    );
    expect(out.refunds.map((r) => [r.paymentId, r.method])).toEqual([
      ['p-credit', 'exchange_credit'],
      ['p-cash', 'cash'],
    ]);
    expect(out.creditAmount).toBe(70);
    expect(drawerSpy).toHaveBeenCalledTimes(1);
  });

  it('credit never turns into money: cash reaching a return_credit payment is refused, money payments go first', async () => {
    const { db, service } = setup({
      orders: [paidOrder()],
      payments: [
        pay({ id: 'p-credit', amount: 70, method: 'return_credit' }),
        pay({ id: 'p-cash', paymentNumber: 'PAY-2', amount: 30 }),
      ],
    });
    // Up to what the cash payment holds: fine, and it is the one refunded.
    const out = await db.client.$transaction((tx: any) =>
      service.refundReturnTx(
        tx,
        returnReq({ amount: 30, refundMethod: 'cash' }),
      ),
    );
    expect(out.refunds.map((r) => r.paymentId)).toEqual(['p-cash']);
    await expect(
      db.client.$transaction((tx: any) =>
        service.refundReturnTx(
          tx,
          returnReq({ amount: 10, refundMethod: 'cash', returnId: 'ret-2' }),
        ),
      ),
    ).rejects.toMatchObject({
      response: { code: 'RETURN_CREDIT_REFUND_AS_CREDIT' },
    });
  });

  it('a plain refund of a return_credit payment goes back onto its credit, never out as money', async () => {
    const { db, service, drawerSpy } = setup({
      orders: [paidOrder(), newOrder('o-1', 150)],
    });
    // An open bill part-paid with 100 of credit; the customer walks away.
    const paid = await service.createPayment('r-1', 's', creditPay('o-1', 100));
    expect(db.salesReturns[0].creditBalance).toBe(0);
    for (const refundMethod of ['cash', 'other', 'upi']) {
      expect(
        await codeOf(
          service.processRefund('r-1', paid.payment.id, 'mgr-1', {
            amount: 100,
            refundMethod,
            reason: 'walked away',
            idempotencyKey: `k-ref-${refundMethod}`,
          } as never),
        ),
      ).toBe('RETURN_CREDIT_REFUND_AS_CREDIT');
    }
    await service.processRefund('r-1', paid.payment.id, 'mgr-1', {
      amount: 100,
      refundMethod: 'return_credit',
      reason: 'walked away',
      idempotencyKey: 'k-ref-credit',
    } as never);
    expect(db.salesReturns[0].creditBalance).toBe(100);
    expect(drawerSpy).not.toHaveBeenCalled();
    expect(db.refunds.at(-1)).toMatchObject({ method: 'return_credit' });
    // Only a return-credit payment can be refunded onto a credit.
    const cash = setup({
      orders: [paidOrder()],
      payments: [pay({ id: 'p-cash' })],
    });
    expect(
      await codeOf(
        cash.service.processRefund('r-1', 'p-cash', 'mgr-1', {
          amount: 10,
          refundMethod: 'return_credit',
          idempotencyKey: 'k-ref-cash-credit',
        } as never),
      ),
    ).toBe('RETURN_CREDIT_REFUND_AS_CREDIT');
  });

  it('returnRefundMethodFor', () => {
    const f = PaymentService.returnRefundMethodFor;
    expect(f('cash', 'original')).toBe('cash');
    expect(f('upi', 'cash')).toBe('cash');
    expect(f('upi', 'exchange_credit')).toBe('exchange_credit');
    expect(f('return_credit', 'original')).toBe('exchange_credit');
    expect(f('return_credit', 'exchange_credit')).toBe('exchange_credit');
    expect(() => f('return_credit', 'cash')).toThrow();
    expect(() => f('return_credit', 'other')).toThrow();
  });
});

describe('money figures leave both legs out', () => {
  it('payment summary: return_credit payments and exchange_credit refunds are not money', () => {
    const s = foldPaymentSummary({
      from: '2026-10-25',
      to: '2026-10-25',
      timeZone: 'Asia/Kolkata',
      currency: 'INR',
      asOf: 'now',
      payments: [
        { method: 'cash', status: 'partially_refunded', count: 1, amountMinor: 10000 },
        { method: 'return_credit', status: 'completed', count: 1, amountMinor: 10000 },
        { method: 'cash', status: 'completed', count: 1, amountMinor: 2000 },
      ],
      refunds: [{ method: 'exchange_credit', count: 1, amountMinor: 10000 }],
      selfReport: { count: 0, amountMinor: 0 },
      pendingRefundMinor: 0,
    });
    // Cash 100 for the shirt, 20 more in cash on the exchange: 120 in.
    expect(s.grossAmount).toBe(120);
    expect(s.refundedAmount).toBe(0);
    expect(s.netAmount).toBe(120);
    expect(s.settledCount).toBe(2);
    expect(s.byMethod.cash.net).toBe(120);
    expect(s.byMethod.other.refunds).toBe(0);
    expect(s.byMethod.return_credit.gross).toBe(0);
  });
});

describe('return-credit rules (pure)', () => {
  const now = new Date('2026-10-25T10:00:00Z');
  it('assertCreditCovers', () => {
    const c = { currency: 'INR', creditBalance: 50, expiresAt: null };
    expect(() =>
      assertCreditCovers(c, { amount: 50, currency: 'INR', now }),
    ).not.toThrow();
    expect(() =>
      assertCreditCovers(c, { amount: 50.01, currency: 'INR', now }),
    ).toThrow();
    expect(() =>
      assertCreditCovers(
        { ...c, expiresAt: new Date('2026-10-25T09:59:59Z') },
        { amount: 1, currency: 'INR', now },
      ),
    ).toThrow();
  });
  it('creditUsable', () => {
    expect(creditUsable({ creditBalance: 1, expiresAt: null }, now)).toBe(true);
    expect(creditUsable({ creditBalance: 0, expiresAt: null }, now)).toBe(
      false,
    );
    expect(
      creditUsable(
        { creditBalance: 5, expiresAt: new Date('2026-10-26') },
        now,
      ),
    ).toBe(true);
  });
});
