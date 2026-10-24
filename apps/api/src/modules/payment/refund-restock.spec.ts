// "Return to stock" on a refund (BE-INV-19), the PaymentService side: the
// restock is posted inside the refund's own transaction (local refunds) or
// the one that completes a gateway refund, is part of the idempotency
// fingerprint, is checked before any gateway call, and never runs twice on a
// replay. RefundRestockService itself is covered in
// src/modules/inventory/refund-restock.service.spec.ts; here it is a spy.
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
jest.mock('src/modules/prisma/prisma.service', () => ({
  PrismaService: class PrismaService {},
}));
jest.mock('src/lib/common', () => ({
  ...jest.requireActual('src/lib/common/utils/idempotency.util'),
  generatePaymentNumber: () => 'PAY-TEST',
  generateReceiptNumber: () => 'RCPT-TEST',
}));

import { Logger, UnprocessableEntityException } from '@nestjs/common';
import { PaymentService } from './payment.service';
// The real service, from its own file (the barrel above is stubbed).
import { RefundRestockService as RealRefundRestockService } from 'src/modules/inventory/refund-restock.service';
import { createFakeStockDb } from '../../../test/helpers/fake-stock-db';
import {
  createFakeMoneyDb,
  type FakeMoneyDb,
} from '../../../test/helpers/fake-money-db';

const seedOrder = () => ({
  id: 'o-1',
  businessId: 'r-1',
  orderNumber: 'ORD-1',
  paymentStatus: 'paid',
  status: 'completed',
  balanceDue: 0,
  invoiceNumber: null,
  pricing: { subtotal: 100, taxRate: 0, taxAmount: 0, total: 100 },
});

const payment = (overrides: Record<string, unknown> = {}) => ({
  id: 'p-1',
  businessId: 'r-1',
  orderId: 'o-1',
  orderNumber: 'ORD-1',
  paymentNumber: 'PAY-1',
  amount: 100,
  method: 'cash',
  status: 'completed',
  refunds: [],
  ...overrides,
});

const CHANGES = [
  { menuItemId: 'm-water', optionId: '', state: 'ok', portions: 5 },
];

function setup(seed: { payments?: any[] } = {}) {
  const db: FakeMoneyDb = createFakeMoneyDb({
    orders: [seedOrder()],
    payments: seed.payments ?? [payment()],
    restaurants: [{ id: 'r-1', settings: {} }],
  });
  // Mark when we are inside a $transaction callback.
  let inTx = false;
  const realTx = db.client.$transaction;
  db.client.$transaction = async (cb: any) => {
    inTx = true;
    try {
      return await realTx(cb);
    } finally {
      inTx = false;
    }
  };
  const seen: Array<{ inTx: boolean; refundRows: number }> = [];
  const restock = {
    post: jest.fn(async (_tx: unknown, _biz: string, input: any) => {
      // The refund row is already written in this same transaction.
      seen.push({
        inTx,
        refundRows: db.refunds.filter((r) => r.id === input.refundId).length,
      });
      return input.requests.length ? CHANGES : [];
    }),
    plan: jest.fn().mockResolvedValue([]),
    emit: jest.fn(),
  };
  const razorpay = {
    findRefundByKeyForBusiness: jest.fn().mockResolvedValue(null),
    createRefundForBusiness: jest
      .fn()
      .mockResolvedValue({ id: 'rfnd_1', status: 'processed' }),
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
    restock as never,
  );
  return { db, service, restock, razorpay, seen };
}

const cash = (extra: Record<string, unknown> = {}) =>
  ({
    amount: 40,
    reason: 'wrong drink',
    refundMethod: 'cash',
    idempotencyKey: 'rf-key-0001',
    ...extra,
  }) as never;
const RESTOCK = [{ orderLineId: 'l-water', qty: 2 }];

beforeEach(() => {
  jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
  jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
});
afterEach(() => jest.restoreAllMocks());

describe('local refund with restock', () => {
  it('posts the restock inside the refund transaction, keyed by the refund id, and stores it on the row', async () => {
    const { db, service, restock, seen } = setup();
    await service.processRefund(
      'r-1',
      'p-1',
      'mgr-1',
      cash({ restock: RESTOCK }),
    );

    expect(db.refunds).toHaveLength(1);
    const row = db.refunds[0];
    expect(row).toMatchObject({ status: 'completed', restock: RESTOCK });
    expect(restock.post).toHaveBeenCalledTimes(1);
    expect(restock.post).toHaveBeenCalledWith(expect.anything(), 'r-1', {
      orderId: 'o-1',
      orderNumber: 'ORD-1',
      refundId: row.id,
      requests: RESTOCK,
      performedById: 'mgr-1',
    });
    // Inside the transaction, after the refund row was written in it.
    expect(seen).toEqual([{ inTx: true, refundRows: 1 }]);
    // The availability changes go out after commit.
    expect(restock.emit).toHaveBeenCalledWith('r-1', CHANGES);
  });

  it('a restock that fails rolls the whole refund back', async () => {
    const { db, service, restock } = setup();
    restock.post.mockRejectedValueOnce(
      new UnprocessableEntityException({ code: 'RESTOCK_LINE_INVALID' }),
    );
    await expect(
      service.processRefund('r-1', 'p-1', 'mgr-1', cash({ restock: RESTOCK })),
    ).rejects.toMatchObject({ response: { code: 'RESTOCK_LINE_INVALID' } });
    expect(db.refunds).toHaveLength(0);
    expect(db.payments[0].refunds).toHaveLength(0);
    expect(restock.emit).not.toHaveBeenCalled();
  });

  it('without restock: no restock work and no restock on the row', async () => {
    const { db, service, restock } = setup();
    await service.processRefund('r-1', 'p-1', 'mgr-1', cash());
    const nonEmpty = restock.post.mock.calls.filter(
      ([, , input]) => input.requests.length > 0,
    );
    expect(nonEmpty).toHaveLength(0);
    expect(db.refunds[0].restock ?? null).toBeNull();
    expect(restock.emit).not.toHaveBeenCalled();
  });

  it('a replay with the same key does not restock again', async () => {
    const { db, service, restock } = setup();
    await service.processRefund(
      'r-1',
      'p-1',
      'mgr-1',
      cash({ restock: RESTOCK }),
    );
    const again = await service.processRefund(
      'r-1',
      'p-1',
      'mgr-1',
      cash({ restock: RESTOCK }),
    );
    expect(again).toMatchObject({ idempotentReplay: true });
    expect(restock.post).toHaveBeenCalledTimes(1);
    expect(db.refunds).toHaveLength(1);
  });

  it('the same key with a different restock → 409 IDEMPOTENCY_KEY_REUSED', async () => {
    const { db, service, restock } = setup();
    await service.processRefund(
      'r-1',
      'p-1',
      'mgr-1',
      cash({ restock: RESTOCK }),
    );
    for (const other of [[{ orderLineId: 'l-water', qty: 1 }], undefined]) {
      await expect(
        service.processRefund('r-1', 'p-1', 'mgr-1', cash({ restock: other })),
      ).rejects.toMatchObject({ response: { code: 'IDEMPOTENCY_KEY_REUSED' } });
    }
    expect(restock.post).toHaveBeenCalledTimes(1);
    expect(db.refunds).toHaveLength(1);
  });

  it('the fingerprint ignores restock line order', async () => {
    const { service, restock } = setup();
    const two = [
      { orderLineId: 'l-a', qty: 1 },
      { orderLineId: 'l-b', qty: 2 },
    ];
    await service.processRefund('r-1', 'p-1', 'mgr-1', cash({ restock: two }));
    const again = await service.processRefund(
      'r-1',
      'p-1',
      'mgr-1',
      cash({ restock: [...two].reverse() }),
    );
    expect(again).toMatchObject({ idempotentReplay: true });
    expect(restock.post).toHaveBeenCalledTimes(1);
  });
});

describe('gateway refund with restock', () => {
  const rzp = () =>
    payment({
      id: 'p-rzp',
      method: 'upi',
      gateway: 'razorpay',
      gatewayType: 'razorpay',
      gatewayPaymentId: 'pay_rzp_1',
    });
  const upi = (extra: Record<string, unknown> = {}) =>
    ({
      amount: 40,
      reason: 'wrong drink',
      refundMethod: 'upi',
      idempotencyKey: 'rf-key-0002',
      ...extra,
    }) as never;

  it('checks the restock at reservation, then posts it from refund.restock when the refund completes', async () => {
    const { db, service, restock, razorpay, seen } = setup({
      payments: [rzp()],
    });
    // When the gateway is called, nothing has been restocked yet.
    razorpay.createRefundForBusiness.mockImplementation(async () => {
      expect(restock.post).not.toHaveBeenCalled();
      expect(db.refunds[0]).toMatchObject({
        status: 'pending',
        restock: RESTOCK,
      });
      return { id: 'rfnd_1', status: 'processed' };
    });
    await service.processRefund(
      'r-1',
      'p-rzp',
      'mgr-1',
      upi({ restock: RESTOCK }),
    );

    expect(restock.plan).toHaveBeenCalledWith(
      expect.anything(),
      'r-1',
      'o-1',
      RESTOCK,
    );
    expect(razorpay.createRefundForBusiness).toHaveBeenCalledTimes(1);
    expect(restock.post).toHaveBeenCalledTimes(1);
    expect(restock.post).toHaveBeenCalledWith(
      expect.anything(),
      'r-1',
      expect.objectContaining({
        orderId: 'o-1',
        refundId: db.refunds[0].id,
        requests: RESTOCK,
        performedById: 'mgr-1',
        // The money has gone back: stock never vetoes recording it.
        lenient: true,
      }),
    );
    expect(seen).toEqual([{ inTx: true, refundRows: 1 }]);
    expect(db.refunds[0].status).toBe('completed');
    expect(restock.emit).toHaveBeenCalledWith('r-1', CHANGES);
  });

  it('a bad restock is refused before the gateway is called; nothing is reserved', async () => {
    const { db, service, restock, razorpay } = setup({ payments: [rzp()] });
    restock.plan.mockRejectedValueOnce(
      new UnprocessableEntityException({
        code: 'RESTOCK_LINE_INVALID',
        details: { orderLineId: 'l-water', maxQty: 1 },
      }),
    );
    await expect(
      service.processRefund('r-1', 'p-rzp', 'mgr-1', upi({ restock: RESTOCK })),
    ).rejects.toMatchObject({ response: { code: 'RESTOCK_LINE_INVALID' } });
    expect(razorpay.createRefundForBusiness).not.toHaveBeenCalled();
    expect(db.refunds).toHaveLength(0);
    expect(restock.post).not.toHaveBeenCalled();
  });

  it('a gateway refusal restocks nothing', async () => {
    const { db, service, restock, razorpay } = setup({ payments: [rzp()] });
    razorpay.createRefundForBusiness.mockResolvedValue({
      id: 'rfnd_1',
      status: 'failed',
    });
    await expect(
      service.processRefund('r-1', 'p-rzp', 'mgr-1', upi({ restock: RESTOCK })),
    ).rejects.toMatchObject({ response: { code: 'GATEWAY_REFUND_FAILED' } });
    expect(db.refunds[0].status).toBe('failed');
    expect(restock.post).not.toHaveBeenCalled();
  });
});

describe('without the inventory module wired', () => {
  it('a restock request is refused (503), never silently dropped', async () => {
    const db = createFakeMoneyDb({
      orders: [seedOrder()],
      payments: [payment()],
    });
    const service = new PaymentService(
      db.client,
      {} as never,
      {
        recordTransaction: jest.fn(),
        hasOpenSession: jest.fn().mockResolvedValue(false),
        usesDrawers: jest.fn().mockResolvedValue(false),
      } as never,
    );
    await expect(
      service.processRefund('r-1', 'p-1', 'mgr-1', cash({ restock: RESTOCK })),
    ).rejects.toMatchObject({ status: 503 });
    expect(db.refunds).toHaveLength(0);
  });
});

describe('gateway refund completing after the restock went stale (real RefundRestockService)', () => {
  // The money db for the order/payment/refund, with the stock tables of the
  // in-memory ledger grafted on, and the real service (lenient on completion).
  function realSetup() {
    const db: FakeMoneyDb = createFakeMoneyDb({
      orders: [
        {
          ...seedOrder(),
          items: [
            {
              id: 'l-water',
              name: 'Water',
              quantity: 3,
              status: 'served',
              stock: {
                at: '2026-10-08T12:00:00.000Z',
                parts: [
                  {
                    inventoryItemId: 'water',
                    qtyBase: '1',
                    recipeId: 'r-w',
                    recipeVersion: 1,
                  },
                ],
              },
            },
          ],
        },
      ],
      payments: [
        payment({
          id: 'p-rzp',
          method: 'upi',
          gateway: 'razorpay',
          gatewayType: 'razorpay',
          gatewayPaymentId: 'pay_rzp_1',
        }),
      ],
      restaurants: [
        { id: 'r-1', settings: {}, enabledFeatures: ['inventory'] },
      ],
    });
    const stock = createFakeStockDb({
      items: [
        {
          id: 'water',
          businessId: 'r-1',
          baseUnit: 'pc',
          displayUnit: 'piece',
          stockBase: '10',
          avgCostBase: '20',
        },
      ],
      users: [{ id: 'mgr-1', name: 'Asha' }],
      ledger: [
        {
          inventoryItemId: 'water',
          kind: 'sale',
          qtyBase: '-3',
          unitCostBase: '20',
          value: '-60.00',
          orderId: 'o-1',
          orderLineId: 'l-water',
        },
      ],
    });
    const c = db.client as any;
    for (const k of ['inventoryItem', 'stockTransaction', 'user']) {
      c[k] = stock.client[k];
    }
    c.$queryRaw = stock.client.$queryRaw;
    const restock = new RealRefundRestockService(
      c,
      { recompute: jest.fn().mockResolvedValue([]) } as never,
      { emit: jest.fn() } as never,
    );
    const razorpay = {
      findRefundByKeyForBusiness: jest.fn().mockResolvedValue(null),
      createRefundForBusiness: jest
        .fn()
        .mockResolvedValue({ id: 'rfnd_1', status: 'processed' }),
    };
    const service = new PaymentService(
      c,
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
      restock,
    );
    const refund = () =>
      service.processRefund('r-1', 'p-rzp', 'mgr-1', {
        amount: 40,
        reason: 'wrong drink',
        refundMethod: 'upi',
        idempotencyKey: 'rf-key-0003',
        restock: RESTOCK,
      } as never);
    const skipped = () =>
      db.auditLogs.filter((a) => a.action === 'inventory.restock_skipped');
    const restocks = () =>
      stock.ledger.filter((r) => r.kind === 'return_restock');
    return { db, stock, razorpay, refund, skipped, restocks };
  }

  it('happy path: 2 bottles go back when the gateway confirms', async () => {
    const t = realSetup();
    await t.refund();
    expect(t.db.refunds[0].status).toBe('completed');
    expect(t.restocks()).toEqual([
      expect.objectContaining({
        qtyBase: '2.000',
        unitCostBase: '20.000000',
        idempotencyKey: `restock:${t.db.refunds[0].id}:l-water:water`,
      }),
    ]);
    expect(t.skipped()).toHaveLength(0);
  });

  it('the line was cancelled (and reversed) while the gateway was refunding: the refund still completes, the restock is skipped and audited', async () => {
    const t = realSetup();
    t.razorpay.createRefundForBusiness.mockImplementation(async () => {
      t.stock.ledger.push({
        id: 'st-rev',
        businessId: 'r-1',
        inventoryItemId: 'water',
        kind: 'sale_reversal',
        qtyBase: '3',
        unitCostBase: '20',
        value: '60.00',
        orderId: 'o-1',
        orderLineId: 'l-water',
        performedAt: new Date(),
      });
      return { id: 'rfnd_1', status: 'processed' };
    });
    const res = await t.refund();
    expect(res).toMatchObject({ refundAmount: 40, gatewayRefundId: 'rfnd_1' });
    // applyRefund ran: the money is recorded on the payment.
    expect(t.db.refunds[0].status).toBe('completed');
    expect(t.db.payments[0].refunds).toEqual([
      expect.objectContaining({ amount: 40, gatewayRefundId: 'rfnd_1' }),
    ]);
    expect(t.db.payments[0].status).toBe('partially_refunded');
    expect(t.restocks()).toHaveLength(0);
    expect(t.skipped()).toEqual([
      expect.objectContaining({
        resourceId: t.db.refunds[0].id,
        details: expect.objectContaining({
          skipped: [
            { orderLineId: 'l-water', asked: 2, posted: 0, why: 'over_max' },
          ],
        }),
      }),
    ]);
  });

  it('inventory was switched off while the gateway was refunding: the refund still completes, nothing restocked', async () => {
    const t = realSetup();
    t.razorpay.createRefundForBusiness.mockImplementation(async () => {
      t.db.restaurants[0].enabledFeatures = [];
      return { id: 'rfnd_1', status: 'processed' };
    });
    await t.refund();
    expect(t.db.refunds[0].status).toBe('completed');
    expect(t.db.payments[0].refunds).toHaveLength(1);
    expect(t.restocks()).toHaveLength(0);
    expect(t.skipped()[0].details.skipped).toEqual([
      { orderLineId: 'l-water', asked: 2, posted: 0, why: 'feature_off' },
    ]);
  });

  it('a restock already stale at reservation is refused (strict): nothing is refunded', async () => {
    const t = realSetup();
    t.stock.ledger.push({
      id: 'st-rev',
      businessId: 'r-1',
      inventoryItemId: 'water',
      kind: 'sale_reversal',
      qtyBase: '3',
      unitCostBase: '20',
      value: '60.00',
      orderId: 'o-1',
      orderLineId: 'l-water',
      performedAt: new Date(),
    });
    // Reservation is strict too: refused before the gateway is called.
    await expect(t.refund()).rejects.toMatchObject({
      response: { code: 'RESTOCK_LINE_INVALID', details: { maxQty: 0 } },
    });
    expect(t.razorpay.createRefundForBusiness).not.toHaveBeenCalled();
    expect(t.db.refunds).toHaveLength(0);
  });
});
