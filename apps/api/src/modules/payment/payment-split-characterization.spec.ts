/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-return -- fake-db rows and jest mock args are untyped */
// CH-13: characterisation of split-payment and instant-sale branches the
// full API suite never reached. They pin today's behaviour so the move into
// payment/tenders/ can't change it:
//  - each tender a split refuses (own-payment tenders, < 0.01, cash short,
//    no parts), the duplicate key before and inside the transaction;
//  - cash legs: the drawer, late cash for a manager, a drawer that took
//    nothing (warning), the CH-FX1 change on a leg;
//  - the settling split: invoice, self-report superseded, loyalty earn;
//  - instant sale: once-per-sale tenders, a taken client id, the drawer
//    check online only, and the on-account / wallet / voucher pre-locks.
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
  assignCreditNoteNumberInTx: jest.requireActual(
    'src/modules/tax/utils/credit-note-number',
  ).assignCreditNoteNumberInTx,
}));
jest.mock('src/modules/cash-drawer', () => ({
  CashDrawerService: class CashDrawerService {},
}));
jest.mock('src/lib/common', () => ({
  ...jest.requireActual('src/lib/common/utils/idempotency.util'),
  generatePaymentNumber: () => 'PAY-TEST',
  generateReceiptNumber: () => 'RCPT-TEST',
}));
const lockCustomerForCredit = jest.fn();
jest.mock('src/lib/receivables', () => ({
  ...jest.requireActual('src/lib/receivables'),
  lockCustomerForCredit: (...a: unknown[]) => lockCustomerForCredit(...a),
}));
const lockWallet = jest.fn();
const lockVoucher = jest.fn();
jest.mock('src/lib/stored-value', () => ({
  ...jest.requireActual('src/lib/stored-value'),
  lockWallet: (...a: unknown[]) => lockWallet(...a),
  lockVoucher: (...a: unknown[]) => lockVoucher(...a),
  voucherHashOf: (businessId: string, code: string) =>
    `h:${businessId}:${code}`,
}));

const applyInputs: unknown[] = [];
jest.mock('./tenders/apply-payment-tx', () => {
  const actual = jest.requireActual('./tenders/apply-payment-tx');
  return {
    ...actual,
    applyPaymentTx: (deps: unknown, tx: unknown, input: unknown) => {
      applyInputs.push(input);
      return actual.applyPaymentTx(deps, tx, input);
    },
  };
});

import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import {
  opsDb,
  opsOrder,
  opsPayment,
  opsService,
} from '../../../test/helpers/payment-ops-fixtures';

beforeEach(() => {
  [lockCustomerForCredit, lockWallet, lockVoucher].forEach((f) =>
    f.mockReset().mockResolvedValue(undefined),
  );
});

const split = (payments: unknown[], extra: Record<string, unknown> = {}) =>
  ({
    orderId: 'o-1',
    idempotencyKey: 'split-1',
    payments,
    ...extra,
  }) as never;

describe('createSplitPayment refusals (CH-13)', () => {
  it.each([
    ['on_account', 'ON_ACCOUNT_TENDER_INVALID'],
    ['return_credit', 'RETURN_CREDIT_TENDER_INVALID'],
    ['store_credit', 'WALLET_TENDER_INVALID'],
    ['gift_voucher', 'VOUCHER_TENDER_INVALID'],
  ])('a %s part is refused with %s, nothing written', async (method, code) => {
    const db = opsDb();
    const { service } = opsService(db);
    const err = await service
      .createSplitPayment(
        'r-1',
        's-1',
        split([
          { method: 'card', amount: 10 },
          { method, amount: 10 },
        ]),
      )
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(BadRequestException);
    expect((err as BadRequestException).getResponse()).toMatchObject({ code });
    expect(db.payments).toHaveLength(0);
  });

  it('a gateway method is refused as for a single payment', async () => {
    const { service } = opsService(opsDb());
    await expect(
      service.createSplitPayment(
        'r-1',
        's-1',
        split([{ method: 'razorpay', amount: 10 }]),
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('no parts, a part under 0.01 and short cash are each a 400', async () => {
    const { service } = opsService(opsDb());
    await expect(
      service.createSplitPayment('r-1', 's-1', split([])),
    ).rejects.toThrow('A split payment needs at least one part');
    await expect(
      service.createSplitPayment(
        'r-1',
        's-1',
        split([{ method: 'card', amount: 0.001 }]),
      ),
    ).rejects.toThrow('Each split payment must be at least 0.01');
    await expect(
      service.createSplitPayment(
        'r-1',
        's-1',
        split([{ method: 'cash', amount: 50, cashReceived: 49.99 }]),
      ),
    ).rejects.toThrow('Cash received is less than payment amount');
  });

  it('a used key is a 409 before any check; an unknown order is a 404', async () => {
    const db = opsDb({}, {});
    db.payments.push(opsPayment({ idempotencyKey: 'split-1' }));
    const { service } = opsService(db);
    await expect(
      service.createSplitPayment('r-1', 's-1', split([])),
    ).rejects.toBeInstanceOf(ConflictException);
    await expect(
      service.createSplitPayment(
        'r-1',
        's-1',
        split([{ method: 'card', amount: 10 }], {
          orderId: 'nope',
          idempotencyKey: 'k-2',
        }),
      ),
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it('a key clash inside the transaction is a 409 and rolls every leg back', async () => {
    const db = opsDb();
    const { service } = opsService(db);
    const create = db.client.payment.create;
    let n = 0;
    db.client.payment.create = (args: unknown) => {
      if (++n === 2) {
        throw new Prisma.PrismaClientKnownRequestError('dup', {
          code: 'P2002',
          clientVersion: 'x',
          meta: { target: ['business_id', 'idempotency_key'] },
        });
      }
      return create(args);
    };
    await expect(
      service.createSplitPayment(
        'r-1',
        's-1',
        split([
          { method: 'card', amount: 10 },
          { method: 'upi', amount: 10 },
        ]),
      ),
    ).rejects.toThrow(
      'Duplicate payment: this request has already been processed',
    );
    expect(db.payments).toHaveLength(0);
  });

  it('any other error in the transaction is rethrown as is', async () => {
    const db = opsDb();
    const { service } = opsService(db);
    db.client.payment.create = () => {
      throw new Error('disk full');
    };
    await expect(
      service.createSplitPayment(
        'r-1',
        's-1',
        split([{ method: 'card', amount: 10 }]),
      ),
    ).rejects.toThrow('disk full');
  });
});

describe('createSplitPayment legs (CH-13)', () => {
  it('a part-paying split: cash change on the leg, the key on the first row only', async () => {
    const db = opsDb();
    const { service, drawer, events } = opsService(db);
    const r = await service.createSplitPayment(
      'r-1',
      's-1',
      split([
        { method: 'cash', amount: 30, cashReceived: 30.3 },
        { method: 'card', amount: 20, transactionReference: 'T1' },
      ]),
      { ipAddress: '1.1.1.1', userAgent: 'ua' },
    );
    expect(r).toMatchObject({
      message: 'Split payment processed successfully',
      orderPaymentStatus: 'partial',
      remainingBalance: 50,
      drawerRecorded: true,
    });
    expect(r).not.toHaveProperty('lateCash');
    expect(r).not.toHaveProperty('drawerWarning');
    expect(db.payments.map((p) => p.idempotencyKey)).toEqual(['split-1', null]);
    expect(db.payments[0].receipt).toMatchObject({ change: 0.3 });
    expect(db.payments[1].receipt.change).toBeUndefined();
    expect(drawer.recordTransaction).toHaveBeenCalledTimes(1);
    expect(drawer.recordTransaction.mock.calls[0][1]).toMatchObject({
      amount: 30,
      split: true,
      description: 'Cash (split) payment for order ORD-1',
    });
    expect(db.orders[0]).toMatchObject({
      balanceDue: 50,
      paymentStatus: 'partial',
      invoiceNumber: null,
    });
    const audit = db.auditLogs.find((a) => a.action === 'payment.split');
    expect(audit).toMatchObject({
      resourceId: 'o-1',
      ipAddress: '1.1.1.1',
      details: { paymentCount: 2, totalAmount: 50, methods: ['cash', 'card'] },
    });
    expect(events).toHaveLength(1);
  });

  it('a card-only split has no drawer facts', async () => {
    const { service } = opsService(opsDb());
    const r = await service.createSplitPayment(
      'r-1',
      's-1',
      split([{ method: 'card', amount: 10 }]),
    );
    expect(r).not.toHaveProperty('drawerRecorded');
  });

  it('a manager with no drawer open records late cash into the last session', async () => {
    const db = opsDb();
    const { service, drawer } = opsService(db, {
      drawer: { recorded: false, open: false, lateSessionId: 'cds-9' },
    });
    const r = await service.createSplitPayment(
      'r-1',
      's-1',
      split([{ method: 'cash', amount: 10 }], { lateCash: true }),
      { actorRole: 'manager' },
    );
    expect(drawer.recordLateCash).toHaveBeenCalled();
    expect(r).toMatchObject({
      drawerRecorded: true,
      lateCash: { sessionId: 'cds-9' },
    });
  });

  it('staff asking for late cash are refused before anything is written', async () => {
    const db = opsDb();
    const { service } = opsService(db, { drawer: { open: false } });
    await expect(
      service.createSplitPayment(
        'r-1',
        's-1',
        split([{ method: 'cash', amount: 10 }], { lateCash: true }),
        { actorRole: 'staff' },
      ),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(db.payments).toHaveLength(0);
  });

  it('a business without drawers: cash recorded with no drawer, and the warning', async () => {
    const db = opsDb();
    const warning = { code: 'CASH_NOT_IN_DRAWER', message: 'x' };
    const { service } = opsService(db, {
      drawer: { recorded: false, usesDrawers: false, open: false, warning },
    });
    const r = await service.createSplitPayment(
      'r-1',
      's-1',
      split([
        { method: 'cash', amount: 10 },
        { method: 'cash', amount: 5 },
      ]),
    );
    expect(r).toMatchObject({ drawerRecorded: false, drawerWarning: warning });
  });

  it('the settling split invoices, supersedes the self-report and earns', async () => {
    const earn = jest.fn().mockResolvedValue(undefined);
    const db = opsDb({
      orders: [opsOrder({ balanceDue: 100, auditTrail: null })],
      payments: [
        opsPayment({
          id: 'p-sr',
          status: 'pending',
          amount: 100,
          idempotencyKey: 'self-report:o-1',
        }),
      ],
    });
    const { service } = opsService(db, {
      loyalty: { earnOnCompletionTx: earn },
    });
    const r = await service.createSplitPayment(
      'r-1',
      's-1',
      split([
        { method: 'card', amount: 60 },
        { method: 'upi', amount: 40 },
      ]),
    );
    expect(r).toMatchObject({
      orderPaymentStatus: 'paid',
      remainingBalance: 0,
    });
    expect(db.orders[0].invoiceNumber).toBe('INV2627/000001');
    expect(db.orders[0].auditTrail[0]).toMatchObject({
      action: 'order.payment_received',
      details: { type: 'split', invoiceNumber: 'INV2627/000001' },
    });
    expect(db.payments.find((p) => p.id === 'p-sr')?.status).not.toBe(
      'pending',
    );
    expect(earn).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['already invoiced', { invoiceNumber: 'INV2627/000009' }],
    ['an app order under s.9(5)', { taxRegime: 'ecom_9_5' }],
  ])(
    'a settling split on an order %s takes no new number',
    async (_n, over) => {
      const db = opsDb({ orders: [opsOrder(over)] });
      const { service, tax } = opsService(db);
      const r = await service.createSplitPayment(
        'r-1',
        's-1',
        split([{ method: 'card', amount: 100 }]),
      );
      expect(r.orderPaymentStatus).toBe('paid');
      expect(tax.generateInvoiceNumberInTx).not.toHaveBeenCalled();
      expect(
        db.auditLogs.find((a) => a.action === 'payment.split'),
      ).toBeTruthy();
    },
  );

  it('a split over the balance is refused on the plain read', async () => {
    const db = opsDb({ orders: [opsOrder({ balanceDue: 10 })] });
    const { service } = opsService(db);
    await expect(
      service.createSplitPayment(
        'r-1',
        's-1',
        split([{ method: 'card', amount: 20 }]),
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(db.payments).toHaveLength(0);
  });
});

const settle = (payments: unknown[], lateCash?: boolean) =>
  ({ payments, ...(lateCash !== undefined && { lateCash }) }) as never;

describe('prepareInstantSale (CH-13)', () => {
  it.each([
    ['return_credit', 'RETURN_CREDIT_TENDER_INVALID'],
    ['store_credit', 'WALLET_TENDER_INVALID'],
    ['gift_voucher', 'VOUCHER_TENDER_INVALID'],
  ])('two %s tenders are refused with %s', async (method, code) => {
    const { service } = opsService(opsDb());
    const err = await service
      .prepareInstantSale(
        'r-1',
        settle([
          { method, amount: 1 },
          { method, amount: 1 },
        ]),
      )
      .catch((e: unknown) => e);
    expect((err as BadRequestException).getResponse()).toMatchObject({ code });
  });

  it('a client-minted payment id already taken is a 409', async () => {
    const db = opsDb({ payments: [opsPayment({ id: 'dev-p-1' })] });
    const { service } = opsService(db);
    const offline = {
      online: false,
      fields: { paymentIds: ['dev-p-1'] },
    } as never;
    await expect(
      service.prepareInstantSale(
        'r-1',
        settle([{ method: 'card', amount: 10 }]),
        undefined,
        offline,
      ),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it('cash online needs a drawer; a synced command never asks', async () => {
    const { service, drawer } = opsService(opsDb(), {
      drawer: { open: false },
    });
    await expect(
      service.prepareInstantSale(
        'r-1',
        settle([{ method: 'cash', amount: 10 }]),
      ),
    ).rejects.toBeInstanceOf(ConflictException);
    drawer.hasOpenSession.mockClear();
    await service.prepareInstantSale(
      'r-1',
      settle([{ method: 'cash', amount: 10 }]),
      undefined,
      { online: false, fields: { paymentIds: [] } } as never,
    );
    expect(drawer.hasOpenSession).not.toHaveBeenCalled();
  });
});

describe('recordInstantSaleTx tenders (CH-13)', () => {
  it('each tender is recorded as sale:<orderId>:<n> with what it carries', async () => {
    applyInputs.length = 0;
    const db = opsDb();
    const { service } = opsService(db);
    const r = await db.client.$transaction((tx: never) =>
      service.recordInstantSaleTx(tx, {
        businessId: 'r-1',
        staffId: 's-1',
        orderId: 'o-1',
        settle: settle(
          [
            { method: 'card', amount: 30, transactionReference: 'T-9' },
            { method: 'cash', amount: 20, cashReceived: 25, tipAmount: 1 },
          ],
          true,
        ),
        context: { actorRole: 'manager' },
      }),
    );
    expect(applyInputs).toHaveLength(2);
    expect(applyInputs[0]).toMatchObject({
      staffId: 's-1',
      dto: {
        orderId: 'o-1',
        amount: 30,
        method: 'card',
        idempotencyKey: 'sale:o-1:0',
        transactionReference: 'T-9',
        lateCash: true,
      },
      change: 0,
      tip: 0,
      offlineMoney: false,
      offlineCash: false,
      tender: {},
      embedded: true,
    });
    expect(applyInputs[1]).toMatchObject({
      dto: { idempotencyKey: 'sale:o-1:1', cashReceived: 25, tipAmount: 1 },
      change: 4,
      tip: 1,
    });
    expect(r).toMatchObject({ change: 4, drawerRecorded: true });
    expect(r.outcomes).toHaveLength(2);
    expect(r).not.toHaveProperty('lateCashSessionId');
  });

  it('a synced offline sale: offline money, the device ids and the terminal details', async () => {
    applyInputs.length = 0;
    const db = opsDb();
    const { service } = opsService(db);
    db.client.$queryRawUnsafe = () => {
      throw new Error('stop');
    };
    await expect(
      db.client.$transaction((tx: never) =>
        service.recordInstantSaleTx(tx, {
          businessId: 'r-1',
          staffId: 's-1',
          orderId: 'o-1',
          settle: settle([
            {
              method: 'card',
              amount: 30,
              cardLast4: '4242',
              approvalCode: 'A1',
              upiReference: 'U1',
              returnCreditId: 'rc-1',
              voucherCode: 'GV-1',
            },
          ]),
          offline: {
            online: false,
            fields: { paymentIds: ['dev-p-1'] },
          } as never,
        }),
      ),
    ).rejects.toThrow('stop');
    expect(applyInputs[0]).toMatchObject({
      dto: { returnCreditId: 'rc-1', voucherCode: 'GV-1' },
      offlineMoney: true,
      offlineCash: false,
      paymentId: 'dev-p-1',
      tender: { cardLast4: '4242', approvalCode: 'A1', upiReference: 'U1' },
    });
  });
});

describe('recordInstantSaleTx pre-locks (CH-13)', () => {
  it('on account, wallet and voucher are locked before any tender, in that order', async () => {
    const db = opsDb();
    const { service } = opsService(db);
    const order: string[] = [];
    lockCustomerForCredit.mockImplementation(() => order.push('customer'));
    lockWallet.mockImplementation(() => order.push('wallet'));
    lockVoucher.mockImplementation(() => order.push('voucher'));
    // A tender body that fails at once: only the pre-locks run.
    db.client.$queryRawUnsafe = () => {
      order.push('order-lock');
      throw new Error('stop');
    };
    await expect(
      db.client.$transaction((tx: never) =>
        service.recordInstantSaleTx(tx, {
          businessId: 'r-1',
          staffId: 's-1',
          orderId: 'o-1',
          settle: settle([
            { method: 'on_account', amount: 10 },
            { method: 'store_credit', amount: 10 },
            { method: 'gift_voucher', amount: 10, voucherCode: 'GV-1' },
          ]),
        }),
      ),
    ).rejects.toThrow('stop');
    expect(order).toEqual(['customer', 'wallet', 'voucher', 'order-lock']);
    expect(lockVoucher.mock.calls[0].slice(1)).toEqual([
      'r-1',
      { codeHash: 'h:r-1:GV-1' },
    ]);
    expect(lockWallet.mock.calls[0][1]).toEqual({
      businessId: 'r-1',
      customerId: 'c-1',
      currency: 'INR',
      open: false,
    });
  });

  it('no customer on the order: no customer or wallet lock; no code: no voucher lock', async () => {
    const db = opsDb({ orders: [opsOrder({ customerId: null })] });
    const { service } = opsService(db);
    db.client.$queryRawUnsafe = () => {
      throw new Error('stop');
    };
    await expect(
      db.client.$transaction((tx: never) =>
        service.recordInstantSaleTx(tx, {
          businessId: 'r-1',
          staffId: 's-1',
          orderId: 'o-1',
          settle: settle([
            { method: 'on_account', amount: 10 },
            { method: 'store_credit', amount: 10 },
            { method: 'gift_voucher', amount: 10 },
          ]),
        }),
      ),
    ).rejects.toThrow('stop');
    expect(lockCustomerForCredit).not.toHaveBeenCalled();
    expect(lockWallet).not.toHaveBeenCalled();
    expect(lockVoucher).not.toHaveBeenCalled();
  });

  it('cash handed over short of the tender and tip is refused', async () => {
    const db = opsDb();
    const { service } = opsService(db);
    await expect(
      db.client.$transaction((tx: never) =>
        service.recordInstantSaleTx(tx, {
          businessId: 'r-1',
          staffId: 's-1',
          orderId: 'o-1',
          settle: settle([
            { method: 'cash', amount: 10, cashReceived: 10.5, tipAmount: 1 },
          ]),
        }),
      ),
    ).rejects.toThrow('Cash received is less than payment amount');
  });
});
