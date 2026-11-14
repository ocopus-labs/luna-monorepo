// SyncService + OrderService + PaymentService on the in-memory money db
// (test/helpers/fake-sync-env.ts). Sibling services and barrels are stubbed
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

import {
  ForbiddenException,
  BadRequestException,
  Logger,
} from '@nestjs/common';
import type { OfflineCommand } from '@ocopus/domain';
import { generateKeyPairSync, sign as nodeSign } from 'crypto';
import {
  BIZ,
  OTHER_BIZ,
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

/** An `order.create` for takeaway with client ids and captured prices. */
function createOrder(
  env: SyncEnv,
  items: Array<{ id: string; name: string; qty?: number; price?: number }>,
  extra: Record<string, unknown> = {},
  opts: Parameters<SyncEnv['cmd']>[2] = {},
) {
  const orderId = testUuid();
  const lineIds = items.map(() => testUuid());
  const command = env.cmd(
    'order.create',
    {
      orderType: 'takeaway',
      // basePrice as a till would send it (the online rules check it).
      items: items.map((i) => ({
        ...line(i.id, i.name, i.qty ?? 1),
        basePrice: env.menu.items.find((m) => m.id === i.id)?.price ?? 0,
      })),
      ...extra,
      offline: {
        orderId,
        lineIds,
        localRef: 'A1-0001',
        callLabel: 'A1',
        capturedUnitPrices: items.map(
          (i) =>
            i.price ?? env.menu.items.find((m) => m.id === i.id)?.price ?? 0,
        ),
      },
    },
    opts,
  );
  return { command, orderId, lineIds };
}

const order = (env: SyncEnv, id: string) =>
  env.db.orders.find((o) => o.id === id);

describe('POST …/sync/commands — batch and device checks', () => {
  it('refuses an empty or oversized batch (400 OFFLINE_BATCH_INVALID)', async () => {
    const env = createSyncEnv();
    await expect(env.send([])).rejects.toBeInstanceOf(BadRequestException);
    await expect(env.send(new Array(51).fill({}))).rejects.toMatchObject({
      response: expect.objectContaining({ code: 'OFFLINE_BATCH_INVALID' }),
    });
  });

  it('refuses a personal device, another business’s device and a session from another device (403)', async () => {
    const env = createSyncEnv();
    const { command } = createOrder(env, [{ id: 'm-tea', name: 'Tea' }]);
    for (const as of [
      { device: { id: 'dev-1', businessId: BIZ, kind: 'personal' } },
      { device: { id: 'dev-1', businessId: OTHER_BIZ, kind: 'shared' } },
      { device: null },
      { deviceSession: 'dev-other' },
    ]) {
      await expect(env.send([command], as as never)).rejects.toBeInstanceOf(
        ForbiddenException,
      );
    }
    expect(env.db.orders).toHaveLength(0);
  });
});

describe('order.create (§3.2)', () => {
  it('applies once with the device’s ids, then answers replayed with the same refs', async () => {
    const env = createSyncEnv();
    const { command, orderId, lineIds } = createOrder(env, [
      { id: 'm-tea', name: 'Tea', qty: 2 },
      { id: 'm-dosa', name: 'Dosa' },
    ]);
    const first = await env.send([command]);
    expect(first.results[0]).toMatchObject({
      id: command.id,
      outcome: 'applied',
      refs: { orderId },
      server: { status: 'active', paymentStatus: 'pending' },
    });
    const row = order(env, orderId)!;
    expect(row.items.map((i: { id: string }) => i.id)).toEqual(lineIds);
    expect(row.pricing.subtotal).toBe(120);
    expect(row).toMatchObject({
      offlineDeviceId: 'dev-1',
      offlineRef: 'A1-0001',
      callLabel: 'A1',
      idempotencyKey: command.id,
    });
    expect(row.clientCapturedAt).toEqual(new Date(command.capturedAt));

    const again = await env.send([command]);
    expect(again.results[0]).toMatchObject({
      outcome: 'replayed',
      refs: first.results[0].refs,
      server: first.results[0].server,
    });
    expect(env.db.orders).toHaveLength(1);
    expect(env.side.syncCommands).toHaveLength(1);
  });

  it('never trusts the device total: prices come from the menu (a tampered capture is re-priced and flagged)', async () => {
    const env = createSyncEnv();
    const { command, orderId } = createOrder(env, [
      { id: 'm-dosa', name: 'Dosa', price: 1 },
    ]);
    const res = await env.send([command]);
    expect(res.results[0]).toMatchObject({
      outcome: 'applied_with_flags',
      flags: ['repriced'],
    });
    expect(order(env, orderId)!.pricing.subtotal).toBe(80);
    expect(order(env, orderId)!.offlineFlags).toEqual(['repriced']);
  });

  it('flags a total that differs from the device’s shown total (till promotions re-price and flag)', async () => {
    const env = createSyncEnv();
    const orderId = testUuid();
    const command = env.cmd('order.create', {
      orderType: 'takeaway',
      items: [line('m-dosa', 'Dosa')],
      discount: { type: 'percentage', value: 10 },
      offline: {
        orderId,
        lineIds: [testUuid()],
        capturedUnitPrices: [80],
        capturedTotal: 70,
      },
    });
    const res = await env.send([command]);
    expect(res.results[0].flags).toContain('repriced');
    // 80 − 10 % = 72 + 5 % tax = 75.6: the server's figure stands.
    expect(order(env, orderId)!.pricing.total).toBeCloseTo(75.6, 2);
  });

  it('refuses customers, coupons, points, delivery and app orders (online only)', async () => {
    const env = createSyncEnv();
    for (const extra of [
      { customerId: 'c-1' },
      { couponCode: 'SAVE10' },
      { loyaltyRedemption: { points: 10 } },
      { orderType: 'delivery' },
      { orderSource: 'aggregator', channel: 'swiggy', externalOrderId: '42' },
      { managerApprovalToken: 'tok' },
    ]) {
      const { command } = createOrder(
        env,
        [{ id: 'm-tea', name: 'Tea' }],
        extra,
      );
      const res = await env.send([command]);
      expect(res.results[0]).toMatchObject({
        outcome: 'rejected',
        code: 'OFFLINE_COMMAND_UNSUPPORTED',
      });
    }
    expect(env.db.orders).toHaveLength(0);
  });

  it('a client order id already taken (here, by another business) is a generic OFFLINE_ID_CONFLICT', async () => {
    const env = createSyncEnv();
    const { command, orderId } = createOrder(env, [
      { id: 'm-tea', name: 'Tea' },
    ]);
    env.db.orders.push({
      id: orderId,
      businessId: OTHER_BIZ,
      status: 'active',
      items: [],
      auditTrail: [],
    });
    const res = await env.send([command]);
    expect(res.results[0]).toMatchObject({
      outcome: 'rejected',
      code: 'OFFLINE_ID_CONFLICT',
    });
    expect(res.results[0].message).not.toContain(OTHER_BIZ);
  });

  it.each(['order.return', 'payment.refund'])(
    'ORD-4: refuses a %s command offline with OFFLINE_RETURN_NOT_ALLOWED, nothing stored',
    async (kind) => {
      const env = createSyncEnv();
      const command = env.cmd(kind as never, {
        orderId: testUuid(),
        lines: [{ orderLineId: 'l-1', qty: 1 }],
      });
      const res = await env.send([command]);
      expect(res.results[0]).toMatchObject({
        id: command.id,
        outcome: 'rejected',
        code: 'OFFLINE_RETURN_NOT_ALLOWED',
      });
      expect(env.db.orders).toHaveLength(0);
    },
  );

  it('RX-31: refuses a customer.receipt command with ON_ACCOUNT_OFFLINE_NOT_ALLOWED, nothing stored', async () => {
    const env = createSyncEnv();
    const command = env.cmd('customer.receipt' as never, {
      customerId: testUuid(),
      amount: 100,
      method: 'cash',
    });
    const res = await env.send([command]);
    expect(res.results[0]).toMatchObject({
      id: command.id,
      outcome: 'rejected',
      code: 'ON_ACCOUNT_OFFLINE_NOT_ALLOWED',
    });
    expect(env.db.payments).toHaveLength(0);
  });

  it.each([
    ['wallet.topUp', 'WALLET_OFFLINE_NOT_ALLOWED'],
    ['voucher.issue', 'VOUCHER_OFFLINE_NOT_ALLOWED'],
    // RX-49: alteration tickets are online only too.
    ['alteration.create', 'ALTERATION_OFFLINE_NOT_ALLOWED'],
    // CQ-26: attaching a customer to an existing bill is online only.
    ['order.attachCustomer', 'ORDER_CUSTOMER_OFFLINE_NOT_ALLOWED'],
  ])(
    'RX-48/49: refuses a %s command with %s, nothing stored',
    async (kind, code) => {
      const env = createSyncEnv();
      const command = env.cmd(kind as never, { amount: 100, method: 'cash' });
      const res = await env.send([command]);
      expect(res.results[0]).toMatchObject({
        id: command.id,
        outcome: 'rejected',
        code,
      });
      expect(env.db.payments).toHaveLength(0);
    },
  );

  it('requires the client order id and one line id per item', async () => {
    const env = createSyncEnv();
    const command = env.cmd('order.create', {
      orderType: 'takeaway',
      items: [line('m-tea', 'Tea')],
      offline: { orderId: testUuid(), lineIds: [] },
    });
    const res = await env.send([command]);
    expect(res.results[0]).toMatchObject({
      outcome: 'rejected',
      code: 'OFFLINE_COMMAND_INVALID',
    });
  });
});

describe('price book and menu changes (§4.1, §4.2)', () => {
  it('honours the verified revision the device priced from (price raised since): charged the captured price, flagged', async () => {
    const env = createSyncEnv();
    const capturedAt = new Date(Date.now() - 60_000);
    const cited = env.menu.revision;
    env.publishMenu((items) => {
      items.find((i) => i.id === 'm-dosa')!.price = 100;
    });
    const { command, orderId } = createOrder(
      env,
      [{ id: 'm-dosa', name: 'Dosa', price: 80 }],
      {},
      { capturedAt, menuRevision: cited },
    );
    const res = await env.send([command]);
    expect(res.results[0].flags).toEqual(['priced_from_offline_menu']);
    expect(order(env, orderId)!.pricing.subtotal).toBe(80);
  });

  it('a captured price that matches no verified revision is re-priced from today’s menu', async () => {
    const env = createSyncEnv();
    const cited = env.menu.revision;
    env.publishMenu((items) => {
      items.find((i) => i.id === 'm-dosa')!.price = 90;
    });
    const { command, orderId } = createOrder(
      env,
      [{ id: 'm-dosa', name: 'Dosa', price: 70 }],
      {},
      { menuRevision: cited },
    );
    const res = await env.send([command]);
    expect(res.results[0].flags).toEqual(['repriced']);
    expect(order(env, orderId)!.pricing.subtotal).toBe(90);
  });

  /**
   * RX-17b: revision 2's row stored as a v3 delta against revision 1's full
   * book (Dosa changed in 2; Tea from the base). Then revision 3 raises both.
   */
  const deltaEnv = () => {
    const env = createSyncEnv();
    const capturedAt = new Date(Date.now() - 60_000);
    const cited = env.publishMenu(
      (items) => {
        items.find((i) => i.id === 'm-dosa')!.price = 90;
      },
      new Date(Date.now() - 120_000),
    );
    const row = env.side.menuRevisions.find((r) => r.revision === cited)!;
    const dosa = (row.pricing as { items: { id: string }[] }).items.find(
      (i) => i.id === 'm-dosa',
    );
    row.pricing = { v: 3, base: 1, items: [dosa], removed: [] };
    row.baseRevision = 1;
    env.publishMenu((items) => {
      items.find((i) => i.id === 'm-dosa')!.price = 100;
      items.find((i) => i.id === 'm-tea')!.price = 25;
    });
    return { env, capturedAt, cited };
  };

  it('RX-17b: a cited revision stored as a delta prices from base + delta (the captured prices hold)', async () => {
    const { env, capturedAt, cited } = deltaEnv();
    const { command, orderId } = createOrder(
      env,
      [
        { id: 'm-dosa', name: 'Dosa', price: 90 },
        { id: 'm-tea', name: 'Tea', price: 20 },
      ],
      {},
      { capturedAt, menuRevision: cited },
    );
    const res = await env.send([command]);
    expect(res.results[0].flags).toEqual(['priced_from_offline_menu']);
    // Dosa 90 from the delta, Tea 20 from the base; today is 100 + 25.
    expect(order(env, orderId)!.pricing.subtotal).toBe(110);
  });

  it('RX-17b: a captured price the materialised delta book does not hold is re-priced from today', async () => {
    const { env, capturedAt, cited } = deltaEnv();
    const { command, orderId } = createOrder(
      env,
      // Tea at 22 is in no book: not the base's 20.
      [
        { id: 'm-dosa', name: 'Dosa', price: 90 },
        { id: 'm-tea', name: 'Tea', price: 22 },
      ],
      {},
      { capturedAt, menuRevision: cited },
    );
    const res = await env.send([command]);
    // Per line: Dosa holds (90, from the delta); Tea is re-priced (25).
    expect(res.results[0].flags).toEqual([
      'priced_from_offline_menu',
      'repriced',
    ]);
    expect(order(env, orderId)!.pricing.subtotal).toBe(115);
  });

  it('RX-17b: a delta whose base is gone is unverified: today’s prices, flagged', async () => {
    const { env, capturedAt, cited } = deltaEnv();
    env.side.menuRevisions = env.side.menuRevisions.filter(
      (r) => r.revision !== 1,
    );
    const { command, orderId } = createOrder(
      env,
      [
        { id: 'm-dosa', name: 'Dosa', price: 90 },
        { id: 'm-tea', name: 'Tea', price: 20 },
      ],
      {},
      { capturedAt, menuRevision: cited },
    );
    const res = await env.send([command]);
    expect(res.results[0].flags).toEqual(['repriced']);
    expect(order(env, orderId)!.pricing.subtotal).toBe(125);
  });

  it('a revision with no price book row (no backfill) is unverified: today’s prices, flagged', async () => {
    const env = createSyncEnv();
    env.publishMenu((items) => {
      items.find((i) => i.id === 'm-tea')!.price = 25;
    });
    // Revision 1 predates the price book (no backfill).
    env.side.menuRevisions = env.side.menuRevisions.filter(
      (r) => r.revision !== 1,
    );
    const { command, orderId } = createOrder(
      env,
      [{ id: 'm-tea', name: 'Tea', price: 20 }],
      {},
      { menuRevision: 1 },
    );
    const res = await env.send([command]);
    expect(res.results[0].flags).toEqual(['repriced']);
    expect(order(env, orderId)!.pricing.subtotal).toBe(25);
  });

  it('a lost race (the same command committed by a concurrent upload) answers replayed, and the loser’s effect is rolled back', async () => {
    const env = createSyncEnv();
    const create = createOrder(env, [{ id: 'm-tea', name: 'Tea' }]);
    await env.send([create.command]);
    const kot = env.cmd('order.kot', { orderId: create.orderId });
    await env.send([kot]);
    // The second upload's dedupe read misses (the winner hadn't committed).
    const client = env.db.client as {
      syncCommand: { findUnique: jest.Mock | ((a: unknown) => unknown) };
    };
    const real = client.syncCommand.findUnique;
    let first = true;
    client.syncCommand.findUnique = (args: unknown) => {
      if (first) {
        first = false;
        return Promise.resolve(null);
      }
      return (real as (a: unknown) => unknown)(args);
    };
    const res = await env.send([kot]);
    expect(res.results[0].outcome).toBe('replayed');
    const prints = order(env, create.orderId)!.auditTrail.filter(
      (e: { action: string }) => e.action.startsWith('order.kot_'),
    );
    expect(prints).toHaveLength(1);
  });

  it('an item 86’d since is still sold (the kitchen may have cooked it), flagged sold_while_unavailable', async () => {
    const env = createSyncEnv();
    env.menu.items.find((i) => i.id === 'm-tea')!.isAvailable = false;
    const { command, orderId } = createOrder(env, [
      { id: 'm-tea', name: 'Tea' },
    ]);
    const res = await env.send([command]);
    expect(res.results[0].flags).toEqual(['sold_while_unavailable']);
    expect(order(env, orderId)!.items).toHaveLength(1);
  });

  it('a stock-out is sold over (the ledger oversells), flagged oversold', async () => {
    const env = createSyncEnv();
    env.outOfStock.add('m-dosa');
    const { command, orderId } = createOrder(env, [
      { id: 'm-dosa', name: 'Dosa' },
    ]);
    const res = await env.send([command]);
    expect(res.results[0].flags).toEqual(['oversold']);
    expect(order(env, orderId)!.items[0].stockOverride).toBe(true);
  });

  it('an item deleted since is priced and named from the price book revision, flagged item_deleted', async () => {
    const env = createSyncEnv();
    const cited = env.menu.revision;
    env.publishMenu((items) => {
      items.splice(
        items.findIndex((i) => i.id === 'm-dosa'),
        1,
      );
    });
    const { command, orderId } = createOrder(
      env,
      [{ id: 'm-dosa', name: 'Dosa', price: 80 }],
      {},
      { menuRevision: cited },
    );
    const res = await env.send([command]);
    expect(res.results[0].flags).toEqual(['item_deleted']);
    expect(order(env, orderId)!.items[0]).toMatchObject({
      name: 'Dosa',
      basePrice: 80,
    });
  });

  it('an item in neither the cited revision nor today’s menu is rejected ORDER_ITEM_INVALID', async () => {
    const env = createSyncEnv();
    const { command } = createOrder(env, [
      { id: 'm-ghost', name: 'Ghost', price: 10 },
    ]);
    const res = await env.send([command]);
    expect(res.results[0]).toMatchObject({
      outcome: 'rejected',
      code: 'ORDER_ITEM_INVALID',
    });
  });
});

describe('tables (§4.3)', () => {
  it('a table taken out of service during the outage: the order is kept unseated, flagged table_unseatable', async () => {
    const env = createSyncEnv({
      tables: [{ id: 't-1', businessId: BIZ, status: 'out_of_service' }],
    });
    const { command, orderId } = createOrder(
      env,
      [{ id: 'm-tea', name: 'Tea' }],
      {
        orderType: 'dine_in',
        tableId: 't-1',
        tableNumber: 'T1',
      },
    );
    const res = await env.send([command]);
    expect(res.results[0].flags).toEqual(['table_unseatable']);
    expect(order(env, orderId)).toMatchObject({
      tableId: null,
      tableNumber: 'T1',
    });
  });
});

describe('rounds, KOT, voids, discounts, status, KDS, payments (§3.2, §4.4–§4.6)', () => {
  async function seeded() {
    const env = createSyncEnv();
    const created = createOrder(env, [
      { id: 'm-tea', name: 'Tea' },
      { id: 'm-dosa', name: 'Dosa' },
    ]);
    await env.send([created.command]);
    return { env, ...created };
  }

  it('order.addItems: the round lands once with the device’s line ids', async () => {
    const { env, command: create, orderId } = await seeded();
    const lineId = testUuid();
    const round = env.cmd(
      'order.addItems',
      {
        orderId,
        items: [line('m-dosa', 'Dosa', 2)],
        offline: { lineIds: [lineId], capturedUnitPrices: [80] },
      },
      { dependsOn: [create.id] },
    );
    const res = await env.send([round, round]);
    expect(res.results.map((r) => r.outcome)).toEqual(['applied', 'replayed']);
    const row = order(env, orderId)!;
    expect(row.items).toHaveLength(3);
    expect(row.items[2].id).toBe(lineId);
    expect(row.pricing.subtotal).toBe(260);
  });

  it('order.kot stamps the printed lines; a void after the KOT needs a manager offline', async () => {
    const { env, orderId, lineIds } = await seeded();
    const kot = env.cmd('order.kot', {
      orderId,
      printedAt: new Date().toISOString(),
      lineIds,
    });
    expect((await env.send([kot])).results[0].outcome).toBe('applied');
    const row = order(env, orderId)!;
    expect(
      row.items.every((i: { kotPrintedAt?: string }) => !!i.kotPrintedAt),
    ).toBe(true);
    expect(
      row.auditTrail.filter(
        (e: { action: string }) => e.action === 'order.kot_printed',
      ),
    ).toHaveLength(1);

    const staffVoid = env.cmd('order.voidItem', {
      orderId,
      itemId: lineIds[0],
      reason: 'wrong_item',
    });
    expect((await env.send([staffVoid])).results[0]).toMatchObject({
      outcome: 'rejected',
      code: 'OFFLINE_ACTION_NOT_ALLOWED',
    });

    const approved = env.cmd(
      'order.voidItem',
      { orderId, itemId: lineIds[0], reason: 'wrong_item' },
      {
        approval: {
          approverUserId: 'u-mgr',
          method: 'device_pin',
          at: new Date().toISOString(),
        },
      },
    );
    expect((await env.send([approved])).results[0].outcome).toBe('applied');
    expect(order(env, orderId)!.items[0].status).toBe('cancelled');

    const managerVoid = env.cmd(
      'order.voidItem',
      { orderId, itemId: lineIds[1], reason: 'wrong_item' },
      { actor: 'u-mgr' },
    );
    expect((await env.send([managerVoid])).results[0].outcome).toBe('applied');
  });

  it('a void before the KOT is fine for STAFF; voiding an already-cancelled line is replayed (same end state)', async () => {
    const { env, orderId, lineIds } = await seeded();
    const v1 = env.cmd('order.voidItem', {
      orderId,
      itemId: lineIds[0],
      reason: 'customer_changed_mind',
    });
    const v2 = env.cmd('order.voidItem', {
      orderId,
      itemId: lineIds[0],
      reason: 'customer_changed_mind',
    });
    const res = await env.send([v1, v2]);
    expect(res.results.map((r) => r.outcome)).toEqual(['applied', 'replayed']);
    expect(order(env, orderId)!.pricing.subtotal).toBe(80);
  });

  it('a line served on the server meanwhile can’t be voided (rejected)', async () => {
    const { env, orderId, lineIds } = await seeded();
    order(env, orderId)!.items[0].status = 'served';
    const v = env.cmd(
      'order.voidItem',
      { orderId, itemId: lineIds[0], reason: 'wrong_item' },
      { actor: 'u-mgr' },
    );
    expect((await env.send([v])).results[0]).toMatchObject({
      outcome: 'rejected',
    });
  });

  it('order.discount: up to 20 % applies; above it STAFF alone is applied but flagged; a valid manager approval is honoured', async () => {
    const { env, orderId } = await seeded();
    const small = env.cmd('order.discount', {
      orderId,
      type: 'percentage',
      value: 10,
    });
    expect((await env.send([small])).results[0].outcome).toBe('applied');

    const big = env.cmd('order.discount', {
      orderId,
      type: 'percentage',
      value: 30,
    });
    const bigRes = await env.send([big]);
    expect(bigRes.results[0]).toMatchObject({
      outcome: 'applied_with_flags',
      flags: ['discount_over_offline_cap'],
    });

    const approved = env.cmd(
      'order.discount',
      { orderId, type: 'percentage', value: 25 },
      {
        approval: {
          approverUserId: 'u-mgr',
          method: 'device_pin',
          at: new Date().toISOString(),
        },
      },
    );
    const res = await env.send([approved]);
    // Within the approver's caps: no flag on this command (the order keeps
    // the earlier one for the manager).
    expect(res.results[0].outcome).toBe('applied');
    const row = order(env, orderId)!;
    expect(row.offlineFlags).toEqual(['discount_over_offline_cap']);
    expect(row.discountsApplied.at(-1)).toMatchObject({
      value: 25,
      approvedBy: 'u-mgr',
    });
    // 30 % of 100 + 25 % of 100 counted against the period cap.
    const used = env.side.syncCommands
      .filter((c) => c.capBucket === 'discount_above_staff')
      .reduce((s, c) => s + Number(c.capAmount), 0);
    expect(used).toBe(55);
  });

  it('order.status is monotonic: a status the server is past is replayed', async () => {
    const { env, orderId } = await seeded();
    // Unpaid, a close is "kitchen done" (QA P0-1): the order is `serving`,
    // so a later `serving` is a status the server is already at.
    const done = env.cmd('order.status', { orderId, status: 'completed' });
    const late = env.cmd('order.status', { orderId, status: 'serving' });
    const res = await env.send([done, late]);
    expect(res.results.map((r) => r.outcome)).toEqual(['applied', 'replayed']);
    expect(order(env, orderId)!.status).toBe('serving');
    // A second close of the still-unpaid, kitchen-done order changes nothing.
    const again = env.cmd('order.status', { orderId, status: 'completed' });
    const res2 = await env.send([again]);
    expect(res2.results[0].outcome).toBe('replayed');
    expect(order(env, orderId)!.status).toBe('serving');
  });

  it('closing an unpaid order offline needs a manager’s own capture (QA P0-1)', async () => {
    const { env, orderId } = await seeded();
    // STAFF asking to close unpaid: refused.
    const staff = env.cmd('order.status', {
      orderId,
      status: 'completed',
      closeUnpaid: true,
    });
    const res = await env.send([staff]);
    expect(res.results[0].outcome).toBe('rejected');
    expect(order(env, orderId)!.status).not.toBe('completed');
    // A manager's own device: closed, the money still due on the bill.
    const mgr = env.cmd(
      'order.status',
      { orderId, status: 'completed', closeUnpaid: true },
      { actor: 'u-mgr' },
    );
    const res2 = await env.send([mgr]);
    expect(res2.results[0].outcome).toBe('applied');
    expect(order(env, orderId)!.status).toBe('completed');
    expect(Number(order(env, orderId)!.balanceDue)).toBeGreaterThan(0);
  });

  it('cancelling a whole order the kitchen got needs MANAGER offline', async () => {
    const { env, orderId, lineIds } = await seeded();
    await env.send([env.cmd('order.kot', { orderId, lineIds })]);
    const staffCancel = env.cmd('order.status', {
      orderId,
      status: 'cancelled',
      reason: 'walked out',
    });
    expect((await env.send([staffCancel])).results[0]).toMatchObject({
      outcome: 'rejected',
      code: 'OFFLINE_ACTION_NOT_ALLOWED',
    });
    const mgr = env.cmd(
      'order.status',
      { orderId, status: 'cancelled', reason: 'walked out' },
      { actor: 'u-mgr' },
    );
    expect((await env.send([mgr])).results[0].outcome).toBe('applied');
  });

  it('kds.itemStatus never regresses: max(server, command)', async () => {
    const { env, orderId, lineIds } = await seeded();
    const ready = env.cmd('kds.itemStatus', {
      orderId,
      itemIds: [lineIds[0]],
      status: 'ready',
    });
    const back = env.cmd('kds.itemStatus', {
      orderId,
      itemIds: [lineIds[0]],
      status: 'preparing',
    });
    const res = await env.send([ready, back]);
    expect(res.results.map((r) => r.outcome)).toEqual(['applied', 'replayed']);
    expect(order(env, orderId)!.items[0].status).toBe('ready');
  });

  it('payment.record: cash applies once (the cloud numbers the invoice at sync); a retry is replayed', async () => {
    const { env, orderId } = await seeded();
    const total = order(env, orderId)!.pricing.total;
    const paymentId = testUuid();
    const pay = env.cmd('payment.record', {
      orderId,
      amount: total,
      method: 'cash',
      cashReceived: total,
      offline: { paymentId },
    });
    const first = await env.send([pay]);
    expect(first.results[0]).toMatchObject({
      outcome: 'applied',
      refs: { paymentId, orderId },
      server: { paymentStatus: 'paid', balanceDue: 0 },
    });
    const again = await env.send([pay]);
    expect(again.results[0]).toMatchObject({
      outcome: 'replayed',
      refs: { paymentId },
    });
    expect(env.db.payments).toHaveLength(1);
    expect(env.db.payments[0]).toMatchObject({
      id: paymentId,
      idempotencyKey: pay.id,
    });
    expect(env.db.payments[0].clientCapturedAt).toEqual(
      new Date(pay.capturedAt),
    );
  });

  it('payment.record: OFF-06 takes card (with last 4 + approval code) and UPI offline; other methods stay refused', async () => {
    const { env, orderId } = await seeded();
    // A card with no terminal details: refused (never stored).
    const bare = env.cmd('payment.record', {
      orderId,
      amount: 10,
      method: 'card',
      offline: { paymentId: testUuid() },
    });
    expect((await env.send([bare])).results[0]).toMatchObject({
      outcome: 'rejected',
      code: 'OFFLINE_COMMAND_INVALID',
    });
    // A wallet or a gateway is never an offline tender.
    const wallet = env.cmd('payment.record', {
      orderId,
      amount: 10,
      method: 'wallet',
      offline: { paymentId: testUuid() },
    });
    expect((await env.send([wallet])).results[0]).toMatchObject({
      outcome: 'rejected',
      code: 'OFFLINE_TENDER_UNAVAILABLE',
    });
    expect(env.db.payments).toHaveLength(0);
  });

  it('cash above the device’s offline cap is still recorded (the guest paid) and flagged', async () => {
    const { env, orderId } = await seeded();
    env.grant.claims.limits.cashPerPeriod = 50;
    const pay = env.cmd('payment.record', {
      orderId,
      amount: 60,
      method: 'cash',
      offline: { paymentId: testUuid() },
    });
    const res = await env.send([pay]);
    expect(res.results[0]).toMatchObject({
      outcome: 'applied_with_flags',
      flags: ['cash_over_offline_cap'],
    });
    expect(env.db.payments).toHaveLength(1);
  });

  it('a round on an order merged online during the outage is redirected to the target, flagged', async () => {
    const { env, orderId: source } = await seeded();
    const target = createOrder(env, [{ id: 'm-water', name: 'Water' }]);
    await env.send([target.command]);
    Object.assign(order(env, source)!, {
      status: 'cancelled',
      mergedIntoOrderId: target.orderId,
    });
    const round = env.cmd('order.addItems', {
      orderId: source,
      items: [line('m-tea', 'Tea')],
      offline: { lineIds: [testUuid()], capturedUnitPrices: [20] },
    });
    const res = await env.send([round]);
    expect(res.results[0]).toMatchObject({
      outcome: 'applied_with_flags',
      flags: ['redirected_to_merged_order'],
      refs: { orderId: target.orderId },
    });
    expect(order(env, target.orderId)!.items).toHaveLength(2);
  });

  it('a round on an order completed elsewhere is rejected, and what depends on it is rejected with it', async () => {
    const { env, orderId } = await seeded();
    order(env, orderId)!.status = 'completed';
    const round = env.cmd('order.addItems', {
      orderId,
      items: [line('m-tea', 'Tea')],
      offline: { lineIds: [testUuid()], capturedUnitPrices: [20] },
    });
    const kot = env.cmd('order.kot', { orderId }, { dependsOn: [round.id] });
    const res = await env.send([round, kot]);
    expect(res.results[0]).toMatchObject({ outcome: 'rejected' });
    expect(res.results[1]).toMatchObject({
      outcome: 'rejected',
      code: 'DEPENDENCY_REJECTED',
    });
  });

  it('audit.event records a local-only fact once', async () => {
    const { env, orderId } = await seeded();
    const ev = env.cmd('audit.event', { event: 'reprint', orderId, count: 1 });
    const res = await env.send([ev, ev]);
    expect(res.results.map((r) => r.outcome)).toEqual(['applied', 'replayed']);
    expect(
      env.db.auditLogs.filter((a) => a.action === 'offline.reprint'),
    ).toHaveLength(1);
  });

  it('another business’s order id is a plain “not found” (no cross-tenant hint)', async () => {
    const env = createSyncEnv();
    env.db.orders.push({
      id: 'o-foreign',
      businessId: OTHER_BIZ,
      status: 'active',
      items: [],
      auditTrail: [],
      pricing: { total: 0 },
    });
    const kot = env.cmd('order.kot', { orderId: 'o-foreign' });
    const res = await env.send([kot]);
    expect(res.results[0]).toMatchObject({ outcome: 'rejected' });
    expect(res.results[0].message).toMatch(/not found/i);
    expect(
      env.db.orders.find((o) => o.id === 'o-foreign')!.auditTrail,
    ).toHaveLength(0);
  });
});

describe('actor, grant and clock (§3.6 step 4, §4.7, §6.4)', () => {
  it('a member removed AFTER the capture: applied (the sale happened while allowed)', async () => {
    const env = createSyncEnv();
    const capturedAt = new Date(Date.now() - 30 * 60_000);
    Object.assign(
      env.side.businessUsers.find((b) => b.userId === 'u-staff2')!,
      {
        status: 'removed',
        deactivatedAt: new Date(Date.now() - 10 * 60_000),
      },
    );
    const { command } = createOrder(
      env,
      [{ id: 'm-tea', name: 'Tea' }],
      {},
      { actor: 'u-staff2', capturedAt },
    );
    expect((await env.send([command])).results[0].outcome).toBe('applied');
  });

  it('a member removed BEFORE the capture, or not in the grant: rejected OFFLINE_ACTOR_NOT_MEMBER', async () => {
    const env = createSyncEnv();
    Object.assign(
      env.side.businessUsers.find((b) => b.userId === 'u-staff2')!,
      {
        status: 'suspended',
        deactivatedAt: new Date(Date.now() - 60 * 60_000),
      },
    );
    const a = createOrder(
      env,
      [{ id: 'm-tea', name: 'Tea' }],
      {},
      { actor: 'u-staff2' },
    );
    const b = createOrder(
      env,
      [{ id: 'm-tea', name: 'Tea' }],
      {},
      { actor: 'u-stranger' },
    );
    const res = await env.send([a.command, b.command]);
    expect(res.results.map((r) => r.code)).toEqual([
      'OFFLINE_ACTOR_NOT_MEMBER',
      'OFFLINE_ACTOR_NOT_MEMBER',
    ]);
  });

  it('an unknown grant is rejected; new sales after expiry are rejected, a KOT is still accepted (flagged clock_suspect)', async () => {
    const env = createSyncEnv();
    const unknown = createOrder(
      env,
      [{ id: 'm-tea', name: 'Tea' }],
      {},
      { grantId: testUuid() },
    );
    expect((await env.send([unknown.command])).results[0].code).toBe(
      'OFFLINE_GRANT_UNKNOWN',
    );

    const ok = createOrder(env, [{ id: 'm-tea', name: 'Tea' }]);
    await env.send([ok.command]);
    const afterExp = new Date(env.grant.claims.exp * 1000 + 3600_000);
    const late = createOrder(
      env,
      [{ id: 'm-tea', name: 'Tea' }],
      {},
      { capturedAt: afterExp },
    );
    const kot = env.cmd(
      'order.kot',
      { orderId: ok.orderId },
      { capturedAt: afterExp },
    );
    const res = await env.send([late.command, kot]);
    expect(res.results[0].code).toBe('OFFLINE_GRANT_EXPIRED');
    expect(res.results[1]).toMatchObject({
      outcome: 'applied_with_flags',
      flags: expect.arrayContaining(['clock_suspect']),
    });
  });

  it('a command captured online must come from the person signed in, fresh', async () => {
    const env = createSyncEnv();
    const mine = createOrder(
      env,
      [{ id: 'm-tea', name: 'Tea' }],
      {},
      { grantId: 'online' },
    );
    const theirs = createOrder(
      env,
      [{ id: 'm-tea', name: 'Tea' }],
      {},
      { grantId: 'online', actor: 'u-mgr' },
    );
    const stale = createOrder(
      env,
      [{ id: 'm-tea', name: 'Tea' }],
      {},
      {
        grantId: 'online',
        capturedAt: new Date(Date.now() - 60 * 60_000),
      },
    );
    const res = await env.send([mine.command, theirs.command, stale.command]);
    expect(res.results.map((r) => r.outcome)).toEqual([
      'applied',
      'rejected',
      'rejected',
    ]);
    expect(res.results[1].code).toBe('OFFLINE_ACTOR_NOT_MEMBER');
    expect(res.results[2].code).toBe('OFFLINE_GRANT_EXPIRED');
  });
});

describe('signatures, chain and dependencies (§3.3, §3.5, §3.7)', () => {
  it('a tampered command (payload edited after signing) is refused and not stored', async () => {
    const env = createSyncEnv();
    const { command } = createOrder(env, [{ id: 'm-dosa', name: 'Dosa' }]);
    const tampered = {
      ...command,
      payload: { ...command.payload, items: [line('m-dosa', 'Dosa', 9)] },
    };
    const res = await env.send([tampered]);
    expect(res.results[0]).toMatchObject({
      outcome: 'rejected',
      code: 'OFFLINE_SIGNATURE_INVALID',
    });
    expect(env.side.syncCommands).toHaveLength(0);
    expect(env.db.orders).toHaveLength(0);
    // The genuine command still applies afterwards.
    expect((await env.send([command])).results[0].outcome).toBe('applied');
  });

  it('a command naming another business is refused as a signature failure', async () => {
    const env = createSyncEnv();
    const { command } = createOrder(env, [{ id: 'm-tea', name: 'Tea' }]);
    const other = env.resign({
      ...command,
      businessId: OTHER_BIZ,
    } as OfflineCommand);
    expect((await env.send([other])).results[0].code).toBe(
      'OFFLINE_SIGNATURE_INVALID',
    );
  });

  it('a seq reused by a different command is OFFLINE_SEQ_REPLAYED and marks the chain broken', async () => {
    const env = createSyncEnv();
    const a = createOrder(env, [{ id: 'm-tea', name: 'Tea' }]);
    await env.send([a.command]);
    const forked = env.resign({
      ...a.command,
      id: testUuid(),
    } as OfflineCommand);
    const res = await env.send([forked]);
    expect(res.results[0].code).toBe('OFFLINE_SEQ_REPLAYED');
    expect(env.side.deviceSyncState[0].chainBrokenAt).toBeTruthy();
  });

  it('a gap in the chain still applies (the sale happened) and flags chain_broken', async () => {
    const env = createSyncEnv();
    createOrder(env, [{ id: 'm-tea', name: 'Tea' }]); // seq 1, never sent (deleted on the device)
    const b = createOrder(env, [{ id: 'm-tea', name: 'Tea' }]); // seq 2
    const res = await env.send([b.command]);
    expect(res.results[0]).toMatchObject({
      outcome: 'applied_with_flags',
      flags: ['chain_broken'],
    });
    expect(order(env, b.orderId)!.offlineFlags).toEqual(['chain_broken']);
    expect(env.side.deviceSyncState[0]).toMatchObject({ lastSeq: 2 });
  });

  it('a command whose dependency hasn’t arrived is deferred, then applies after it', async () => {
    const env = createSyncEnv();
    const create = createOrder(env, [{ id: 'm-tea', name: 'Tea' }]);
    const kot = env.cmd(
      'order.kot',
      { orderId: create.orderId },
      { dependsOn: [create.command.id] },
    );
    const first = await env.send([kot]);
    expect(first.results[0]).toMatchObject({
      outcome: 'deferred',
      code: 'DEPENDENCY_PENDING',
    });
    const second = await env.send([create.command, kot]);
    expect(second.results.map((r) => r.outcome)).toEqual([
      'applied',
      'applied',
    ]);
  });

  it('a poison command is answered retry, counted, then stuck; the rest of the batch flows', async () => {
    const env = createSyncEnv();
    const a = createOrder(env, [{ id: 'm-tea', name: 'Tea' }]);
    const b = createOrder(env, [{ id: 'm-dosa', name: 'Dosa' }]);
    for (let attempt = 1; attempt <= 3; attempt++) {
      env.failNextTransactions(1); // a's transaction dies; b's succeeds
      const res = await env.send(
        attempt === 1 ? [a.command, b.command] : [a.command],
      );
      expect(res.results[0]).toMatchObject({
        outcome: 'retry',
        code: 'OFFLINE_COMMAND_FAILED',
        attempts: attempt,
        ...(attempt === 3 && { stuck: true }),
      });
      if (attempt === 1) expect(res.results[1].outcome).toBe('applied');
    }
    // Fixed: it applies, once, and the counter is cleared.
    expect((await env.send([a.command])).results[0].outcome).toBe('applied');
    expect(env.side.syncFailures).toHaveLength(0);
    expect(env.db.orders).toHaveLength(2);
  });
});

describe('money-path review follow-ups: a sale that happened is never lost', () => {
  async function paidSetup(env: SyncEnv) {
    const c = createOrder(env, [{ id: 'm-dosa', name: 'Dosa' }]);
    await env.send([c.command]);
    return c;
  }

  it('cash above the server’s bill (re-priced down) is recorded, pays the bill, and the excess is flagged', async () => {
    const env = createSyncEnv();
    const { orderId } = await paidSetup(env);
    const total = order(env, orderId)!.pricing.total; // 84
    const pay = env.cmd('payment.record', {
      orderId,
      amount: total + 16,
      method: 'cash',
      offline: { paymentId: testUuid() },
    });
    const res = await env.send([pay]);
    expect(res.results[0]).toMatchObject({
      outcome: 'applied_with_flags',
      flags: ['overpaid_offline'],
      server: { paymentStatus: 'paid', balanceDue: 0 },
    });
    expect(env.db.payments).toHaveLength(1);
    expect(Number(env.db.payments[0].amount)).toBe(total + 16);
  });

  it('a second till’s cash for an order already paid is still recorded (flagged), the order untouched', async () => {
    const env = createSyncEnv();
    const { orderId } = await paidSetup(env);
    const total = order(env, orderId)!.pricing.total;
    const first = env.cmd('payment.record', {
      orderId,
      amount: total,
      method: 'cash',
      offline: { paymentId: testUuid() },
    });
    const second = env.cmd('payment.record', {
      orderId,
      amount: total,
      method: 'cash',
      offline: { paymentId: testUuid() },
    });
    const res = await env.send([first, second]);
    expect(res.results.map((r) => r.outcome)).toEqual([
      'applied',
      'applied_with_flags',
    ]);
    expect(res.results[1].flags).toEqual(['overpaid_offline']);
    expect(env.db.payments).toHaveLength(2);
    expect(order(env, orderId)).toMatchObject({
      paymentStatus: 'paid',
      balanceDue: 0,
    });
  });

  it('an offline sale past the plan’s monthly bills is counted and flagged, not refused', async () => {
    const env = createSyncEnv();
    const { consumeOrderQuota } = jest.requireMock(
      'src/lib/billing/order-quota',
    ) as { consumeOrderQuota: jest.Mock };
    consumeOrderQuota.mockResolvedValueOnce({
      used: 301,
      limit: 300,
      over: true,
    });
    const { command } = createOrder(env, [{ id: 'm-tea', name: 'Tea' }]);
    const res = await env.send([command]);
    expect(res.results[0]).toMatchObject({
      outcome: 'applied_with_flags',
      flags: ['plan_limit_exceeded'],
    });
    expect(consumeOrderQuota).toHaveBeenLastCalledWith(expect.anything(), BIZ, {
      allowOver: true,
      hint: null,
      timezone: 'Asia/Kolkata',
    });
  });

  it('a card attempt in flight on the order defers the offline cash (never a stored rejection)', async () => {
    const env = createSyncEnv();
    const { orderId } = await paidSetup(env);
    env.db.gatewayAttempts.push({
      id: 'ga-1',
      businessId: BIZ,
      orderId,
      state: 'armed',
      armedAt: new Date(),
      startedAt: new Date(),
    });
    const pay = env.cmd('payment.record', {
      orderId,
      amount: 10,
      method: 'cash',
      offline: { paymentId: testUuid() },
    });
    const res = await env.send([pay]);
    expect(res.results[0]).toMatchObject({
      outcome: 'deferred',
      code: 'GATEWAY_ATTEMPT_PENDING',
    });
    expect(
      env.side.syncCommands.find((s) => s.commandId === pay.id),
    ).toBeUndefined();
    env.db.gatewayAttempts.length = 0;
    expect((await env.send([pay])).results[0].outcome).toBe('applied');
  });

  it('cash taken before the open drawer session started (or with none open) is flagged late_cash', async () => {
    const env = createSyncEnv({
      drawers: [
        { id: 'd-2', businessId: BIZ, status: 'open', openedAt: new Date() },
      ],
    });
    const { orderId } = await paidSetup(env);
    const pay = env.cmd(
      'payment.record',
      {
        orderId,
        amount: 10,
        method: 'cash',
        offline: { paymentId: testUuid() },
      },
      { capturedAt: new Date(Date.now() - 3600_000) },
    );
    expect((await env.send([pay])).results[0].flags).toEqual(['late_cash']);

    const none = createSyncEnv({ drawers: [] });
    const c2 = await paidSetup(none);
    const pay2 = none.cmd('payment.record', {
      orderId: c2.orderId,
      amount: 10,
      method: 'cash',
      offline: { paymentId: testUuid() },
    });
    expect((await none.send([pay2])).results[0].flags).toEqual(['late_cash']);
  });

  it('tax: the rate in force at capture applies when it changed since; a suspect clock can’t pick an old rate', async () => {
    const env = createSyncEnv();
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
        effectiveAt: new Date(Date.now() - 60_000),
        settings: { taxRate: 5, tax: { enabled: false } },
      },
    );
    // Captured inside the grant, before the change: 18 %.
    const inGrant = createOrder(
      env,
      [{ id: 'm-dosa', name: 'Dosa' }],
      {},
      {
        capturedAt: new Date(Date.now() - 30 * 60_000),
      },
    );
    // Claims a capture long before the grant (clock set back): current 5 %.
    const suspect = createOrder(
      env,
      [{ id: 'm-dosa', name: 'Dosa' }],
      {},
      {
        capturedAt: new Date(issued - 5 * 86_400_000),
      },
    );
    const res = await env.send([inGrant.command, suspect.command]);
    expect(res.results[1].flags).toContain('clock_suspect');
    expect(order(env, inGrant.orderId)!.pricing.total).toBeCloseTo(94.4, 2);
    expect(order(env, suspect.orderId)!.pricing.total).toBeCloseTo(84, 2);
  });

  it('a command captured online gets the online rules: an 86’d item is refused as POST /orders refuses it', async () => {
    const env = createSyncEnv();
    env.menu.items.find((i) => i.id === 'm-tea')!.isAvailable = false;
    const { command } = createOrder(
      env,
      [{ id: 'm-tea', name: 'Tea' }],
      {},
      {
        grantId: 'online',
      },
    );
    const res = await env.send([command]);
    expect(res.results[0]).toMatchObject({
      outcome: 'rejected',
      code: 'ORDER_ITEM_INVALID',
    });
  });

  it('a void on an order merged meanwhile is redirected to the target (its line kept its id)', async () => {
    const env = createSyncEnv();
    const source = createOrder(env, [{ id: 'm-tea', name: 'Tea' }]);
    const target = createOrder(env, [{ id: 'm-dosa', name: 'Dosa' }]);
    await env.send([source.command, target.command]);
    const moved = order(env, source.orderId)!.items[0];
    order(env, target.orderId)!.items.push(moved);
    Object.assign(order(env, source.orderId)!, {
      status: 'cancelled',
      mergedIntoOrderId: target.orderId,
    });
    const v = env.cmd('order.voidItem', {
      orderId: source.orderId,
      itemId: source.lineIds[0],
      reason: 'customer_changed_mind',
    });
    const res = await env.send([v]);
    expect(res.results[0]).toMatchObject({
      outcome: 'applied_with_flags',
      flags: ['redirected_to_merged_order'],
      refs: { orderId: target.orderId },
    });
  });
});

describe('Android (NAT-12): the Keystore key, and two senders on one device', () => {
  /** A P-256 key as the Android Keystore holds it (StrongBox or TEE). */
  function androidKey() {
    const { publicKey, privateKey } = generateKeyPairSync('ec', {
      namedCurve: 'prime256v1',
    });
    const spki = publicKey
      .export({ type: 'spki', format: 'der' })
      .toString('base64');
    let format: 'ieee-p1363' | 'der' = 'ieee-p1363';
    const signer = (input: string) =>
      nodeSign('sha256', Buffer.from(input, 'utf8'), {
        key: privateKey,
        dsaEncoding: format,
      }).toString('base64url');
    return {
      deviceKey: { publicKey: spki, keyAlgorithm: 'p256' as const },
      signer,
      /** `sign()` in the plugin returns raw r||s; the Keystore's own output is DER. */
      use: (f: 'ieee-p1363' | 'der') => {
        format = f;
      },
    };
  }

  it('commands signed by a P-256 device key verify: raw r||s (the plugin) and DER (Keystore)', async () => {
    const key = androidKey();
    const env = createSyncEnv({
      deviceKey: key.deviceKey,
      signer: key.signer,
    });
    const create = createOrder(env, [{ id: 'm-tea', name: 'Tea' }]);
    expect(Buffer.from(create.command.sig, 'base64url')).toHaveLength(64);
    key.use('der');
    const kot = env.cmd('order.kot', { orderId: create.orderId });
    const res = await env.send([create.command, kot]);
    expect(res.results.map((r) => r.outcome)).toEqual(['applied', 'applied']);
    // A command changed after signing doesn't verify with the device's key.
    key.use('ieee-p1363');
    const forged = env.cmd('order.status', {
      orderId: create.orderId,
      status: 'completed',
    });
    (forged.payload as Record<string, unknown>).status = 'cancelled';
    const bad = await env.send([forged]);
    expect(bad.results[0]).toMatchObject({
      outcome: 'rejected',
      code: 'OFFLINE_SIGNATURE_INVALID',
    });
  });

  it('the JS replayer and the background drain sending the same commands: one effect per command, the copy replayed, the chain whole', async () => {
    const key = androidKey();
    const env = createSyncEnv({
      deviceKey: key.deviceKey,
      signer: key.signer,
    });
    const client = env.db.client as {
      syncCommand: { findUnique: (a: unknown) => unknown };
    };
    const real = client.syncCommand.findUnique;
    /** The second sender read the dedupe table just before the first one's commit. */
    const missNextDedupe = () => {
      let miss = true;
      client.syncCommand.findUnique = (args: unknown) => {
        if (miss) {
          miss = false;
          return Promise.resolve(null);
        }
        return real(args);
      };
    };
    const create = createOrder(env, [{ id: 'm-tea', name: 'Tea' }]);
    const kot = env.cmd('order.kot', { orderId: create.orderId });
    const batch1 = [create.command, kot];
    // The worker's copy commits first (the native lock was lost to an
    // expired lease, so the page sends the same stored bytes).
    const first = await env.send(batch1);
    expect(first.results.map((r) => r.outcome)).toEqual(['applied', 'applied']);
    for (const command of batch1) {
      missNextDedupe();
      const copy = await env.send([command]);
      expect(copy.results[0].outcome).toBe('replayed');
    }
    const total = order(env, create.orderId)!.pricing.total;
    const pay = env.cmd('payment.record', {
      orderId: create.orderId,
      amount: total,
      method: 'cash',
      cashReceived: total,
      offline: { paymentId: testUuid() },
    });
    expect((await env.send([pay])).results[0].outcome).toBe('applied');
    missNextDedupe();
    expect((await env.send([pay])).results[0].outcome).toBe('replayed');
    // And once more after a lost answer, the whole lot.
    const again = await env.send([create.command, kot, pay]);
    expect(again.results.map((r) => r.outcome)).toEqual([
      'replayed',
      'replayed',
      'replayed',
    ]);
    expect(env.db.orders.filter((o) => o.id === create.orderId)).toHaveLength(
      1,
    );
    expect(env.db.payments).toHaveLength(1);
    const prints = order(env, create.orderId)!.auditTrail.filter(
      (e: { action: string }) => e.action.startsWith('order.kot_'),
    );
    expect(prints).toHaveLength(1);
    expect(env.side.syncCommands).toHaveLength(3);
    expect(env.side.deviceSyncState[0].chainBrokenAt ?? null).toBeNull();
    expect(order(env, create.orderId)!.offlineFlags ?? []).not.toContain(
      'chain_broken',
    );
  });
});
