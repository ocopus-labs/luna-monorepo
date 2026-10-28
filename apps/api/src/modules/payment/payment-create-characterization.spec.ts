/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-return, @typescript-eslint/no-unsafe-argument -- fake-db rows and jest mock args are untyped */
// CH-11: characterisation of `createPayment` branches the other specs don't
// reach (proved by a hit-log probe run over the payment, order, sync and
// golden suites). They pin today's behaviour so the tender-handler split
// can't change it:
//  - a store-credit / gift-voucher payment through createPayment (the spend
//    names the payment's own minted id, after the order's lock; receipt and
//    audit carry ids and the balance left only);
//  - the same key committed while this request waited for the order lock
//    (replayed, nothing written twice);
//  - a client-minted offline payment id already taken; an unknown order;
//  - a P2002 on the sync path (generic OFFLINE_ID_CONFLICT); a P2002 on
//    the invoice number (a real failure, rethrown);
//  - a split share asked for on a synced command (refused in the tx);
//  - cash that reached no drawer (the warning, and a failing warning never
//    fails the payment); a rider's cash when late cash lands nowhere / in a
//    drawer opened meanwhile.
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
const spendWalletTx = jest.fn();
const redeemVoucherTx = jest.fn();
jest.mock('src/lib/stored-value', () => ({
  ...jest.requireActual('src/lib/stored-value'),
  spendWalletTx: (...args: unknown[]) => spendWalletTx(...args),
  redeemVoucherTx: (...args: unknown[]) => redeemVoucherTx(...args),
}));

import { Logger, NotFoundException } from '@nestjs/common';
import { PaymentService } from './payment.service';
import { CashDrawerService } from 'src/modules/cash-drawer/cash-drawer.service';
import { assignInvoiceNumberInTx } from 'src/modules/tax/utils/invoice-number';
import type { CreatePaymentDto } from './dto';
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

const newOrder = (id: string, total: number) => ({
  id,
  businessId: 'r-1',
  orderNumber: `ORD-${id}`,
  paymentStatus: 'pending',
  status: 'active',
  balanceDue: total,
  invoiceNumber: null,
  customerId: 'c-1',
  currency: 'INR',
  dueDate: null,
  items: [],
  pricing: { subtotal: total, taxRate: 0, taxAmount: 0, total },
});

const OPEN_DRAWER = {
  id: 'd-open',
  businessId: 'r-1',
  status: 'open',
  openingAmount: 1000,
};

const CLOSED_DRAWER = {
  id: 'd-closed',
  businessId: 'r-1',
  status: 'closed',
  openedAt: new Date('2026-10-20T03:00:00Z'),
  openingAmount: 500,
  cashIn: [],
  cashOut: [],
  expectedAmount: 500,
  actualAmount: 500,
  difference: 0,
};

function setup(sessions: Array<Record<string, unknown>> = [OPEN_DRAWER]) {
  const db: FakeMoneyDb = createFakeMoneyDb({
    orders: [newOrder('o-1', 600)],
    payments: [],
    restaurants: [BUSINESS],
    cashDrawerSessions: sessions,
  });
  const cashDrawer = new CashDrawerService(db.client);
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
  return { db, service, cashDrawer };
}

let seq = 0;
const pay = (extra: Partial<CreatePaymentDto> = {}): CreatePaymentDto => ({
  orderId: 'o-1',
  amount: 600,
  method: 'card',
  idempotencyKey: `k-ch11-${++seq}`,
  ...extra,
});

/** A sync-path context captured online (online rules, no caps). */
const onlineSync = (fields: Record<string, unknown> = {}) =>
  ({
    online: true,
    fields,
    flags: new Set(),
    notes: {},
    capturedAt: new Date('2026-10-28T08:00:00Z'),
    actor: { userId: 'staff-1', name: 'Staff', role: 'STAFF' },
    commit: jest.fn().mockResolvedValue(undefined),
  }) as never;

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
  spendWalletTx.mockReset();
  redeemVoucherTx.mockReset();
});
afterEach(() => jest.restoreAllMocks());

describe('createPayment: stored value (RX-48)', () => {
  it('store credit: the spend names the payment id it is written with, after the order lock; receipt and audit carry ids only', async () => {
    const { db, service } = setup();
    spendWalletTx.mockImplementation(() => {
      // The order is locked before the wallet is spent.
      expect(db.lockLog).toContain('orders');
      return Promise.resolve({ walletId: 'w-1', balanceAfter: 150 });
    });

    const res = await service.createPayment(
      'r-1',
      'staff-1',
      pay({ method: 'store_credit' }),
    );

    expect(res).toMatchObject({
      orderPaymentStatus: 'paid',
      remainingBalance: 0,
    });
    expect(res).not.toHaveProperty('drawerRecorded');
    expect(spendWalletTx).toHaveBeenCalledTimes(1);
    const [, args] = spendWalletTx.mock.calls[0];
    expect(args).toEqual({
      businessId: 'r-1',
      customerId: 'c-1',
      paymentId: expect.any(String),
      orderId: 'o-1',
      amount: 600,
      currency: 'INR',
      staffId: 'staff-1',
    });
    expect(db.payments).toHaveLength(1);
    expect(db.payments[0].id).toBe(args.paymentId);
    expect(db.payments[0].receipt.storedValue).toEqual({
      kind: 'wallet',
      walletId: 'w-1',
      balanceAfter: 150,
    });
    expect(db.auditLogs).toContainEqual(
      expect.objectContaining({
        action: 'payment.create',
        resourceId: args.paymentId,
        details: expect.objectContaining({
          storedValue: { kind: 'wallet', walletId: 'w-1', balanceAfter: 150 },
        }),
      }),
    );
    expect(redeemVoucherTx).not.toHaveBeenCalled();
  });

  it('gift voucher: redeemed by code, the formatted voucher number on the receipt, never the code', async () => {
    const { db, service } = setup();
    redeemVoucherTx.mockResolvedValue({
      voucherId: 'v-1',
      number: 7,
      balanceAfter: 400,
    });

    await service.createPayment(
      'r-1',
      'staff-1',
      pay({
        method: 'gift_voucher',
        amount: 200,
        voucherCode: 'GIFT-ABCD-1234',
      }),
    );

    const [, args] = redeemVoucherTx.mock.calls[0];
    expect(args).toEqual({
      businessId: 'r-1',
      voucherCode: 'GIFT-ABCD-1234',
      paymentId: db.payments[0].id,
      orderId: 'o-1',
      amount: 200,
      currency: 'INR',
      staffId: 'staff-1',
    });
    expect(db.payments[0].receipt.storedValue).toEqual({
      kind: 'voucher',
      voucherId: 'v-1',
      voucherNumber: expect.any(String),
      balanceAfter: 400,
    });
    expect(JSON.stringify(db.payments[0])).not.toContain('GIFT-ABCD-1234');
    expect(JSON.stringify(db.auditLogs)).not.toContain('GIFT-ABCD-1234');
    expect(db.orders[0]).toMatchObject({
      paymentStatus: 'partial',
      balanceDue: 400,
    });
  });

  it('a refused spend rolls the payment back', async () => {
    const { db, service } = setup();
    spendWalletTx.mockRejectedValue(new Error('WALLET_BALANCE_LOW'));
    await expect(
      service.createPayment('r-1', 'staff-1', pay({ method: 'store_credit' })),
    ).rejects.toThrow('WALLET_BALANCE_LOW');
    expect(db.payments).toHaveLength(0);
    expect(db.orders[0].paymentStatus).toBe('pending');
  });
});

describe('createPayment: idempotency edges', () => {
  it('the same key committed while waiting for the order lock: replayed, nothing written twice', async () => {
    const { db, service } = setup();
    const dto = pay({ amount: 100 });
    const first = await service.createPayment('r-1', 'staff-1', dto);
    expect(first).not.toHaveProperty('idempotentReplay');
    // The retry's key check misses (the first send hadn't committed yet);
    // the in-transaction re-check under the lock finds it.
    const real = db.client.payment.findFirst;
    const spy = jest
      .spyOn(db.client.payment, 'findFirst')
      .mockImplementationOnce(() => Promise.resolve(null) as never);
    const res = await service.createPayment('r-1', 'staff-1', dto);
    expect(spy).toHaveBeenCalledTimes(2);
    expect(real).toBeDefined();
    expect(res).toMatchObject({
      idempotentReplay: true,
      orderPaymentStatus: 'partial',
      remainingBalance: 500,
    });
    expect(db.payments).toHaveLength(1);
    expect(
      db.auditLogs.filter((l: any) => l.action === 'payment.create'),
    ).toHaveLength(1);
  });

  it('a client-minted payment id already taken: generic OFFLINE_ID_CONFLICT before any write', async () => {
    const { db, service } = setup();
    db.client.payment.findUnique = jest
      .fn()
      .mockResolvedValue({ id: 'p-taken' });
    expect(
      await codeOf(
        service.createPayment(
          'r-1',
          'staff-1',
          pay(),
          undefined,
          onlineSync({ paymentId: 'p-taken' }),
        ),
      ),
    ).toBe('OFFLINE_ID_CONFLICT');
    expect(db.client.payment.findUnique).toHaveBeenCalledWith({
      where: { id: 'p-taken' },
      select: { id: true },
    });
    expect(db.payments).toHaveLength(0);
  });

  it('an unknown order: 404 before any write', async () => {
    const { db, service } = setup();
    await expect(
      service.createPayment('r-1', 'staff-1', pay({ orderId: 'nope' })),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(db.payments).toHaveLength(0);
  });

  it('a P2002 on the sync path with no winner: generic OFFLINE_ID_CONFLICT', async () => {
    const { db, service } = setup();
    jest.spyOn(db.client, '$transaction').mockRejectedValue(
      Object.assign(new Error('unique'), {
        code: 'P2002',
        meta: { target: ['id'] },
      }),
    );
    expect(
      await codeOf(
        service.createPayment('r-1', 'staff-1', pay(), undefined, onlineSync()),
      ),
    ).toBe('OFFLINE_ID_CONFLICT');
  });

  it('a P2002 on the invoice number is a real failure: rethrown as is', async () => {
    const { db, service } = setup();
    const clash = Object.assign(new Error('invoice clash'), {
      code: 'P2002',
      meta: { target: ['business_id', 'invoice_number'] },
    });
    jest.spyOn(db.client, '$transaction').mockRejectedValue(clash);
    await expect(service.createPayment('r-1', 'staff-1', pay())).rejects.toBe(
      clash,
    );
  });
});

describe('createPayment: split on a synced command', () => {
  it('a split share asked for on the sync path is refused in the transaction, nothing written', async () => {
    const { db, service } = setup();
    expect(
      await codeOf(
        service.createPayment(
          'r-1',
          'staff-1',
          pay({ amount: 300, split: { mode: 'equal', parts: 2 } } as never),
          undefined,
          onlineSync(),
        ),
      ),
    ).toBe('SPLIT_NOT_AVAILABLE');
    expect(db.payments).toHaveLength(0);
  });
});

describe('createPayment: cash that reached no drawer', () => {
  it('a synced cash payment with no drawer to land in: drawerRecorded false and the cashier warning', async () => {
    const { db, service, cashDrawer } = setup([CLOSED_DRAWER]);
    const res = await service.createPayment(
      'r-1',
      'staff-1',
      pay({ method: 'cash' }),
      undefined,
      onlineSync(),
    );
    expect(res).toMatchObject({
      drawerRecorded: false,
      drawerWarning: { code: 'CASH_NOT_IN_DRAWER' },
    });
    expect(db.payments).toHaveLength(1);
    expect(cashDrawer).toBeDefined();
  });

  it('a failing warning lookup never fails the recorded payment', async () => {
    const { db, service, cashDrawer } = setup([CLOSED_DRAWER]);
    jest
      .spyOn(cashDrawer, 'unrecordedCashWarning')
      .mockRejectedValue(new Error('db down'));
    const res = await service.createPayment(
      'r-1',
      'staff-1',
      pay({ method: 'cash' }),
      undefined,
      onlineSync(),
    );
    expect(res).toMatchObject({ drawerRecorded: false });
    expect(res).not.toHaveProperty('drawerWarning');
    expect(db.payments).toHaveLength(1);
  });

  it("a rider's cash whose late-cash landing finds no session: recorded with no drawer, never refused", async () => {
    const { db, service, cashDrawer } = setup([CLOSED_DRAWER]);
    jest
      .spyOn(cashDrawer, 'recordLateCash')
      .mockResolvedValue({ outcome: 'none' } as never);
    const res = await service.recordDeliveryCollection('r-1', {
      orderId: 'o-1',
      deliveryId: 'dl-1',
      driverId: 'drv-1',
      method: 'cash',
      amount: 600,
      idempotencyKey: 'key-none',
    });
    expect(res).toMatchObject({
      orderPaymentStatus: 'paid',
      drawerRecorded: false,
    });
    expect(res).not.toHaveProperty('lateCash');
    expect(db.payments).toHaveLength(1);
  });

  it("a rider's cash when a drawer opened meanwhile: recorded, not late", async () => {
    const { service, cashDrawer } = setup([CLOSED_DRAWER]);
    jest
      .spyOn(cashDrawer, 'recordLateCash')
      .mockResolvedValue({ outcome: 'open' } as never);
    const res = await service.recordDeliveryCollection('r-1', {
      orderId: 'o-1',
      deliveryId: 'dl-1',
      driverId: 'drv-1',
      method: 'cash',
      amount: 600,
      idempotencyKey: 'key-open',
    });
    expect(res).toMatchObject({ drawerRecorded: true });
    expect(res).not.toHaveProperty('lateCash');
  });
});
