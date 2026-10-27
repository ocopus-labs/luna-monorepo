// ORD-3: the instant sale. Sibling services and barrels are stubbed as in
// sync-invoice.spec.ts.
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

// ORD-3: the instant sale (`POST …/orders` with `settle`) on the in-memory
// money db, as sync-invoice.spec.ts: transactions (with rollback), order
// locks, pricing, payment state, the invoice allocator and the offline
// capture signatures are real; the drawer service is the env's twin.

beforeEach(() => {
  jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
  jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
  jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
});
afterEach(() => {
  jest.useRealTimers();
  jest.restoreAllMocks();
});

const ctx = { actorRole: 'staff', ipAddress: '127.0.0.1' };

/** Dosa 80 + 5 % = 84; Tea 20 + 5 % = 21. */
function sale(
  env: SyncEnv,
  settle: Record<string, unknown> | undefined,
  over: Record<string, unknown> = {},
  context: Record<string, unknown> = ctx,
) {
  return env.orders.createOrder(
    BIZ,
    'u-staff',
    'Asha',
    {
      orderType: 'counter',
      items: [{ ...line('m-dosa', 'Dosa'), basePrice: 80 }],
      ...(settle && { settle, idempotencyKey: testUuid() }),
      ...over,
    } as never,
    context as never,
  ) as Promise<any>;
}

const drawer = (env: SyncEnv) =>
  (env.payments as any).cashDrawerService as Record<string, jest.Mock>;

/** Fake Date only, so promises and the transaction mocks still run. */
const freezeAt = (at: Date) =>
  jest.useFakeTimers({
    now: at,
    doNotFake: [
      'nextTick',
      'setImmediate',
      'clearImmediate',
      'setTimeout',
      'clearTimeout',
      'setInterval',
      'clearInterval',
      'queueMicrotask',
    ],
  });

describe('ORD-3 instant sale — online', () => {
  it('one cash tender: created, paid, invoiced and completed in one call; change from cash handed over', async () => {
    const env = createSyncEnv({ invoicing: true });
    const res = await sale(env, {
      payments: [{ method: 'cash', amount: 84, cashReceived: 100 }],
    });
    const o = env.db.orders.find((r) => r.id === res.order.id)!;
    expect(o).toMatchObject({
      orderType: 'counter',
      status: 'completed',
      paymentStatus: 'paid',
      balanceDue: 0,
    });
    expect(o.invoiceNumber).toMatch(/^INV\d{4}\/000001$/);
    expect(o.invoicedAt).toBeInstanceOf(Date);
    // An online sale is supplied at its invoice.
    expect(o.suppliedAt ?? null).toBeNull();
    expect(o.actualCompletionTime).toBeInstanceOf(Date);
    expect(o.timestamps.completedAt).toBeTruthy();
    expect(o.items.map((i: any) => i.status)).toEqual(['served']);
    // The response is the final order, with the sale block.
    expect(res.order).toMatchObject({
      status: 'completed',
      invoiceNumber: o.invoiceNumber,
    });
    expect(res.sale.payments).toHaveLength(1);
    expect(res.sale.change).toBe(16);
    expect(res.sale.drawerRecorded).toBe(true);
    // One payment, the cash in the drawer once, inside the transaction.
    expect(env.db.payments).toHaveLength(1);
    expect(env.db.payments[0]).toMatchObject({
      orderId: o.id,
      method: 'cash',
      status: 'completed',
      idempotencyKey: `sale:${o.id}:0`,
    });
    expect(Number(env.db.payments[0].amount)).toBe(84);
    expect(drawer(env).recordTransaction).toHaveBeenCalledTimes(1);
    expect(drawer(env).recordTransaction.mock.calls[0][1]).toMatchObject({
      type: 'payment',
      amount: 84,
      paymentId: env.db.payments[0].id,
    });
    expect(drawer(env).recordTransaction.mock.calls[0][2]).toBeDefined();
    // Audit: the create, the payment and the close; no KOT.
    const actions = env.db.auditLogs.map((a) => a.action);
    expect(actions).toEqual(
      expect.arrayContaining([
        'order.create',
        'payment.create',
        'order.completed',
      ]),
    );
    expect(o.auditTrail.map((e: any) => e.action)).toEqual([
      'order.create',
      'order.payment_received',
      'order.status_completed',
    ]);
    expect(o.auditTrail.some((e: any) => /kot/.test(e.action))).toBe(false);
  });

  it('split tenders: one number from the tender that settles; only the cash reaches the drawer', async () => {
    const env = createSyncEnv({ invoicing: true });
    const res = await sale(
      env,
      {
        payments: [
          { method: 'cash', amount: 50 },
          { method: 'upi', amount: 55 },
        ],
      },
      {
        items: [
          { ...line('m-dosa', 'Dosa'), basePrice: 80 },
          { ...line('m-tea', 'Tea'), basePrice: 20 },
        ],
      },
    );
    expect(res.order.status).toBe('completed');
    expect(env.db.payments.map((p) => [p.method, Number(p.amount)])).toEqual([
      ['cash', 50],
      ['upi', 55],
    ]);
    const o = env.db.orders[0];
    expect(o.invoiceNumber).toMatch(/\/000001$/);
    const invoiced = o.auditTrail.filter((e: any) => e.details?.invoiceNumber);
    expect(invoiced).toHaveLength(1);
    expect(invoiced[0].details).toMatchObject({ method: 'upi' });
    expect(drawer(env).recordTransaction).toHaveBeenCalledTimes(1);
    expect(env.db.invoiceCounters).toHaveLength(1);
  });

  it('payments that miss the server total are refused before anything is written', async () => {
    const env = createSyncEnv({ invoicing: true });
    for (const amount of [80, 85]) {
      await expect(
        sale(env, { payments: [{ method: 'cash', amount }] }),
      ).rejects.toMatchObject({
        status: 409,
        response: {
          code: 'INSTANT_SALE_TOTAL_MISMATCH',
          details: { expected: 84, tendered: amount },
        },
      });
    }
    expect(env.db.orders).toHaveLength(0);
    expect(env.db.payments).toHaveLength(0);
    expect(env.db.invoiceCounters).toHaveLength(0);
  });

  it('a client total never prices the sale: the basePrice sent is checked, the menu price charged', async () => {
    const env = createSyncEnv({ invoicing: true });
    await expect(
      sale(
        env,
        { payments: [{ method: 'cash', amount: 10.5 }] },
        { items: [{ ...line('m-dosa', 'Dosa'), basePrice: 10 }] },
      ),
    ).rejects.toMatchObject({ response: { code: 'ORDER_ITEM_INVALID' } });
    expect(env.db.orders).toHaveLength(0);
  });

  it.each(['takeaway', 'dine_in', 'delivery', 'online'])(
    'settle on a kitchen-flow type (%s) is refused',
    async (orderType) => {
      const env = createSyncEnv();
      await expect(
        sale(
          env,
          { payments: [{ method: 'cash', amount: 84 }] },
          { orderType },
        ),
      ).rejects.toMatchObject({
        status: 400,
        response: { code: 'INSTANT_SALE_NOT_AVAILABLE' },
      });
      expect(env.db.orders).toHaveLength(0);
    },
  );

  it('a food business refuses an open counter order; the instant sale is its only form', async () => {
    const env = createSyncEnv();
    await expect(sale(env, undefined)).rejects.toMatchObject({
      response: { code: 'COUNTER_SALE_NEEDS_PAYMENT' },
    });
  });

  it('a retail business may still open a counter order and pay later', async () => {
    const env = createSyncEnv();
    env.db.restaurants[0].type = 'retail';
    const res = await sale(env, undefined);
    expect(res.order).toMatchObject({
      status: 'active',
      paymentStatus: 'pending',
    });
    expect(res.sale).toBeUndefined();
  });

  it('idempotent replay: the same key returns the same order, never a second payment or number', async () => {
    const env = createSyncEnv({ invoicing: true });
    const key = testUuid();
    const body = { payments: [{ method: 'cash', amount: 84 }] };
    const first = await sale(env, body, { idempotencyKey: key });
    const again = await sale(env, body, { idempotencyKey: key });
    expect(again.idempotentReplay).toBe(true);
    expect(again.order.id).toBe(first.order.id);
    expect(again.order.status).toBe('completed');
    expect(env.db.orders).toHaveLength(1);
    expect(env.db.payments).toHaveLength(1);
    expect(drawer(env).recordTransaction).toHaveBeenCalledTimes(1);
    // The same key with other payments is a different request.
    await expect(
      sale(
        env,
        {
          payments: [
            { method: 'cash', amount: 40 },
            { method: 'card', amount: 44 },
          ],
        },
        { idempotencyKey: key },
      ),
    ).rejects.toMatchObject({ response: { code: 'IDEMPOTENCY_KEY_REUSED' } });
  });

  it('atomic: a failure in the tenders rolls back the order, its payments, its number and its stock', async () => {
    const env = createSyncEnv({ invoicing: true });
    drawer(env).recordTransaction.mockRejectedValueOnce(new Error('boom'));
    await expect(
      sale(env, {
        payments: [
          { method: 'upi', amount: 34 },
          { method: 'cash', amount: 50 },
        ],
      }),
    ).rejects.toThrow('boom');
    expect(env.db.orders).toHaveLength(0);
    expect(env.db.payments).toHaveLength(0);
    expect(env.db.invoiceCounters).toHaveLength(0);
    expect(env.db.auditLogs).toHaveLength(0);
    expect(env.side.syncCommands).toHaveLength(0);
  });

  it('stock is consumed inside the sale transaction (a stock failure undoes the sale)', async () => {
    const env = createSyncEnv({ invoicing: true });
    env.db.restaurants[0].enabledFeatures = ['tables', 'inventory'];
    const inventory = (env.orders as any).orderConsumption;
    await sale(env, { payments: [{ method: 'card', amount: 84 }] });
    expect(inventory.reconcile).toHaveBeenCalledTimes(1);
    expect(inventory.reconcile.mock.calls[0][2]).toBe(env.db.orders[0].id);
    inventory.reconcile.mockRejectedValueOnce(new Error('stock down'));
    await expect(
      sale(env, { payments: [{ method: 'card', amount: 84 }] }),
    ).rejects.toThrow('stock down');
    expect(env.db.orders).toHaveLength(1);
    expect(env.db.payments).toHaveLength(1);
  });

  it('loyalty is earned by the settling tender, inside the transaction', async () => {
    const env = createSyncEnv({ invoicing: true });
    const earn = jest.fn().mockResolvedValue(undefined);
    (env.payments as any).loyalty = { earnOnCompletionTx: earn };
    (env.db.client as any).customer.findFirst = jest
      .fn()
      .mockResolvedValue({ id: 'cust-1' });
    const res = await sale(
      env,
      { payments: [{ method: 'card', amount: 84 }] },
      { customerId: 'cust-1' },
    );
    expect(earn).toHaveBeenCalledTimes(1);
    expect(earn.mock.calls[0][1]).toBe(BIZ);
    expect(earn.mock.calls[0][2]).toMatchObject({
      id: res.order.id,
      customerId: 'cust-1',
      paymentStatus: 'paid',
    });
  });

  it('cash with no drawer open is refused (409 CASH_DRAWER_CLOSED) before anything is written', async () => {
    const env = createSyncEnv({ invoicing: true });
    drawer(env).hasOpenSession.mockResolvedValue(false);
    await expect(
      sale(env, { payments: [{ method: 'cash', amount: 84 }] }),
    ).rejects.toMatchObject({ response: { code: 'CASH_DRAWER_CLOSED' } });
    expect(env.db.orders).toHaveLength(0);
  });

  it('a manager records late cash into the last session; STAFF may not', async () => {
    const env = createSyncEnv({ invoicing: true });
    drawer(env).hasOpenSession.mockResolvedValue(false);
    drawer(env).recordTransaction.mockResolvedValue(false);
    drawer(env).recordLateCash = jest
      .fn()
      .mockResolvedValue({ outcome: 'late', sessionId: 'drawer-0' });
    await expect(
      sale(env, { payments: [{ method: 'cash', amount: 84 }], lateCash: true }),
    ).rejects.toMatchObject({
      response: { code: 'LATE_CASH_REQUIRES_MANAGER' },
    });
    const res = await sale(
      env,
      { payments: [{ method: 'cash', amount: 84 }], lateCash: true },
      {},
      { actorRole: 'manager' },
    );
    expect(res.sale.lateCash).toEqual({ sessionId: 'drawer-0' });
    expect(res.order.status).toBe('completed');
  });

  it('gateway methods and the app are never typed in as tenders', async () => {
    const env = createSyncEnv();
    for (const method of ['razorpay', 'stripe', 'aggregator']) {
      await expect(
        sale(env, { payments: [{ method, amount: 84 }] }),
      ).rejects.toMatchObject({ status: 400 });
    }
    expect(env.db.orders).toHaveLength(0);
  });

  it('offline-only card and UPI details are refused on the online route', async () => {
    const env = createSyncEnv();
    await expect(
      sale(env, {
        payments: [
          {
            method: 'card',
            amount: 84,
            cardLast4: '4242',
            approvalCode: 'AB12',
          },
        ],
      }),
    ).rejects.toMatchObject({ status: 400 });
    expect(env.db.orders).toHaveLength(0);
  });

  it('a zero-total sale (100 % off) is settled with no tender and closes', async () => {
    const env = createSyncEnv({ invoicing: true });
    const res = await sale(
      env,
      { payments: [] },
      { discount: { type: 'percentage', value: 100, reason: 'comp' } },
      { actorRole: 'manager' },
    );
    expect(res.order).toMatchObject({
      status: 'completed',
      paymentStatus: 'paid',
    });
    expect(env.db.payments).toHaveLength(0);
  });

  it('an instant sale without an idempotency key is refused before anything is written', async () => {
    const env = createSyncEnv({ invoicing: true });
    await expect(
      sale(
        env,
        { payments: [{ method: 'cash', amount: 84 }] },
        { idempotencyKey: undefined },
      ),
    ).rejects.toMatchObject({
      status: 400,
      response: { code: 'IDEMPOTENCY_KEY_REQUIRED' },
    });
    expect(env.db.orders).toHaveLength(0);
    expect(env.db.payments).toHaveLength(0);
  });

  it('a replay after a lost response still tells the cashier the change due', async () => {
    const env = createSyncEnv({ invoicing: true });
    const key = testUuid();
    const body = {
      payments: [{ method: 'cash', amount: 84, cashReceived: 100 }],
    };
    await sale(env, body, { idempotencyKey: key });
    const again = await sale(env, body, { idempotencyKey: key });
    expect(again.idempotentReplay).toBe(true);
    expect(again.sale.change).toBe(16);
    expect(again.sale.payments).toHaveLength(1);
  });

  it('FY boundary: a sale at 23:59 on 31 March and one at 00:01 on 1 April (IST) take different series', async () => {
    const env = createSyncEnv({ invoicing: true });
    freezeAt(new Date('2027-03-31T18:29:00.000Z')); // 23:59 IST
    const a = await sale(env, { payments: [{ method: 'card', amount: 84 }] });
    freezeAt(new Date('2027-03-31T18:31:00.000Z')); // 00:01 IST, 1 April
    const b = await sale(env, { payments: [{ method: 'card', amount: 84 }] });
    const num = (id: string) =>
      env.db.orders.find((o) => o.id === id)!.invoiceNumber as string;
    expect(num(a.order.id)).toBe('INV2627/000001');
    expect(num(b.order.id)).toBe('INV2728/000001');
  });
});

describe('ORD-3 instant sale — offline (order.create with embedded payments)', () => {
  function offlineSale(
    env: SyncEnv,
    payments: Array<Record<string, unknown>>,
    opts: Parameters<SyncEnv['cmd']>[2] = {},
    over: { orderType?: string; paymentIds?: string[] | null } = {},
  ) {
    const orderId = testUuid();
    const paymentIds =
      over.paymentIds === null
        ? undefined
        : (over.paymentIds ?? payments.map(() => testUuid()));
    const command = env.cmd(
      'order.create',
      {
        orderType: over.orderType ?? 'counter',
        items: [{ ...line('m-dosa', 'Dosa'), basePrice: 80 }],
        settle: { payments },
        offline: {
          orderId,
          lineIds: [testUuid()],
          localRef: 'A1-0007',
          capturedUnitPrices: [80],
          ...(paymentIds && { paymentIds }),
        },
      },
      opts,
    );
    return { command, orderId, paymentIds: paymentIds ?? [] };
  }

  it('applied atomically: invoiced at sync, supplied at capture, the drawer open at capture, the client ids kept', async () => {
    const env = createSyncEnv({ invoicing: true });
    const paidAt = new Date(Date.now() - 30 * 60_000);
    const s = offlineSale(
      env,
      [{ method: 'cash', amount: 84, cashReceived: 100 }],
      { capturedAt: paidAt },
    );
    const before = Date.now();
    const res = await env.send([s.command]);
    expect(res.results[0]).toMatchObject({ outcome: 'applied' });
    const o = env.db.orders.find((r) => r.id === s.orderId)!;
    expect(o).toMatchObject({ status: 'completed', paymentStatus: 'paid' });
    expect(o.invoiceNumber).toMatch(/^INV\d{4}\/000001$/);
    expect(res.results[0].refs?.invoiceNumber).toBe(o.invoiceNumber);
    expect(new Date(o.invoicedAt).getTime()).toBeGreaterThanOrEqual(before);
    expect(new Date(o.suppliedAt).toISOString()).toBe(paidAt.toISOString());
    expect(env.db.payments).toHaveLength(1);
    expect(env.db.payments[0].id).toBe(s.paymentIds[0]);
    expect(new Date(env.db.payments[0].clientCapturedAt).toISOString()).toBe(
      paidAt.toISOString(),
    );
    expect(drawer(env).recordOfflineCash).toHaveBeenCalledTimes(1);
    expect(drawer(env).recordOfflineCash.mock.calls[0][2]).toEqual(paidAt);
    // One command row, carrying the takings against the device's cap.
    expect(env.side.syncCommands).toHaveLength(1);
    expect(env.side.syncCommands[0]).toMatchObject({
      kind: 'order.create',
      capBucket: 'cash',
      capAmount: 84,
      orderId: s.orderId,
    });
  });

  it('replaying the command answers `replayed`: one order, one payment, one drawer entry', async () => {
    const env = createSyncEnv({ invoicing: true });
    const s = offlineSale(env, [{ method: 'cash', amount: 84 }]);
    await env.send([s.command]);
    const again = await env.send([s.command]);
    expect(again.results[0].outcome).toBe('replayed');
    expect(env.db.orders).toHaveLength(1);
    expect(env.db.payments).toHaveLength(1);
    expect(drawer(env).recordOfflineCash).toHaveBeenCalledTimes(1);
  });

  it('split card + UPI: the OFF-06 tender rules (manual card, unverified UPI, flagged)', async () => {
    const env = createSyncEnv({ invoicing: true });
    const s = offlineSale(env, [
      { method: 'card', amount: 40, cardLast4: '4242', approvalCode: 'AB12CD' },
      { method: 'upi', amount: 44, upiReference: '1234' },
    ]);
    const res = await env.send([s.command]);
    expect(res.results[0]).toMatchObject({ outcome: 'applied_with_flags' });
    expect(res.results[0].flags).toContain('upi_unverified');
    const [card, upi] = env.db.payments;
    expect(card).toMatchObject({ id: s.paymentIds[0], verification: 'manual' });
    expect(card.receipt).toMatchObject({
      cardLast4: '4242',
      approvalCode: 'AB12CD',
    });
    expect(upi).toMatchObject({
      id: s.paymentIds[1],
      verification: 'unverified',
    });
    expect(env.db.orders[0].status).toBe('completed');
    expect(env.side.syncCommands[0]).toMatchObject({
      capBucket: 'cash',
      capAmount: 84,
    });
  });

  it('cash taken while a drawer was open that has since closed lands as late cash, flagged', async () => {
    const capturedAt = new Date(Date.now() - 2 * 3600_000);
    const env = createSyncEnv({
      invoicing: true,
      drawers: [
        {
          id: 'drawer-1',
          businessId: BIZ,
          status: 'closed',
          openedAt: new Date(capturedAt.getTime() - 3600_000),
          closedAt: new Date(capturedAt.getTime() + 3600_000),
        },
      ],
    });
    const s = offlineSale(env, [{ method: 'cash', amount: 84 }], {
      capturedAt,
    });
    const res = await env.send([s.command]);
    expect(res.results[0].flags).toContain('late_cash');
    expect(env.db.orders[0].status).toBe('completed');
  });

  it('short of the server bill: recorded, part paid and left open for review (never refused)', async () => {
    const env = createSyncEnv({ invoicing: true });
    const s = offlineSale(env, [{ method: 'cash', amount: 80 }]);
    const res = await env.send([s.command]);
    expect(['applied', 'applied_with_flags']).toContain(res.results[0].outcome);
    const o = env.db.orders[0];
    expect(o).toMatchObject({ status: 'active', paymentStatus: 'partial' });
    expect(Number(o.balanceDue)).toBe(4);
    expect(o.invoiceNumber ?? null).toBeNull();
  });

  it('more cash than the bill: the bill settles, the excess is flagged owed back', async () => {
    const env = createSyncEnv({ invoicing: true });
    const s = offlineSale(env, [{ method: 'cash', amount: 90 }]);
    const res = await env.send([s.command]);
    expect(res.results[0].flags).toContain('overpaid_offline');
    expect(env.db.orders[0].status).toBe('completed');
  });

  it('an approved discount above STAFF keeps its cap; the takings still count in the cash bucket', async () => {
    const env = createSyncEnv({ invoicing: true });
    const orderId = testUuid();
    // 25 % off 80 = 60, + 5 % = 63, taken by a manager (own caps).
    const command = env.cmd(
      'order.create',
      {
        orderType: 'counter',
        items: [{ ...line('m-dosa', 'Dosa'), basePrice: 80 }],
        discount: { type: 'percentage', value: 25, reason: 'regular' },
        settle: { payments: [{ method: 'cash', amount: 63 }] },
        offline: {
          orderId,
          lineIds: [testUuid()],
          capturedUnitPrices: [80],
          paymentIds: [testUuid()],
        },
      },
      { actor: 'u-mgr' },
    );
    const res = await env.send([command], { userId: 'u-mgr', role: 'manager' });
    expect(res.results[0].flags ?? []).not.toContain(
      'discount_over_offline_cap',
    );
    expect(env.db.orders[0].status).toBe('completed');
    const row = env.side.syncCommands[0];
    expect(row).toMatchObject({ capBucket: 'discount_above_staff' });
    expect(Number(row.capAmount)).toBeGreaterThan(0);
    expect(row.result.takings).toBe(63);
    const { offlineCapUsed } = jest.requireActual(
      'src/lib/sync/offline-context',
    );
    const scope = { deviceId: row.deviceId, grantId: row.grantId };
    expect(await offlineCapUsed(env.db.client, BIZ, scope, 'cash')).toBe(63);
    expect(
      await offlineCapUsed(env.db.client, BIZ, scope, 'discount_above_staff'),
    ).toBe(Number(row.capAmount));
  });

  it('two cash tenders that together cross the period cap are flagged; the row carries both', async () => {
    const env = createSyncEnv({ invoicing: true });
    env.grant.claims.limits.cashPerPeriod = 50;
    const s = offlineSale(env, [
      { method: 'cash', amount: 40 },
      { method: 'cash', amount: 44 },
    ]);
    const res = await env.send([s.command]);
    expect(res.results[0].flags).toContain('cash_over_offline_cap');
    expect(env.side.syncCommands[0]).toMatchObject({
      capBucket: 'cash',
      capAmount: 84,
    });
  });

  it('a re-priced bill paid at the device figure is written off up to the re-price, then closes', async () => {
    const env = createSyncEnv({ invoicing: true });
    const orderId = testUuid();
    // The device priced from a revision that charged 70 (stale since the
    // grant): today 80 (84) is charged and the sale is flagged re-priced.
    const issued = env.grant.claims.iat * 1000;
    const stale = env.publishMenu(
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
    const command = env.cmd(
      'order.create',
      {
        orderType: 'counter',
        items: [{ ...line('m-dosa', 'Dosa'), basePrice: 70 }],
        settle: { payments: [{ method: 'cash', amount: 73.5 }] },
        offline: {
          orderId,
          lineIds: [testUuid()],
          capturedUnitPrices: [70],
          paymentIds: [testUuid()],
        },
      },
      { menuRevision: stale },
    );
    const res = await env.send([command]);
    expect(res.results[0].flags).toEqual(
      expect.arrayContaining(['repriced', 'offline_price_adjustment']),
    );
    const o = env.db.orders[0];
    expect(o).toMatchObject({ status: 'completed', paymentStatus: 'paid' });
    expect(Number(o.balanceDue)).toBe(0);
    expect(o.pricing.total).toBe(73.5);
    expect(o.invoiceNumber).toMatch(/\/000001$/);
  });

  it('a counter sale with something to pay but no payment is refused offline too', async () => {
    const env = createSyncEnv({ invoicing: true });
    const s = offlineSale(env, [], {}, { paymentIds: null });
    const res = await env.send([s.command]);
    expect(res.results[0]).toMatchObject({
      outcome: 'rejected',
      code: 'INSTANT_SALE_TOTAL_MISMATCH',
    });
    expect(env.db.orders).toHaveLength(0);
  });

  it('refusals: no payment ids, a tender the grant has not, free text, a kitchen type', async () => {
    const env = createSyncEnv({ invoicing: true });
    const noIds = offlineSale(
      env,
      [{ method: 'cash', amount: 84 }],
      {},
      { paymentIds: null },
    );
    const other = offlineSale(env, [{ method: 'other', amount: 84 }]);
    const text = offlineSale(env, [
      { method: 'cash', amount: 84, transactionReference: 'call 9876543210' },
    ]);
    const kitchen = offlineSale(
      env,
      [{ method: 'cash', amount: 84 }],
      {},
      { orderType: 'takeaway' },
    );
    for (const [c, code] of [
      [noIds, 'OFFLINE_COMMAND_INVALID'],
      [other, 'OFFLINE_TENDER_UNAVAILABLE'],
      [text, 'OFFLINE_COMMAND_INVALID'],
      [kitchen, 'INSTANT_SALE_NOT_AVAILABLE'],
    ] as const) {
      const res = await env.send([c.command]);
      expect(res.results[0]).toMatchObject({ outcome: 'rejected', code });
    }
    expect(env.db.orders).toHaveLength(0);
    expect(env.db.payments).toHaveLength(0);
  });

  it('RX-31: a sale put on account is refused from a synced command', async () => {
    const env = createSyncEnv({ invoicing: true });
    const sale = offlineSale(env, [
      { method: 'on_account', amount: 84 } as never,
    ]);
    const res = await env.send([sale.command]);
    expect(res.results[0]).toMatchObject({
      outcome: 'rejected',
      code: 'ON_ACCOUNT_OFFLINE_NOT_ALLOWED',
    });
    expect(env.db.orders).toHaveLength(0);
    expect(env.db.payments).toHaveLength(0);
  });

  it('RX-48: a sale paid with store credit or a gift voucher is refused from a synced command', async () => {
    for (const [tender, code] of [
      [{ method: 'store_credit', amount: 84 }, 'WALLET_OFFLINE_NOT_ALLOWED'],
      [
        {
          method: 'gift_voucher',
          amount: 84,
          voucherCode: 'ABCDE-FGHJK-MNPQR',
        },
        'VOUCHER_OFFLINE_NOT_ALLOWED',
      ],
    ] as const) {
      const env = createSyncEnv({ invoicing: true });
      const sale = offlineSale(env, [tender as never]);
      const res = await env.send([sale.command]);
      expect(res.results[0]).toMatchObject({ outcome: 'rejected', code });
      expect(env.db.orders).toHaveLength(0);
      expect(env.db.payments).toHaveLength(0);
    }
  });

  it('ORD-5: a sale spending return credit is refused from a synced command (credits are server-held)', async () => {
    const env = createSyncEnv({ invoicing: true });
    const credit = offlineSale(env, [
      { method: 'return_credit', amount: 84, returnCreditId: 'cr-1' } as never,
    ]);
    const res = await env.send([credit.command]);
    expect(res.results[0]).toMatchObject({
      outcome: 'rejected',
      code: 'OFFLINE_RETURN_CREDIT_NOT_ALLOWED',
    });
    expect(env.db.orders).toHaveLength(0);
    expect(env.db.payments).toHaveLength(0);
  });
});
