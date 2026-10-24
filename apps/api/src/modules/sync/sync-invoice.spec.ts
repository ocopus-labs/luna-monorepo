// OFF-05a: invoice at sync, on the in-memory money db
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
import { tillTrackingToken } from '@ocopus/domain';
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
afterEach(() => {
  jest.useRealTimers();
  jest.restoreAllMocks();
});

/** An offline takeaway `order.create` with client ids and captured prices. */
function createOrder(
  env: SyncEnv,
  items: Array<{ id: string; name: string }>,
  opts: Parameters<SyncEnv['cmd']>[2] = {},
  offline: Record<string, unknown> = {},
) {
  const orderId = testUuid();
  const command = env.cmd(
    'order.create',
    {
      orderType: 'takeaway',
      items: items.map((i) => ({
        ...line(i.id, i.name, 1),
        basePrice: env.menu.items.find((m) => m.id === i.id)?.price ?? 0,
      })),
      offline: {
        orderId,
        lineIds: items.map(() => testUuid()),
        localRef: 'A1-0001',
        capturedUnitPrices: items.map(
          (i) => env.menu.items.find((m) => m.id === i.id)?.price ?? 0,
        ),
        ...offline,
      },
    },
    opts,
  );
  return { command, orderId };
}

const cash = (
  env: SyncEnv,
  orderId: string,
  amount: number,
  capturedAt: Date,
  dependsOn: string[],
) =>
  env.cmd(
    'payment.record',
    { orderId, amount, method: 'cash', offline: { paymentId: testUuid() } },
    { capturedAt, dependsOn },
  );

const order = (env: SyncEnv, id: string) =>
  env.db.orders.find((o) => o.id === id)!;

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

describe('OFF-05a — the tax invoice is issued at sync (offline-write-brief §7, §18.2a)', () => {
  it('invoice dated and numbered at sync; the offline payment’s capture is the time of supply', async () => {
    const env = createSyncEnv({ invoicing: true });
    const paidAt = new Date(Date.now() - 60 * 60_000);
    const c = createOrder(env, [{ id: 'm-dosa', name: 'Dosa' }], {
      capturedAt: new Date(paidAt.getTime() - 5 * 60_000),
    });
    const before = Date.now();
    const res = await env.send([
      c.command,
      cash(env, c.orderId, 84, paidAt, [c.command.id]),
    ]);
    expect(res.results[1]).toMatchObject({ outcome: 'applied' });
    const o = order(env, c.orderId);
    expect(o.invoiceNumber).toMatch(/^INV\d{4}\/000001$/);
    expect(res.results[1].refs?.invoiceNumber).toBe(o.invoiceNumber);
    // Invoice date = issue (sync); time of supply = when the guest paid.
    expect(new Date(o.invoicedAt).getTime()).toBeGreaterThanOrEqual(before);
    expect(new Date(o.suppliedAt).toISOString()).toBe(paidAt.toISOString());
    // The order keeps its own capture, printed as "Date of supply".
    expect(new Date(o.clientCapturedAt).getTime()).toBeLessThan(
      paidAt.getTime(),
    );
  });

  it('an offline order paid online after sync is supplied at its invoice (no earlier payment)', async () => {
    const env = createSyncEnv({ invoicing: true });
    const c = createOrder(env, [{ id: 'm-dosa', name: 'Dosa' }], {
      capturedAt: new Date(Date.now() - 2 * 3600_000),
    });
    await env.send([c.command]);
    await env.payments.createPayment(BIZ, 'u-staff', {
      orderId: c.orderId,
      amount: 84,
      method: 'card',
      idempotencyKey: testUuid(),
    } as never);
    const o = order(env, c.orderId);
    expect(o.invoiceNumber).toBeTruthy();
    expect(o.suppliedAt ?? null).toBeNull();
  });

  it('a suspect device clock never dates the supply (no earlier tax period from a clock set back)', async () => {
    const env = createSyncEnv({ invoicing: true });
    const issued = env.grant.claims.iat * 1000;
    // Long before the grant was issued: the server flags clock_suspect.
    const capturedAt = new Date(issued - 3 * 86_400_000);
    const c = createOrder(env, [{ id: 'm-dosa', name: 'Dosa' }], {
      capturedAt,
    });
    const res = await env.send([
      c.command,
      cash(env, c.orderId, 84, capturedAt, [c.command.id]),
    ]);
    expect(res.results[1].flags).toContain('clock_suspect');
    const o = order(env, c.orderId);
    expect(o.invoiceNumber).toBeTruthy();
    expect(o.suppliedAt ?? null).toBeNull();
    expect(env.db.payments[0].clientCapturedAt ?? null).toBeNull();
  });

  it('a payment captured online through the outbox never dates the supply', async () => {
    const env = createSyncEnv({ invoicing: true });
    const c = createOrder(env, [{ id: 'm-dosa', name: 'Dosa' }], {
      grantId: 'online',
      actor: 'u-staff',
    });
    const pay = env.cmd(
      'payment.record',
      {
        orderId: c.orderId,
        amount: 84,
        method: 'cash',
        offline: { paymentId: testUuid() },
      },
      {
        grantId: 'online',
        capturedAt: new Date(Date.now() - 4 * 60_000),
        dependsOn: [c.command.id],
      },
    );
    const res = await env.send([c.command, pay]);
    expect(res.results.map((r) => r.outcome)).toEqual(['applied', 'applied']);
    const o = order(env, c.orderId);
    expect(o.invoiceNumber).toBeTruthy();
    expect(o.suppliedAt ?? null).toBeNull();
  });

  it('FY boundary in business time: captured 23:30 IST 31 March, synced 00:10 IST 1 April → the new FY’s series, supply in March', async () => {
    const syncAt = new Date('2027-03-31T18:40:00Z'); // 00:10 IST, 1 April
    const capturedAt = new Date('2027-03-31T18:00:00Z'); // 23:30 IST, 31 March
    freezeAt(syncAt);
    const env = createSyncEnv({ invoicing: true, now: syncAt });
    env.db.invoiceCounters.push({
      businessId: BIZ,
      financialYear: '2026-27',
      lastNumber: 41,
    });
    const c = createOrder(env, [{ id: 'm-dosa', name: 'Dosa' }], {
      capturedAt,
    });
    const res = await env.send([
      c.command,
      cash(env, c.orderId, 84, capturedAt, [c.command.id]),
    ]);
    expect(res.results.map((r) => r.outcome)).toEqual(['applied', 'applied']);
    const o = order(env, c.orderId);
    expect(o.invoiceNumber).toBe('INV2728/000001');
    expect(new Date(o.suppliedAt).toISOString()).toBe(capturedAt.toISOString());
    // The old year's series is untouched (Rule 46(b): unique per FY).
    expect(
      env.db.invoiceCounters.find((r) => r.financialYear === '2026-27')
        ?.lastNumber,
    ).toBe(41);
  });

  it('s.14: captured and paid before a rate change, invoiced after it → the old rate stands', async () => {
    const env = createSyncEnv({ invoicing: true });
    const issued = env.grant.claims.iat * 1000;
    env.side.taxHistory.push(
      {
        id: 1,
        businessId: BIZ,
        version: 1,
        effectiveAt: new Date(issued - 30 * 86_400_000),
        settings: { taxRate: 18, tax: { enabled: false } },
      },
      {
        id: 2,
        businessId: BIZ,
        version: 2,
        // The rate changed after the sale, before the sync.
        effectiveAt: new Date(Date.now() - 10 * 60_000),
        settings: { taxRate: 5, tax: { enabled: false } },
      },
    );
    const capturedAt = new Date(Date.now() - 30 * 60_000);
    const c = createOrder(env, [{ id: 'm-dosa', name: 'Dosa' }], {
      capturedAt,
    });
    const res = await env.send([
      c.command,
      cash(env, c.orderId, 94.4, capturedAt, [c.command.id]),
    ]);
    expect(res.results[1]).toMatchObject({
      outcome: 'applied',
      server: { paymentStatus: 'paid', balanceDue: 0 },
    });
    const o = order(env, c.orderId);
    expect(o.pricing.taxRate).toBe(18);
    expect(o.pricing.total).toBeCloseTo(94.4, 2);
    expect(o.invoiceNumber).toBeTruthy();
    expect(new Date(o.suppliedAt).toISOString()).toBe(capturedAt.toISOString());
  });

  it('the device’s random token becomes the order’s tracking token, bound to the business; one already taken is a generic id conflict', async () => {
    const env = createSyncEnv();
    const trackingToken = '0f8e2b1c-6d3a-4f5e-9b7c-2a1d4e6f8a0b';
    const a = createOrder(
      env,
      [{ id: 'm-tea', name: 'Tea' }],
      {},
      {
        trackingToken,
      },
    );
    expect((await env.send([a.command])).results[0].outcome).toBe('applied');
    const stored = order(env, a.orderId).trackingToken;
    expect(stored).toBe(await tillTrackingToken(BIZ, trackingToken));
    // Another business deriving from the same printed token gets another value.
    expect(stored).not.toBe(await tillTrackingToken('r-2', trackingToken));
    expect(stored).not.toBe(trackingToken);
    const b = createOrder(
      env,
      [{ id: 'm-tea', name: 'Tea' }],
      {},
      {
        trackingToken,
      },
    );
    expect((await env.send([b.command])).results[0]).toMatchObject({
      outcome: 'rejected',
      code: 'OFFLINE_ID_CONFLICT',
    });
  });

  it('a malformed or non-random (not v4) tracking token is refused with the command', async () => {
    const env = createSyncEnv();
    for (const trackingToken of [
      'guessable-1',
      testUuid(),
      '00000000-0000-0000-0000-000000000000',
    ]) {
      const a = createOrder(
        env,
        [{ id: 'm-tea', name: 'Tea' }],
        {},
        { trackingToken },
      );
      expect((await env.send([a.command])).results[0].outcome).toBe('rejected');
    }
  });
});
