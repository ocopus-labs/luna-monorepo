// OFF-06: offline tenders and UPI to verify, on the in-memory money db
// (test/helpers/fake-sync-env.ts), as sync.service.spec.ts. Sibling services and barrels are stubbed
// as in order-money.spec.ts; transactions, locks, pricing, payment state and
// the capture signatures are real.
jest.mock('src/lib/billing/order-quota', () => ({
  ...jest.requireActual('src/lib/billing/order-quota'),
  consumeOrderQuota: jest.fn().mockResolvedValue({ used: 1, limit: -1 }),
}));
jest.mock('src/modules/inventory', () => ({
  // The pure flag reader the order service reads through the barrel.
  inventoryFlagsOf: jest.requireActual('src/modules/inventory/inventory-flags')
    .inventoryFlagsOf,
  RefundRestockService: class RefundRestockService {},
}));
jest.mock('src/modules/order/order.gateway', () => ({
  OrderGateway: class OrderGateway {},
}));
jest.mock('src/modules/subscription/usage-tracking.service', () => ({
  UsageTrackingService: class UsageTrackingService {},
}));
jest.mock('src/modules/table/table.service', () => ({
  TableService: class TableService {},
}));
jest.mock('src/modules/loyalty/loyalty.service', () => ({
  LoyaltyService: class LoyaltyService {},
}));
jest.mock('src/modules/tax/tax.service', () => ({
  TaxService: class TaxService {},
}));
jest.mock('src/modules/tax', () => ({
  TaxService: class TaxService {},
  // The pure helpers the order service reads through the barrel.
  resolvePlaceOfSupply: jest.requireActual(
    'src/modules/tax/utils/place-of-supply',
  ).resolvePlaceOfSupply,
  resolveTaxSettings: jest.requireActual('src/modules/tax/utils/tax-settings')
    .resolveTaxSettings,
  // ORD-4: the payment service takes the credit-note allocator from the barrel.
  assignCreditNoteNumberInTx: jest.requireActual(
    'src/modules/tax/utils/credit-note-number',
  ).assignCreditNoteNumberInTx,
}));
jest.mock('src/modules/inventory/inventory.service', () => ({
  InventoryService: class InventoryService {},
}));
jest.mock('src/modules/menu/menu.service', () => ({
  MenuService: class MenuService {},
}));
jest.mock('src/modules/cash-drawer', () => ({
  CashDrawerService: class CashDrawerService {},
}));
jest.mock('src/modules/payment/razorpay/razorpay.service', () => ({
  RazorpayService: class RazorpayService {},
}));
jest.mock('src/modules/payment/gateways/stripe.gateway', () => ({
  StripeGateway: class StripeGateway {},
}));
jest.mock('src/modules/prisma/prisma.service', () => ({
  PrismaService: class PrismaService {},
}));
jest.mock('src/lib/common', () => ({
  // The real exports first (decorators the barrels' controllers use), then the stubs.
  ...jest.requireActual('src/lib/common'),
  ...jest.requireActual('src/lib/common/utils/idempotency.util'),
  generateOrderNumber: () => `ORD-${Math.random().toString(36).slice(2, 9)}`,
  generatePaymentNumber: () => `PAY-${Math.random().toString(36).slice(2)}`,
  generateReceiptNumber: () => 'RCPT',
  PrintService: class PrintService {},
}));
jest.mock('src/lib/events', () => ({
  emitTableUpdated: jest.fn(),
  OrderCreatedEvent: class OrderCreatedEvent {},
  OrderCompletedEvent: class OrderCompletedEvent {},
  OrderStatusChangedEvent: class OrderStatusChangedEvent {},
}));

import { Logger } from '@nestjs/common';
import {
  BIZ,
  createSyncEnv,
  line,
  testUuid,
  type SyncEnv,
} from '../../../test/helpers/fake-sync-env';

beforeEach(() => {
  jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
  jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
  jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
});
afterEach(() => jest.restoreAllMocks());

type Opts = Parameters<SyncEnv['cmd']>[2];

/** An offline takeaway of one Dosa (₹80 + 5 % = ₹84). */
async function placed(env: SyncEnv, opts: Opts = {}) {
  const orderId = testUuid();
  const command = env.cmd(
    'order.create',
    {
      orderType: 'takeaway',
      items: [{ ...line('m-dosa', 'Dosa', 1), basePrice: 80 }],
      offline: {
        orderId,
        lineIds: [testUuid()],
        localRef: 'A1-0001',
        capturedUnitPrices: [80],
      },
    },
    opts,
  );
  await env.send([command]);
  return { orderId, command };
}

const pay = (
  env: SyncEnv,
  orderId: string,
  amount: number,
  method: 'cash' | 'card' | 'upi',
  extra: Record<string, unknown> = {},
  opts: Opts = {},
) =>
  env.cmd(
    'payment.record',
    {
      orderId,
      amount,
      method,
      ...extra,
      offline: { paymentId: testUuid(), ...((extra.offline as object) ?? {}) },
    },
    opts,
  );

const order = (env: SyncEnv, id: string) =>
  env.db.orders.find((o) => o.id === id)!;

describe('OFF-06 — offline tenders (offline-write-brief §8.1, §8.2)', () => {
  it('a card on a standalone terminal: verification manual, only the last 4 and the approval code kept', async () => {
    const env = createSyncEnv();
    const { orderId } = await placed(env);
    const res = await env.send([
      pay(env, orderId, 84, 'card', {
        cardLast4: '4242',
        approvalCode: 'A1B2C3',
      }),
    ]);
    expect(res.results[0]).toMatchObject({
      outcome: 'applied',
      server: { paymentStatus: 'paid', balanceDue: 0 },
    });
    const p = env.db.payments[0];
    expect(p.verification).toBe('manual');
    expect(p.receipt).toMatchObject({
      cardLast4: '4242',
      approvalCode: 'A1B2C3',
    });
    // No card number anywhere. Random ids and hashes (UUIDs, the SHA-256
    // idempotency hash, the payment number) can hold a long digit run by
    // chance, so they are taken out before the scan.
    const scanned = JSON.stringify(p)
      .replace(
        /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g,
        '<uuid>',
      )
      .replace(/[0-9a-f]{64}/g, '<hash>')
      .replace(/PAY-[0-9a-z]+/g, '<number>');
    expect(scanned).not.toMatch(/\d{12,19}/);
  });

  it('a card without the last 4 or the approval code, or with a full card number, is refused (nothing stored)', async () => {
    const env = createSyncEnv();
    const { orderId } = await placed(env);
    for (const extra of [
      { approvalCode: 'A1B2C3' },
      { cardLast4: '4242' },
      { cardLast4: '4242424242424242', approvalCode: 'A1B2C3' },
    ]) {
      const res = await env.send([pay(env, orderId, 84, 'card', extra)]);
      expect(res.results[0]).toMatchObject({ outcome: 'rejected' });
    }
    expect(env.db.payments).toHaveLength(0);
  });

  it('free text never rides an offline payment (a card number can’t hide in transactionReference)', async () => {
    const env = createSyncEnv();
    const { orderId } = await placed(env);
    const res = await env.send([
      pay(env, orderId, 84, 'card', {
        cardLast4: '4242',
        approvalCode: 'A1B2C3',
        transactionReference: '4242424242424242',
      }),
    ]);
    expect(res.results[0]).toMatchObject({
      outcome: 'rejected',
      code: 'OFFLINE_COMMAND_INVALID',
    });
    expect(env.db.payments).toHaveLength(0);
  });

  it('UPI on a static QR: unverified, counts toward the order, flagged for the verify list', async () => {
    const env = createSyncEnv();
    const { orderId } = await placed(env);
    const res = await env.send([
      pay(env, orderId, 84, 'upi', { upiReference: '412345678901' }),
    ]);
    expect(res.results[0]).toMatchObject({
      outcome: 'applied_with_flags',
      flags: ['upi_unverified'],
      server: { paymentStatus: 'paid', balanceDue: 0 },
    });
    expect(env.db.payments[0].verification).toBe('unverified');
    expect(env.db.payments[0].receipt.upiReference).toBe('412345678901');
  });

  it('a split across cash, card and UPI: one command per part, the order paid once', async () => {
    const env = createSyncEnv();
    const { orderId } = await placed(env);
    const res = await env.send([
      pay(env, orderId, 50, 'cash', { cashReceived: 50 }),
      pay(env, orderId, 20, 'card', {
        cardLast4: '1111',
        approvalCode: 'XY12',
      }),
      pay(env, orderId, 14, 'upi', { offline: { settles: true } }),
    ]);
    expect(res.results.map((r) => r.outcome)).toEqual([
      'applied',
      'applied',
      'applied_with_flags',
    ]);
    expect(env.db.payments.map((p) => p.method).sort()).toEqual([
      'card',
      'cash',
      'upi',
    ]);
    expect(order(env, orderId)).toMatchObject({ paymentStatus: 'paid' });
    expect(Number(order(env, orderId).balanceDue)).toBe(0);
  });

  it('a suspect device clock can’t pick an old drawer session: the cash goes to the session open now, flagged', async () => {
    const now = Date.now();
    const env = createSyncEnv({
      drawers: [
        {
          id: 'd-old',
          businessId: BIZ,
          status: 'closed',
          openedAt: new Date(now - 10 * 86_400_000),
          closedAt: new Date(now - 9 * 86_400_000),
        },
        {
          id: 'd-now',
          businessId: BIZ,
          status: 'open',
          openedAt: new Date(now - 3600_000),
        },
      ],
    });
    const { orderId } = await placed(env);
    const res = await env.send([
      pay(
        env,
        orderId,
        84,
        'cash',
        {},
        {
          capturedAt: new Date(now - 9.5 * 86_400_000),
        },
      ),
    ]);
    expect(res.results[0].flags).toEqual(
      expect.arrayContaining(['clock_suspect', 'late_cash']),
    );
    expect(
      env.db.cashDrawerSessions.find((s) => s.id === 'd-old')!.cashIn ?? [],
    ).toHaveLength(0);
  });

  it('ORD-5: a payment with return credit is refused from a synced command', async () => {
    const env = createSyncEnv();
    const { orderId } = await placed(env);
    const res = await env.send([
      pay(env, orderId, 84, 'return_credit' as never),
    ]);
    expect(res.results[0]).toMatchObject({
      outcome: 'rejected',
      code: 'OFFLINE_RETURN_CREDIT_NOT_ALLOWED',
    });
    expect(env.db.payments).toHaveLength(0);
  });

  it('RX-31: putting a bill on account is refused from a synced command (the limit is server-held)', async () => {
    const env = createSyncEnv();
    const { orderId } = await placed(env);
    const res = await env.send([pay(env, orderId, 84, 'on_account' as never)]);
    expect(res.results[0]).toMatchObject({
      outcome: 'rejected',
      code: 'ON_ACCOUNT_OFFLINE_NOT_ALLOWED',
    });
    expect(env.db.payments).toHaveLength(0);
  });

  it('RX-48: store credit and gift vouchers are refused from a synced command (server-held)', async () => {
    const env = createSyncEnv();
    const { orderId } = await placed(env);
    const wallet = await env.send([
      pay(env, orderId, 84, 'store_credit' as never),
    ]);
    expect(wallet.results[0]).toMatchObject({
      outcome: 'rejected',
      code: 'WALLET_OFFLINE_NOT_ALLOWED',
    });
    const voucher = await env.send([
      { ...pay(env, orderId, 84, 'gift_voucher' as never) },
    ]);
    expect(voucher.results[0]).toMatchObject({
      outcome: 'rejected',
      code: 'VOUCHER_OFFLINE_NOT_ALLOWED',
    });
    expect(env.db.payments).toHaveLength(0);
  });

  it('a tender the person’s grant doesn’t list is refused', async () => {
    const env = createSyncEnv();
    const { orderId } = await placed(env);
    const staff = env.grant.claims.staff.find((s) => s.uid === 'u-staff')!;
    staff.caps.tenders = ['cash'];
    const res = await env.send([pay(env, orderId, 84, 'upi')]);
    expect(res.results[0]).toMatchObject({
      outcome: 'rejected',
      code: 'OFFLINE_TENDER_UNAVAILABLE',
    });
  });

  it('caps travel in the grant and are re-checked: cash + card + UPI over the period, and UPI per payment, are recorded and flagged for staff', async () => {
    const env = createSyncEnv();
    env.grant.claims.limits.cashPerPeriod = 100;
    env.grant.claims.limits.upiPerTxn = 30;
    const a = await placed(env);
    const b = await placed(env);
    const res = await env.send([
      pay(env, a.orderId, 84, 'card', {
        cardLast4: '1234',
        approvalCode: 'OK99',
      }),
      // 84 + 40 > 100 for the period, and 40 > 30 for one UPI payment.
      pay(env, b.orderId, 40, 'upi'),
    ]);
    expect(res.results[0].outcome).toBe('applied');
    expect(res.results[1]).toMatchObject({ outcome: 'applied_with_flags' });
    expect(res.results[1].flags).toEqual(
      expect.arrayContaining([
        'cash_over_offline_cap',
        'upi_over_offline_cap',
        'upi_unverified',
      ]),
    );
    expect(env.db.payments).toHaveLength(2);
  });

  it('over a cap, a MANAGER on the device takes it: noted, not flagged', async () => {
    const env = createSyncEnv();
    env.grant.claims.limits.cashPerPeriod = 50;
    const { orderId } = await placed(env, { actor: 'u-mgr' });
    const res = await env.send([
      pay(env, orderId, 84, 'cash', { cashReceived: 100 }, { actor: 'u-mgr' }),
    ]);
    expect(res.results[0].flags ?? []).not.toContain('cash_over_offline_cap');
    expect(env.db.payments).toHaveLength(1);
  });

  it('drawer: cash goes to the session open when it was taken; a session closed since gets it as late cash; none open then = late_cash', async () => {
    const now = Date.now();
    const env = createSyncEnv({
      drawers: [
        {
          id: 'd-closed',
          businessId: BIZ,
          status: 'closed',
          openedAt: new Date(now - 55 * 60_000),
          closedAt: new Date(now - 35 * 60_000),
        },
        {
          id: 'd-open',
          businessId: BIZ,
          status: 'open',
          openedAt: new Date(now - 30 * 60_000),
        },
      ],
    });
    const inClosed = await placed(env);
    const inOpen = await placed(env);
    const inGap = await placed(env);
    const res = await env.send([
      pay(
        env,
        inClosed.orderId,
        84,
        'cash',
        {},
        {
          capturedAt: new Date(now - 45 * 60_000),
        },
      ),
      pay(
        env,
        inOpen.orderId,
        84,
        'cash',
        {},
        {
          capturedAt: new Date(now - 10 * 60_000),
        },
      ),
      pay(
        env,
        inGap.orderId,
        84,
        'cash',
        {},
        {
          capturedAt: new Date(now - 32 * 60_000),
        },
      ),
    ]);
    expect(res.results[0].flags).toContain('late_cash');
    expect(res.results[1].flags ?? []).not.toContain('late_cash');
    expect(res.results[2].flags).toContain('late_cash');
    const sessions = env.db.cashDrawerSessions;
    expect(sessions.find((s) => s.id === 'd-closed')!.cashIn).toEqual([
      expect.objectContaining({ amount: 84, late: true }),
    ]);
    expect(sessions.find((s) => s.id === 'd-open')!.cashIn).toEqual([
      expect.objectContaining({ amount: 84 }),
    ]);
    // Card and UPI never touch a drawer.
    const card = await placed(env);
    await env.send([
      pay(env, card.orderId, 84, 'card', {
        cardLast4: '9999',
        approvalCode: 'ZZ11',
      }),
    ]);
    expect(sessions.find((s) => s.id === 'd-open')!.cashIn).toHaveLength(1);
  });

  /**
   * The till priced Dosa at ₹70 from revision R, which the server knows
   * (its price book row) but can't honour: R was replaced before the grant
   * was issued, so the device shouldn't still have had it. The server
   * charges today's ₹80 (+ 5 % = ₹84).
   */
  function staleRevision(env: SyncEnv) {
    const issued = env.grant.claims.iat * 1000;
    const r = env.publishMenu(
      (items) => {
        items.find((i) => i.id === 'm-dosa')!.price = 70;
      },
      new Date(issued - 2 * 3600_000),
    );
    env.publishMenu(
      (items) => {
        items.find((i) => i.id === 'm-dosa')!.price = 80;
      },
      new Date(issued - 30 * 60_000),
    );
    return r;
  }
  const createAt = (env: SyncEnv, menuRevision: number, unit: number) => {
    const orderId = testUuid();
    const command = env.cmd(
      'order.create',
      {
        orderType: 'takeaway',
        items: [{ ...line('m-dosa', 'Dosa', 1), basePrice: unit }],
        offline: {
          orderId,
          lineIds: [testUuid()],
          localRef: 'A1-0002',
          capturedUnitPrices: [unit],
        },
      },
      { menuRevision },
    );
    return { orderId, command };
  };

  it('§4.1 fallback: a bill re-priced up from a price the server’s book holds, paid in full at the till, is written off in the payment transaction', async () => {
    const env = createSyncEnv();
    const r = staleRevision(env);
    const { orderId, command } = createAt(env, r, 70);
    const created = await env.send([command]);
    expect(created.results[0].flags).toContain('repriced');
    expect(order(env, orderId).pricing.total).toBeCloseTo(84, 2);
    expect(order(env, orderId).items[0].offlineCapturedUnitPrice).toBe(70);
    // The guest paid ₹73.50 (70 + 5 %) and the till saw the bill settled.
    const res = await env.send([
      pay(env, orderId, 73.5, 'cash', {
        cashReceived: 100,
        offline: { settles: true },
      }),
    ]);
    expect(res.results[0]).toMatchObject({
      server: { paymentStatus: 'paid', balanceDue: 0 },
    });
    expect(res.results[0].flags).toContain('offline_price_adjustment');
    const o = order(env, orderId);
    expect(o.pricing.total).toBeCloseTo(73.5, 2);
    expect(o.offlineFlags).toContain('offline_price_adjustment');
    expect(o.discountsApplied).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ reason: 'offline_price_adjustment' }),
      ]),
    );
    expect(o.items[0].offlineCapturedUnitPrice).toBeUndefined();
  });

  it('§4.1 fallback never trusts the device’s figure alone: a price not in the book gets no write-off', async () => {
    const env = createSyncEnv();
    // Cites the current revision but claims ₹10: only the flag.
    const { orderId, command } = createAt(env, env.menu.revision, 10);
    await env.send([command]);
    expect(
      order(env, orderId).items[0].offlineCapturedUnitPrice,
    ).toBeUndefined();
    const res = await env.send([
      pay(env, orderId, 10.5, 'cash', { offline: { settles: true } }),
    ]);
    expect(res.results[0].server).toMatchObject({ paymentStatus: 'partial' });
    expect(res.results[0].flags ?? []).not.toContain(
      'offline_price_adjustment',
    );
    expect(order(env, orderId).pricing.total).toBeCloseTo(84, 2);
  });

  it('§4.1 fallback: a part payment (no settles) leaves the balance due', async () => {
    const env = createSyncEnv();
    const r = staleRevision(env);
    const { orderId, command } = createAt(env, r, 70);
    await env.send([command]);
    const res = await env.send([pay(env, orderId, 40, 'cash')]);
    expect(res.results[0].server).toMatchObject({ paymentStatus: 'partial' });
    expect(res.results[0].flags ?? []).not.toContain(
      'offline_price_adjustment',
    );
    expect(order(env, orderId).pricing.total).toBeCloseTo(84, 2);
  });

  it('§4.1 fallback: a payment that fails after the write-off rolls the write-off back with it', async () => {
    const env = createSyncEnv();
    const r = staleRevision(env);
    const { orderId, command } = createAt(env, r, 70);
    await env.send([command]);
    env.failNextTransactions(1);
    const res = await env.send([
      pay(env, orderId, 73.5, 'cash', { offline: { settles: true } }),
    ]);
    expect(res.results[0].outcome).toBe('retry');
    const o = order(env, orderId);
    expect(o.pricing.total).toBeCloseTo(84, 2);
    expect(o.items[0].offlineCapturedUnitPrice).toBe(70);
    expect(env.db.payments).toHaveLength(0);
  });
});

describe('OFF-06 — Payments › UPI to verify (BE-OFF-11)', () => {
  async function upiPaid(env: SyncEnv) {
    const { orderId } = await placed(env);
    await env.send([pay(env, orderId, 84, 'upi')]);
    return { orderId, paymentId: env.db.payments.at(-1)!.id as string };
  }

  it('lists unverified UPI; confirm → verified and its review flag acknowledged', async () => {
    const env = createSyncEnv();
    const { orderId, paymentId } = await upiPaid(env);
    const list = await env.payments.listUpiToVerify(BIZ);
    expect(list.openCount).toBe(1);
    expect(list.items[0]).toMatchObject({
      paymentId,
      orderId,
      amount: 84,
      verification: 'unverified',
    });
    const r = await env.payments.confirmUpiPayment(BIZ, paymentId, 'u-mgr');
    expect(r).toMatchObject({
      verification: 'verified',
      paymentStatus: 'paid',
    });
    expect(env.db.payments[0].verification).toBe('verified');
    expect(order(env, orderId).offlineReviewedFlags).toContain(
      'upi_unverified',
    );
    await expect(
      env.payments.confirmUpiPayment(BIZ, paymentId, 'u-mgr'),
    ).rejects.toMatchObject({
      response: expect.objectContaining({
        code: 'UPI_VERIFICATION_NOT_PENDING',
      }),
    });
  });

  it('not received → disputed: the balance is a receivable again (partial, flagged), the invoice stands', async () => {
    const env = createSyncEnv({ invoicing: true });
    const { orderId, paymentId } = await upiPaid(env);
    const invoice = order(env, orderId).invoiceNumber;
    expect(invoice).toBeTruthy();
    const r = await env.payments.disputeUpiPayment(
      BIZ,
      paymentId,
      'u-mgr',
      'Not on the statement',
    );
    expect(r).toMatchObject({
      verification: 'disputed',
      paymentStatus: 'partial',
      balanceDue: 84,
    });
    const o = order(env, orderId);
    expect(o.paymentStatus).toBe('partial');
    expect(o.offlineFlags).toContain('upi_disputed');
    expect(o.invoiceNumber).toBe(invoice);
    expect(env.db.refunds ?? []).toHaveLength(0);
    // Nothing arrived, so nothing can be refunded from it.
    await expect(
      env.payments.processRefund(BIZ, paymentId, 'u-mgr', {
        amount: 10,
        reason: 'test',
        refundMethod: 'upi',
        idempotencyKey: testUuid(),
      } as never),
    ).rejects.toMatchObject({
      response: expect.objectContaining({ code: 'REFUND_NOT_ALLOWED' }),
    });
    // Another business's manager can't touch it.
    await expect(
      env.payments.disputeUpiPayment('r-2', paymentId, 'u-mgr'),
    ).rejects.toMatchObject({ status: 404 });
  });
});
