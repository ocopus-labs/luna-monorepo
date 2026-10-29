/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-return -- fake-db rows and jest mock args are untyped */
// CH-12: characterisation of line-return refund branches the full API unit
// suite never reached (hit-log probe run over every API spec; only e2e did):
//  - RX-31 on-account money goes back onto the account first, under the
//    customer's lock (after the order's);
//  - RX-48 a return to store credit: refused without the bill's customer,
//    a gateway payment credited to the customer's wallet (never the
//    gateway), a wallet payment back onto its wallet, a voucher payment
//    back onto its voucher, with the wallet / voucher locks taken first;
//  - afterReturn announcing the returned stock.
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
const calls: string[] = [];
/** A stand-in that logs its arguments (all but the tx) in call order. */
function logged(name: string, result: unknown = undefined) {
  return (...args: unknown[]) => {
    calls.push(`${name}:${JSON.stringify(args.slice(1))}`);
    return Promise.resolve(result);
  };
}
jest.mock('src/lib/stored-value', () => ({
  ...jest.requireActual('src/lib/stored-value'),
  restoreWalletTx: logged('restoreWallet', { balanceAfter: 1 }),
  restoreVoucherTx: logged('restoreVoucher', { balanceAfter: 1 }),
  creditReturnToWalletTx: logged('creditReturn', { balanceAfter: 77 }),
  lockWallet: logged('lockWallet'),
  lockVoucher: logged('lockVoucher'),
  walletOwnerOf: (_tx: unknown, _b: string, id: string) =>
    Promise.resolve(`owner-of-${id}`),
}));
jest.mock('src/lib/receivables', () => ({
  ...jest.requireActual('src/lib/receivables'),
  lockCustomerForCredit: logged('lockCustomer'),
}));

import { Logger } from '@nestjs/common';
import type { ReturnRefundRequest } from 'src/lib/orders/returns';
import {
  razorpayPayment,
  refundDb,
  refundOrder,
  refundPayment,
  refundService,
} from '../../../test/helpers/refund-fixtures';
import type { FakeMoneyDb } from '../../../test/helpers/fake-money-db';

const returnReq = (
  overrides: Partial<ReturnRefundRequest> = {},
): ReturnRefundRequest => ({
  businessId: 'r-1',
  staffId: 'mgr-1',
  orderId: 'o-1',
  order: { ...refundOrder(), invoicedAt: null } as never,
  returnId: 'ret-1',
  amount: 30,
  taxable: 30,
  tax: 0,
  refundMethod: 'original',
  restock: [],
  ...overrides,
});

/** Stored-value ledgers the return's pre-lock reads. */
function withLedgers(
  db: FakeMoneyDb,
  ledgers: { wallet?: unknown[]; voucher?: unknown[] },
) {
  db.client.walletEntry = {
    findMany: jest.fn().mockResolvedValue(ledgers.wallet ?? []),
  };
  db.client.giftVoucherEntry = {
    findMany: jest.fn().mockResolvedValue(ledgers.voucher ?? []),
  };
}

function runReturn(db: FakeMoneyDb, req: Partial<ReturnRefundRequest>) {
  const { service } = refundService(db);
  return db.client.$transaction((tx: unknown) =>
    service.refundReturnTx(tx as never, returnReq(req)),
  );
}

beforeEach(() => {
  calls.length = 0;
  jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
});
afterEach(() => jest.restoreAllMocks());

describe('CH-12 returns: RX-31 on account first', () => {
  it('takes the customer’s lock and credits the account before any money', async () => {
    const db = refundDb({
      payments: [
        refundPayment({ id: 'p-acct', method: 'on_account', amount: 50 }),
        refundPayment({ id: 'p-cash', paymentNumber: 'PAY-2', amount: 50 }),
      ],
    });
    withLedgers(db, {});
    const out = await runReturn(db, { amount: 30 });
    expect(calls).toEqual(['lockCustomer:["r-1","c-1"]']);
    expect(out.refunds.map((r) => [r.paymentId, r.method])).toEqual([
      ['p-acct', 'on_account'],
    ]);
    expect(db.lockLog).toEqual([]);
  });
});

describe('CH-12 returns: RX-48 store credit', () => {
  it('needs the bill’s customer, before any refund is written', async () => {
    const db = refundDb({ orders: [refundOrder({ customerId: null })] });
    withLedgers(db, {});
    await expect(
      runReturn(db, { refundMethod: 'store_credit' }),
    ).rejects.toMatchObject({ response: { code: 'WALLET_CUSTOMER_REQUIRED' } });
    expect(db.refunds).toHaveLength(0);
  });

  it('credits a gateway payment’s share to the customer’s wallet', async () => {
    const db = refundDb({ payments: [razorpayPayment()] });
    withLedgers(db, {});
    const out = await runReturn(db, { refundMethod: 'store_credit' });
    expect(calls).toEqual([
      'lockWallet:[{"businessId":"r-1","customerId":"owner-of-c-1","currency":"INR","open":true}]',
      'creditReturn:[{"businessId":"r-1","customerId":"c-1","returnId":"ret-1","orderId":"o-1","amount":30,"currency":"INR","staffId":"mgr-1"}]',
    ]);
    // CH-FX3: what was credited as the return's line, beside the balance.
    expect(out).toMatchObject({
      walletAmount: 30,
      walletCreditedAmount: 30,
      walletBalanceAfter: 77,
    });
    expect(out.refunds[0]).toMatchObject({ method: 'store_credit' });
  });

  it('puts a wallet payment back onto its wallet, locked first', async () => {
    const db = refundDb({
      payments: [refundPayment({ method: 'store_credit' })],
    });
    withLedgers(db, {
      wallet: [{ customerId: 'c-9', currency: 'INR' }],
    });
    const out = await runReturn(db, {});
    expect(calls[0]).toBe(
      'lockWallet:[{"businessId":"r-1","customerId":"owner-of-c-9","currency":"INR","open":true}]',
    );
    expect(calls[1]).toMatch(
      /^restoreWallet:\[\{"businessId":"r-1","paymentId":"p-1"/,
    );
    expect(out).not.toHaveProperty('walletBalanceAfter');
    // CH-FX3: restored to its own wallet, so nothing was credited as the
    // return's line: `walletAmount` counts it, `walletCreditedAmount` not.
    expect(out).not.toHaveProperty('walletCreditedAmount');
    expect(out.walletAmount).toBe(30);
  });

  // CH-FX3 bug 7: a return's result carried two different wallet figures
  // under one name; the credited part now has its own field.
  it('a wallet payment and a money payment both to the wallet: total vs credited (CH-FX3)', async () => {
    const db = refundDb({
      payments: [
        razorpayPayment({ id: 'p-g', amount: 50 }),
        refundPayment({
          id: 'p-w',
          paymentNumber: 'PAY-2',
          method: 'store_credit',
          amount: 20,
        }),
      ],
    });
    withLedgers(db, { wallet: [{ customerId: 'c-1', currency: 'INR' }] });
    const out = await runReturn(db, {
      amount: 60,
      taxable: 60,
      refundMethod: 'store_credit',
    });
    expect(out.refunds.map((r) => [r.paymentId, r.amount])).toEqual([
      ['p-g', 50],
      ['p-w', 10],
    ]);
    expect(out).toMatchObject({
      walletAmount: 60,
      walletCreditedAmount: 50,
      walletBalanceAfter: 77,
    });
  });

  it('puts a voucher payment back onto its voucher, locked first', async () => {
    const db = refundDb({
      payments: [refundPayment({ method: 'gift_voucher' })],
    });
    withLedgers(db, { voucher: [{ voucherId: 'v-2' }, { voucherId: 'v-1' }] });
    const out = await runReturn(db, {});
    expect(calls.slice(0, 2)).toEqual([
      'lockVoucher:["r-1",{"id":"v-1"}]',
      'lockVoucher:["r-1",{"id":"v-2"}]',
    ]);
    expect(calls[2]).toMatch(/^restoreVoucher:/);
    expect(out.refunds[0]).toMatchObject({ method: 'gift_voucher' });
  });
});

describe('CH-12 afterReturn', () => {
  it('announces the returned stock and asks for no drawer warning', async () => {
    const db = refundDb({});
    const restock = { emit: jest.fn() };
    const { service, drawer } = refundService(db, { restock });
    const stockStates = [{ catalogItemId: 'i-1' }] as never;
    const warning = await service.afterReturn('r-1', 'o-1', {
      refunds: [],
      orderPaymentStatus: 'paid',
      drawerRecorded: true,
      cashForNonCash: null,
      stockStates,
      creditAmount: 0,
      walletAmount: 0,
    });
    expect(warning).toBeUndefined();
    expect(restock.emit).toHaveBeenCalledWith('r-1', stockStates);
    expect(drawer.unrecordedCashWarning).not.toHaveBeenCalled();
  });
});
