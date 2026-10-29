/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-return, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-argument -- fake-db rows and jest mock args are untyped */
/**
 * Refunds give back what the charge's promotions created (BE-CUS-21), in the
 * refund's own transaction:
 *  - loyalty is settled (`settleRefundsTx`: earn reversed and points given
 *    back pro rata) after the refund row is written, in the same transaction;
 *  - a bill refunded IN FULL gives its coupon use back (`order_refunded`);
 *    a partial refund keeps it, until the refunds add up to the whole bill;
 *  - with no loyalty service wired the refund still goes through.
 * The real coupon release helper writes to small in-memory coupon tables.
 */
jest.mock('src/modules/inventory', () => ({
  RefundRestockService: class RefundRestockService {},
}));
jest.mock('./razorpay/razorpay.service', () => ({
  RazorpayService: class RazorpayService {},
}));
jest.mock('./gateways/stripe.gateway', () => ({
  StripeGateway: class StripeGateway {},
}));
jest.mock('src/modules/tax', () => ({
  TaxService: class TaxService {},
  // ORD-4: the payment service takes the credit-note allocator from the barrel.
  assignCreditNoteNumberInTx: jest.requireActual(
    'src/modules/tax/utils/credit-note-number',
  ).assignCreditNoteNumberInTx,
}));
jest.mock('src/modules/cash-drawer', () => ({
  CashDrawerService: class CashDrawerService {},
}));
jest.mock('src/modules/loyalty/loyalty.service', () => ({
  LoyaltyService: class LoyaltyService {},
}));
jest.mock('src/modules/prisma/prisma.service', () => ({
  PrismaService: class PrismaService {},
}));
jest.mock('src/lib/common', () => ({
  ...jest.requireActual('src/lib/common/utils/idempotency.util'),
  generatePaymentNumber: () => 'PAY-TEST',
  generateReceiptNumber: () => 'RCPT-TEST',
}));

import { Logger } from '@nestjs/common';
import { PaymentService } from './payment.service';
import { createFakeMoneyDb } from '../../../test/helpers/fake-money-db';

const TERMS = {
  couponId: 'cp-1',
  code: 'SAVE20',
  type: 'flat',
  value: 20,
  maxDiscount: null,
  minOrderValue: 0,
};

const seedOrder = (extra: Record<string, unknown> = {}) => ({
  id: 'o-1',
  businessId: 'r-1',
  orderNumber: 'ORD-1',
  paymentStatus: 'paid',
  status: 'completed',
  balanceDue: 0,
  invoiceNumber: null,
  customerId: 'cust-1',
  pricing: {
    subtotal: 120,
    discountType: 'fixed',
    discountValue: 20,
    discountAmount: 20,
    taxRate: 0,
    taxAmount: 0,
    total: 100,
    coupon: TERMS,
  },
  discountsApplied: [
    {
      id: 'd-1',
      couponId: 'cp-1',
      code: 'SAVE20',
      type: 'fixed',
      value: 20,
      amount: 20,
    },
  ],
  ...extra,
});

const payment = () => ({
  id: 'p-1',
  businessId: 'r-1',
  orderId: 'o-1',
  orderNumber: 'ORD-1',
  paymentNumber: 'PAY-1',
  amount: 100,
  method: 'cash',
  status: 'completed',
  refunds: [],
});

/** A Razorpay UPI payment: refunds go back through the gateway. */
const gatewayPayment = () => ({
  ...payment(),
  method: 'upi',
  gateway: 'razorpay',
  gatewayType: 'razorpay',
  gatewayPaymentId: 'pay_rzp_1',
});

function setup(
  opts: { order?: any; withLoyalty?: boolean; gateway?: boolean } = {},
) {
  const db = createFakeMoneyDb({
    orders: [opts.order ?? seedOrder()],
    payments: [opts.gateway ? gatewayPayment() : payment()],
    restaurants: [{ id: 'r-1', settings: {} }],
  });

  // Number every transaction; `txNow()` is the one a write happens in.
  let txSeq = 0;
  let current: number | null = null;
  const realTx = db.client.$transaction;
  db.client.$transaction = async (cb: any) => {
    current = ++txSeq;
    try {
      return await realTx(cb);
    } finally {
      current = null;
    }
  };
  const txNow = () => current;
  const refundWrites: Array<{ tx: number | null; id: string }> = [];
  const realRefundCreate = db.client.refund.create;
  db.client.refund.create = async (args: any) => {
    const row = await realRefundCreate(args);
    refundWrites.push({ tx: txNow(), id: row.id });
    return row;
  };

  // The completing write of a gateway refund (pending → completed).
  const completions: Array<{ tx: number | null }> = [];
  const realRefundUpdateMany = db.client.refund.updateMany;
  db.client.refund.updateMany = (args: any) => {
    if (args.data?.status === 'completed') completions.push({ tx: txNow() });
    return realRefundUpdateMany(args);
  };
  // Savepoints are raw SQL; the fake only records them (and their tx).
  const rawSql: Array<{ sql: string; tx: number | null }> = [];
  db.client.$executeRawUnsafe = jest.fn((sql: string) => {
    rawSql.push({ sql, tx: txNow() });
    return Promise.resolve(0);
  });
  const razorpay = {
    findRefundByKeyForBusiness: jest.fn().mockResolvedValue(null),
    createRefundForBusiness: jest
      .fn()
      .mockResolvedValue({ id: 'rfnd_1', status: 'processed' }),
  };

  const redemptions = [
    {
      id: 'cr-1',
      businessId: 'r-1',
      couponId: 'cp-1',
      orderId: 'o-1',
      releasedAt: null as Date | null,
      releaseReason: null as string | null,
    },
  ];
  const coupon = { id: 'cp-1', businessId: 'r-1', redemptionCount: 1 };
  const couponWrites: Array<{ tx: number | null }> = [];
  const isLive = (where: any) => (r: any) =>
    r.businessId === where.businessId &&
    (where.orderId === undefined || r.orderId === where.orderId) &&
    (where.id === undefined || r.id === where.id) &&
    r.releasedAt == null;
  db.client.couponRedemption = {
    findMany: ({ where }: any) =>
      Promise.resolve(redemptions.filter(isLive(where))),
    updateMany: ({ where, data }: any) => {
      const rows = redemptions.filter(isLive(where));
      rows.forEach((r) => Object.assign(r, data));
      couponWrites.push({ tx: txNow() });
      return Promise.resolve({ count: rows.length });
    },
  };
  db.client.coupon = {
    updateMany: ({ where, data }: any) => {
      const hit =
        where.id === coupon.id &&
        where.businessId === coupon.businessId &&
        coupon.redemptionCount > (where.redemptionCount?.gt ?? -Infinity);
      if (hit) coupon.redemptionCount -= data.redemptionCount.decrement;
      couponWrites.push({ tx: txNow() });
      return Promise.resolve({ count: hit ? 1 : 0 });
    },
  };

  const settled: Array<{ tx: number | null; refundRows: number }> = [];
  const loyalty = {
    settleRefundsTx: jest.fn(() => {
      settled.push({ tx: txNow(), refundRows: db.refunds.length });
      return Promise.resolve({ reversed: null, released: 0 });
    }),
  };
  const service = new PaymentService(
    db.client,
    {
      generateInvoiceNumber: jest.fn().mockRejectedValue(new Error('off')),
      generateInvoiceNumberInTx: jest.fn().mockResolvedValue(null),
    } as never,
    {
      recordTransaction: jest.fn().mockResolvedValue(true),
      hasOpenSession: jest.fn().mockResolvedValue(true),
      usesDrawers: jest.fn().mockResolvedValue(true),
    } as never,
    razorpay as never,
    undefined,
    undefined,
    undefined,
    opts.withLoyalty === false ? undefined : (loyalty as never),
  );
  return {
    db,
    service,
    loyalty,
    settled,
    refundWrites,
    redemptions,
    coupon,
    couponWrites,
    rawSql,
    completions,
    razorpay,
  };
}

let keySeq = 0;
const cash = (amount: number) =>
  ({
    amount,
    reason: 'customer complaint',
    refundMethod: 'cash',
    idempotencyKey: `rf-loyalty-${++keySeq}`,
  }) as never;

beforeEach(() => {
  jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
  jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
  jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
});
afterEach(() => jest.restoreAllMocks());

describe('cash refund settles loyalty in the refund transaction (BE-CUS-21)', () => {
  it('calls settleRefundsTx once, in the same transaction, after the refund row is written', async () => {
    const { db, service, loyalty, settled, refundWrites } = setup();

    await service.processRefund('r-1', 'p-1', 'mgr-1', cash(40));

    expect(db.refunds).toHaveLength(1);
    expect(loyalty.settleRefundsTx).toHaveBeenCalledTimes(1);
    expect(loyalty.settleRefundsTx).toHaveBeenCalledWith(
      expect.anything(),
      'r-1',
      'o-1',
    );
    expect(refundWrites).toHaveLength(1);
    expect(settled).toEqual([{ tx: refundWrites[0].tx, refundRows: 1 }]);
    expect(settled[0].tx).toEqual(expect.any(Number));
  });

  it('a replay with the same key does not settle again', async () => {
    const { service, loyalty } = setup();
    const dto = cash(40);
    await service.processRefund('r-1', 'p-1', 'mgr-1', dto);
    const again = await service.processRefund('r-1', 'p-1', 'mgr-1', dto);
    expect(again).toMatchObject({ idempotentReplay: true });
    expect(loyalty.settleRefundsTx).toHaveBeenCalledTimes(1);
  });

  it('a loyalty failure rolls the refund back (all or nothing)', async () => {
    const { db, service, loyalty } = setup();
    loyalty.settleRefundsTx.mockRejectedValueOnce(new Error('ledger down'));
    await expect(
      service.processRefund('r-1', 'p-1', 'mgr-1', cash(40)),
    ).rejects.toThrow('ledger down');
    expect(db.refunds).toHaveLength(0);
    expect(db.payments[0].refunds).toHaveLength(0);
  });
});

describe('coupon use on refunds', () => {
  it('a full refund releases the coupon with order_refunded, in the refund transaction', async () => {
    const { db, service, redemptions, coupon, couponWrites, refundWrites } =
      setup();

    await service.processRefund('r-1', 'p-1', 'mgr-1', cash(100));

    expect(db.orders[0].paymentStatus).toBe('refunded');
    expect(redemptions[0]).toMatchObject({
      releaseReason: 'order_refunded',
      releasedAt: expect.any(Date),
    });
    expect(coupon.redemptionCount).toBe(0);
    expect(couponWrites.length).toBeGreaterThan(0);
    expect(couponWrites.every((w) => w.tx === refundWrites[0].tx)).toBe(true);
  });

  it('a partial refund keeps the coupon use', async () => {
    const { db, service, redemptions, coupon, couponWrites } = setup();

    await service.processRefund('r-1', 'p-1', 'mgr-1', cash(40));

    expect(db.orders[0].paymentStatus).toBe('partially_refunded');
    expect(redemptions[0].releasedAt).toBeNull();
    expect(coupon.redemptionCount).toBe(1);
    expect(couponWrites).toEqual([]);
  });

  it('partial refunds that add up to the whole bill release it on the last one, once', async () => {
    const { service, redemptions, coupon } = setup();

    await service.processRefund('r-1', 'p-1', 'mgr-1', cash(40));
    expect(redemptions[0].releasedAt).toBeNull();
    await service.processRefund('r-1', 'p-1', 'mgr-1', cash(60));

    expect(redemptions[0]).toMatchObject({ releaseReason: 'order_refunded' });
    expect(coupon.redemptionCount).toBe(0);
  });

  it('an online coupon order (a coupon line, no stored terms) is released on a full refund too', async () => {
    const o = seedOrder();
    delete (o.pricing as any).coupon;
    const { service, redemptions, coupon } = setup({ order: o });
    await service.processRefund('r-1', 'p-1', 'mgr-1', cash(100));
    expect(redemptions[0]).toMatchObject({ releaseReason: 'order_refunded' });
    expect(coupon.redemptionCount).toBe(0);
  });

  it('an order without a coupon touches no coupon rows on a full refund', async () => {
    const o = seedOrder({
      pricing: {
        subtotal: 100,
        discountAmount: 0,
        taxRate: 0,
        taxAmount: 0,
        total: 100,
      },
      discountsApplied: [],
    });
    const { service, couponWrites } = setup({ order: o });
    await service.processRefund('r-1', 'p-1', 'mgr-1', cash(100));
    expect(couponWrites).toEqual([]);
  });
});

describe('without the loyalty service wired', () => {
  it('still refunds, and a full refund still releases the coupon', async () => {
    const { db, service, redemptions, coupon } = setup({ withLoyalty: false });

    const res = await service.processRefund('r-1', 'p-1', 'mgr-1', cash(100));

    expect(res).toMatchObject({ message: 'Refund processed successfully' });
    expect(db.refunds).toHaveLength(1);
    expect(db.orders[0].paymentStatus).toBe('refunded');
    expect(redemptions[0]).toMatchObject({ releaseReason: 'order_refunded' });
    expect(coupon.redemptionCount).toBe(0);
  });
});

describe('gateway refund: loyalty settles leniently (the money already went back)', () => {
  const upi = (amount: number) =>
    ({
      amount,
      reason: 'customer complaint',
      refundMethod: 'upi',
      idempotencyKey: `rf-loyalty-gw-${++keySeq}`,
    }) as never;
  const sqlOf = (rows: Array<{ sql: string }>) => rows.map((r) => r.sql);

  it('settles inside SAVEPOINT refund_loyalty in the completing transaction, and releases it', async () => {
    const { db, service, loyalty, settled, rawSql, completions, razorpay } =
      setup({ gateway: true });

    await service.processRefund('r-1', 'p-1', 'mgr-1', upi(40));

    expect(razorpay.createRefundForBusiness).toHaveBeenCalledTimes(1);
    expect(db.refunds[0].status).toBe('completed');
    expect(loyalty.settleRefundsTx).toHaveBeenCalledTimes(1);
    expect(sqlOf(rawSql)).toEqual([
      'SAVEPOINT refund_loyalty',
      'RELEASE SAVEPOINT refund_loyalty',
    ]);
    // Savepoint, settle and the pending → completed flip: one transaction.
    const tx = completions[0].tx;
    expect(tx).toEqual(expect.any(Number));
    expect(rawSql.map((r) => r.tx)).toEqual([tx, tx]);
    expect(settled.map((s) => s.tx)).toEqual([tx]);
    expect(
      db.auditLogs.filter((a) => a.action === 'loyalty.refund_settle_pending'),
    ).toEqual([]);
  });

  it('a loyalty failure rolls back to the savepoint, audits it as pending, and the refund is still recorded', async () => {
    const { db, service, loyalty, rawSql, redemptions, coupon } = setup({
      gateway: true,
    });
    loyalty.settleRefundsTx.mockRejectedValueOnce(new Error('ledger down'));

    const res = await service.processRefund('r-1', 'p-1', 'mgr-1', upi(100));

    expect(res).toMatchObject({ message: 'Refund processed successfully' });
    // CH-FX3: the coupon release of the full refund runs under its own
    // savepoint too (it used to run bare in the transaction).
    expect(sqlOf(rawSql)).toEqual([
      'SAVEPOINT refund_loyalty',
      'ROLLBACK TO SAVEPOINT refund_loyalty',
      'SAVEPOINT refund_coupon',
      'RELEASE SAVEPOINT refund_coupon',
    ]);
    // The refund is completed and applied to the payment and the order.
    expect(db.refunds).toHaveLength(1);
    expect(db.refunds[0]).toMatchObject({ status: 'completed', amount: 100 });
    expect(db.payments[0].refunds).toHaveLength(1);
    expect(db.orders[0].paymentStatus).toBe('refunded');
    expect(db.auditLogs).toContainEqual(
      expect.objectContaining({
        businessId: 'r-1',
        action: 'loyalty.refund_settle_pending',
        resource: 'order',
        resourceId: 'o-1',
      }),
    );
    // The coupon is still given back on the full refund.
    expect(redemptions[0]).toMatchObject({ releaseReason: 'order_refunded' });
    expect(coupon.redemptionCount).toBe(0);
  });

  it('the cash path takes no savepoint: a loyalty failure there is all or nothing', async () => {
    const { db, service, loyalty, rawSql } = setup();
    loyalty.settleRefundsTx.mockRejectedValueOnce(new Error('ledger down'));

    await expect(
      service.processRefund('r-1', 'p-1', 'mgr-1', cash(40)),
    ).rejects.toThrow('ledger down');

    expect(rawSql).toEqual([]);
    expect(db.refunds).toHaveLength(0);
    expect(
      db.auditLogs.filter((a) => a.action === 'loyalty.refund_settle_pending'),
    ).toEqual([]);
  });

  // CH-FX3 bug 1: a coupon-release failure while recording a gateway
  // refund that already went through used to roll the whole save back (the
  // reconciler then retried it every 10 minutes, forever). The fake db only
  // records the savepoint SQL; the real rollback-to-savepoint is proven on
  // pos_test (test/refund-coupon-savepoint.e2e-spec.ts).
  it('a coupon-release failure rolls back to its savepoint, is flagged, and the refund is still recorded (CH-FX3)', async () => {
    const { db, service, rawSql, coupon } = setup({ gateway: true });
    db.client.couponRedemption.findMany = () =>
      Promise.reject(new Error('coupon table locked'));

    const res = await service.processRefund('r-1', 'p-1', 'mgr-1', upi(100));

    expect(res).toMatchObject({ message: 'Refund processed successfully' });
    expect(sqlOf(rawSql)).toEqual([
      'SAVEPOINT refund_loyalty',
      'RELEASE SAVEPOINT refund_loyalty',
      'SAVEPOINT refund_coupon',
      'ROLLBACK TO SAVEPOINT refund_coupon',
    ]);
    expect(db.refunds[0]).toMatchObject({ status: 'completed', amount: 100 });
    expect(db.orders[0].paymentStatus).toBe('refunded');
    expect(coupon.redemptionCount).toBe(1);
    expect(db.auditLogs).toContainEqual(
      expect.objectContaining({
        businessId: 'r-1',
        action: 'coupon.refund_release_pending',
        resource: 'order',
        resourceId: 'o-1',
      }),
    );
  });

  it('without loyalty, a coupon-release failure on a gateway refund is still lenient (CH-FX3)', async () => {
    const { db, service, rawSql } = setup({
      gateway: true,
      withLoyalty: false,
    });
    db.client.couponRedemption.findMany = () =>
      Promise.reject(new Error('coupon table locked'));

    await service.processRefund('r-1', 'p-1', 'mgr-1', upi(100));

    expect(sqlOf(rawSql)).toEqual([
      'SAVEPOINT refund_coupon',
      'ROLLBACK TO SAVEPOINT refund_coupon',
    ]);
    expect(db.refunds[0].status).toBe('completed');
  });

  it('the cash path stays all or nothing on a coupon-release failure (CH-FX3)', async () => {
    const { db, service, rawSql } = setup();
    db.client.couponRedemption.findMany = () =>
      Promise.reject(new Error('coupon table locked'));

    await expect(
      service.processRefund('r-1', 'p-1', 'mgr-1', cash(100)),
    ).rejects.toThrow('coupon table locked');
    expect(rawSql).toEqual([]);
    expect(db.refunds).toHaveLength(0);
  });

  it('without the loyalty service a gateway refund takes no savepoint and still completes', async () => {
    const { db, service, rawSql } = setup({
      gateway: true,
      withLoyalty: false,
    });
    await service.processRefund('r-1', 'p-1', 'mgr-1', upi(40));
    expect(rawSql).toEqual([]);
    expect(db.refunds[0].status).toBe('completed');
  });
});
