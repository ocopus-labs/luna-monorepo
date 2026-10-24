// The plan's order quota (counted in the order transaction) has its own
// spec, src/lib/billing/order-quota.spec.ts; here it always has room.
jest.mock('src/lib/billing/order-quota', () => ({
  ...jest.requireActual('src/lib/billing/order-quota'),
  consumeOrderQuota: jest.fn().mockResolvedValue({ used: 1, limit: -1 }),
}));
import { consumeOrderQuota } from 'src/lib/billing/order-quota';
// OrderService.createOrder with an idempotency key (BE-01), on an in-memory
// orders table that enforces the (businessId, idempotencyKey) constraint and
// rolls back side-effect rows with the transaction.
// The daily call number has its own spec (daily-number.util.spec).
jest.mock('src/lib/common/utils/daily-number.util', () => ({
  assignDailyNumber: jest
    .fn()
    .mockResolvedValue({ dailyNumber: 1, businessDay: '2026-10-07' }),
}));
jest.mock('./order.gateway', () => ({ OrderGateway: class OrderGateway {} }));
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
jest.mock('src/modules/prisma/prisma.service', () => ({
  PrismaService: class PrismaService {},
}));
jest.mock('src/lib/common', () => ({
  // The real exports first (decorators the barrels' controllers use), then the stubs.
  ...jest.requireActual('src/lib/common'),
  ...jest.requireActual('src/lib/common/utils/idempotency.util'),
  generateOrderNumber: () => `ORD-${Math.random().toString(36).slice(2, 7)}`,
  PrintService: class PrintService {},
}));
jest.mock('src/lib/events', () => ({
  emitTableUpdated: jest.fn(),
  OrderCreatedEvent: class OrderCreatedEvent {},
  OrderCompletedEvent: class OrderCompletedEvent {},
  OrderStatusChangedEvent: class OrderStatusChangedEvent {},
}));

import { ConflictException } from '@nestjs/common';
import { randomBytes } from 'crypto';
import { isCiphertextEnvelope, openContact, openText } from 'src/lib/crypto';
import { OrderService } from './order.service';
import { createFakeOrderStore } from '../../../test/helpers/fake-order-store';
import { orderServiceWithPacks } from '../../../test/helpers/order-packs';

const MENU = {
  items: [
    {
      id: 'm-1',
      name: 'Burger',
      price: 100,
      isAvailable: true,
      categoryId: 'c-1',
    },
  ],
  categories: [{ id: 'c-1', requiresKitchen: true }],
  modifierGroups: [],
};

function setup() {
  const { store, insertOrder } = createFakeOrderStore({
    business: {
      findUnique: jest.fn().mockResolvedValue({
        currency: 'INR',
        settings: { taxRate: '5' },
      }),
    },
    businessUser: { findMany: jest.fn().mockResolvedValue([]) },
    table: { findFirst: jest.fn() },
    customer: { findFirst: jest.fn() },
  });
  const usage = {
    checkOrderLimit: jest.fn().mockResolvedValue({ allowed: true }),
  };
  const events = { emit: jest.fn() };
  const menu = {
    getPricingMenu(
      this: { getMenu: (b: string) => unknown },
      b: string,
    ): unknown {
      return this.getMenu(b);
    },
    getMenu: jest.fn().mockResolvedValue(MENU),
  };
  const service = orderServiceWithPacks(
    store.client,
    {} as never,
    usage as never,
    {} as never,
    {} as never,
    { getSettings: jest.fn().mockResolvedValue({ enabled: false }) } as never,
    {
      reconcile: jest
        .fn()
        .mockResolvedValue({ snapshotted: 0, posted: 0, stockStates: [] }),
      checkLines: jest.fn().mockResolvedValue({ overridden: [] }),
    } as never, // orderConsumption
    menu as never,
    events as never,
    {} as never,
  );
  return { service, store, insertOrder, usage, events, menu };
}

const cart = (quantity = 1, key: string | null = 'key-0001') =>
  ({
    orderType: 'takeaway',
    items: [{ menuItemId: 'm-1', name: 'Burger', quantity, basePrice: 100 }],
    ...(key && { idempotencyKey: key }),
  }) as never;

const create = (s: OrderService, dto: never) =>
  s.createOrder('r-1', 'u-1', 'Staff', dto, { actorRole: 'staff' });

describe('POS createOrder — idempotency key (BE-01)', () => {
  it('a retry returns the same order and writes nothing twice', async () => {
    const { service, store, events } = setup();

    const first = await create(service, cart());
    const effectsAfterFirst = store.sideEffects.length;
    const retry = await create(service, cart());

    expect(store.orders).toHaveLength(1);
    expect(retry.order.id).toBe(first.order.id);
    expect(retry.order.orderNumber).toBe(first.order.orderNumber);
    expect((retry.order.pricing as { total: number }).total).toBe(
      (first.order.pricing as { total: number }).total,
    );
    expect(retry).toMatchObject({ idempotentReplay: true });
    expect('idempotentReplay' in first).toBe(false);
    // No second audit log, outbox event or order-item rows, no second event.
    expect(store.sideEffects).toHaveLength(effectsAfterFirst);
    expect(events.emit).toHaveBeenCalledTimes(1);
  });

  it('stores the key and a request fingerprint on the order', async () => {
    const { service, store } = setup();
    await create(service, cart());
    expect(store.orders[0]).toMatchObject({
      businessId: 'r-1',
      idempotencyKey: 'key-0001',
      idempotencyHash: expect.stringMatching(/^[0-9a-f]{64}$/),
    });
  });

  it('the replay is answered before the order limit and menu checks', async () => {
    const { service, store, menu } = setup();
    await create(service, cart());
    // The limit is now full: a replay must still be answered, uncounted.
    const quota = consumeOrderQuota as jest.Mock;
    quota.mockClear();
    quota.mockRejectedValue(new Error('PLAN_LIMIT_REACHED'));
    menu.getMenu.mockClear();

    try {
      const retry = await create(service, cart());
      expect(retry.order.id).toBe(store.orders[0].id);
      expect(menu.getMenu).not.toHaveBeenCalled();
      expect(quota).not.toHaveBeenCalled();
    } finally {
      quota.mockResolvedValue({ used: 1, limit: -1 });
    }
  });

  it('the same key with a different cart is a 409 IDEMPOTENCY_KEY_REUSED', async () => {
    const { service, store } = setup();
    await create(service, cart(1));

    const err = await create(service, cart(2)).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ConflictException);
    expect((err as ConflictException).getResponse()).toMatchObject({
      code: 'IDEMPOTENCY_KEY_REUSED',
    });
    expect(store.orders).toHaveLength(1);
  });

  it('a concurrent send that loses the race returns the winner and leaves no side-effects', async () => {
    const { service, store, insertOrder, events } = setup();
    // The pre-check finds nothing; then, before our insert, another request
    // with the same key and body commits.
    const winner = await (async () => {
      const probe = setup();
      await create(probe.service, cart());
      return probe.store.orders[0];
    })();
    store.beforeNextCreate(() => insertOrder({ ...winner, id: 'o-winner' }));

    const result = await create(service, cart());

    expect(result.order.id).toBe('o-winner');
    expect(result).toMatchObject({ idempotentReplay: true });
    expect(store.orders.map((o) => o.id)).toEqual(['o-winner']);
    expect(store.sideEffects).toHaveLength(0);
    expect(events.emit).not.toHaveBeenCalled();
  });

  it('keys are per business: the same key elsewhere creates a new order', async () => {
    const { service, store } = setup();
    await create(service, cart());
    await service.createOrder('r-2', 'u-1', 'Staff', cart(), {
      actorRole: 'staff',
    });
    expect(store.orders.map((o) => o.businessId)).toEqual(['r-1', 'r-2']);
  });

  it('without a key every call creates an order (old clients unchanged)', async () => {
    const { service, store } = setup();
    await create(service, cart(1, null));
    await create(service, cart(1, null));
    expect(store.orders).toHaveLength(2);
    expect(store.orders[0].idempotencyKey).toBeNull();
  });

  it('prices on the replay come from the stored order, never the retry body', async () => {
    const { service, store } = setup();
    await create(service, cart());
    // Menu price rises after the first request committed: the retry must
    // return what was charged, not re-price.
    MENU.items[0].price = 999;
    try {
      const retry = await create(service, cart());
      expect((retry.order.pricing as { subtotal: number }).subtotal).toBe(100);
      expect(store.orders).toHaveLength(1);
    } finally {
      MENU.items[0].price = 100;
    }
  });
});

describe('POS createOrder: a delivery order gets its pending delivery (BE-DLV-01)', () => {
  const deliveryCart = () =>
    ({
      orderType: 'delivery',
      customerInfo: {
        name: 'Asha',
        phone: '+919800000001',
        address: { street: '12 MG Road', city: 'Pune', postalCode: '411001' },
      },
      items: [
        { menuItemId: 'm-1', name: 'Burger', quantity: 1, basePrice: 100 },
      ],
      idempotencyKey: 'dlv-key-01',
    }) as never;

  it('writes one pending delivery inside the order transaction', async () => {
    const { service, store } = setup();
    const { order } = await create(service, deliveryCart());

    const deliveries = store.sideEffects.filter((e) => e.table === 'delivery');
    expect(deliveries).toHaveLength(1);
    expect(deliveries[0].data).toMatchObject({
      businessId: 'r-1',
      orderId: order.id,
      status: 'pending',
      customerName: 'Asha',
      customerPhone: '+919800000001',
      customerAddress: '12 MG Road, Pune, 411001',
      trackingToken: expect.any(String),
    });

    // A retry replays the order and writes no second delivery.
    await create(service, deliveryCart());
    expect(
      store.sideEffects.filter((e) => e.table === 'delivery'),
    ).toHaveLength(1);
  });

  it('rolls the delivery back with the order', async () => {
    const { service, store } = setup();
    store.client.outboxEvent.create.mockRejectedValueOnce(new Error('boom'));
    await expect(create(service, deliveryCart())).rejects.toThrow('boom');
    expect(store.orders).toHaveLength(0);
    expect(store.sideEffects).toHaveLength(0);
  });

  it('with the keys on, the order and delivery copies are sealed and the money is identical (compliance PR-2)', async () => {
    const plain = setup();
    const { order: base } = await create(plain.service, deliveryCart());

    const saved = {
      FIELD_ENCRYPTION_KEY: process.env.FIELD_ENCRYPTION_KEY,
      BLIND_INDEX_KEY: process.env.BLIND_INDEX_KEY,
    };
    process.env.FIELD_ENCRYPTION_KEY = randomBytes(32).toString('hex');
    process.env.BLIND_INDEX_KEY = randomBytes(24).toString('hex');
    try {
      const { service, store } = setup();
      const { order } = await create(service, deliveryCart());
      const info = order.customerInfo as Record<string, unknown>;
      expect(isCiphertextEnvelope(info.phone as string)).toBe(true);
      expect(isCiphertextEnvelope(info.address as string)).toBe(true);
      expect(info.name).toBe('Asha');
      expect(info.phoneLast4).toBe('0001');
      expect(openContact(info).address).toEqual({
        street: '12 MG Road',
        city: 'Pune',
        postalCode: '411001',
      });
      const row = store.sideEffects.find((e) => e.table === 'delivery')!.data;
      expect(openText(row.customerPhone)).toBe('+919800000001');
      expect(openText(row.customerAddress)).toBe('12 MG Road, Pune, 411001');
      // Totals, tax and what is due: exactly as with encryption off.
      expect(order.pricing).toEqual(base.pricing);
      expect(Number(order.balanceDue)).toBe(Number(base.balanceDue));
      expect(order.invoiceNumber ?? null).toBe(base.invoiceNumber ?? null);
    } finally {
      for (const [k, v] of Object.entries(saved)) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
    }
  });

  it('takeaway orders get no delivery row', async () => {
    const { service, store } = setup();
    await create(service, cart());
    expect(store.sideEffects.some((e) => e.table === 'delivery')).toBe(false);
  });
});

describe('POS delivery fee from the zone (BE-24)', () => {
  const ZONE = {
    id: 'z-1',
    name: 'Kothrud',
    polygon: [
      [18.0, 73.8],
      [19.0, 73.8],
      [19.0, 73.9],
      [18.0, 73.9],
    ],
    deliveryFee: '40.00',
    minOrderAmount: '0',
    estimatedMinutes: 35,
  };
  const deliveryDto = (location?: { lat: number; lng: number }) =>
    ({
      orderType: 'delivery',
      customerInfo: { name: 'Asha', phone: '+919800000001' },
      items: [
        { menuItemId: 'm-1', name: 'Burger', quantity: 1, basePrice: 100 },
      ],
      ...(location && { deliveryLocation: location }),
    }) as never;

  it('quote and create charge the zone fee after tax, and the delivery row carries it', async () => {
    const { service, store } = setup();
    store.client.deliveryZone.findMany.mockResolvedValue([ZONE]);
    const pin = { lat: 18.5, lng: 73.85 };

    const quote = await service.quoteOrder('r-1', deliveryDto(pin));
    // CX5 (plan §4.13): 100 + 5% on the food + 40 delivery + 5% on the fee
    // (the restaurant's own delivery is a composite supply).
    expect(quote.pricing).toMatchObject({
      subtotal: 100,
      taxAmount: 7,
      deliveryFee: 40,
      deliveryFeeTax: 2,
      deliveryFeeTaxed: true,
      total: 147,
    });
    expect(quote.deliveryZone).toMatchObject({
      zoneId: 'z-1',
      zoneName: 'Kothrud',
    });

    const { order } = await create(service, deliveryDto(pin));
    expect((order.pricing as { total: number }).total).toBe(147);
    expect(Number(order.balanceDue)).toBe(147);
    const row = store.sideEffects.find((e) => e.table === 'delivery')!.data;
    expect(row).toMatchObject({
      deliveryFee: 40,
      feeTax: 2,
      zoneId: 'z-1',
      estimatedMinutes: 35,
      latitude: 18.5,
      longitude: 73.85,
    });
  });

  it('refuses a pin outside every zone, and a missing pin, writing nothing', async () => {
    const { service, store } = setup();
    store.client.deliveryZone.findMany.mockResolvedValue([ZONE]);
    await expect(
      create(service, deliveryDto({ lat: 73.85, lng: 18.5 })),
    ).rejects.toMatchObject({ response: { code: 'DELIVERY_OUT_OF_ZONE' } });
    await expect(create(service, deliveryDto())).rejects.toMatchObject({
      response: { code: 'DELIVERY_LOCATION_REQUIRED' },
    });
    expect(store.orders).toHaveLength(0);
  });

  it('a takeaway quote never adds a fee', async () => {
    const { service, store } = setup();
    store.client.deliveryZone.findMany.mockResolvedValue([ZONE]);
    const quote = await service.quoteOrder('r-1', cart() as never);
    expect(quote.pricing.deliveryFee).toBeUndefined();
    expect(store.client.deliveryZone.findMany).not.toHaveBeenCalled();
  });
});

/** In-memory `managerApproval` table with one issued token (BE-POS-03). */
function approvalTable(
  token: string,
  over: Record<string, unknown> = {},
): { rows: Record<string, any>[]; client: any } {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const {
    hashApprovalToken,
  } = require('src/modules/manager-approval/manager-approval.tokens');
  const rows: Record<string, any>[] = [
    {
      id: 'ap-1',
      businessId: 'r-1',
      approverMemberId: 'bu-mgr',
      approverUserId: 'u-mgr',
      requestedByUserId: 'u-1',
      action: 'discount',
      discountType: 'percentage',
      discountValue: '30.00',
      orderId: null,
      tokenHash: hashApprovalToken(token),
      expiresAt: new Date(Date.now() + 60_000),
      usedAt: null,
      usedOnOrderId: null,
      ...over,
    },
  ];
  const client = {
    findUnique: jest.fn(({ where }: any) =>
      Promise.resolve(
        rows.find((r) => r.tokenHash === where.tokenHash) ?? null,
      ),
    ),
    updateMany: jest.fn(({ where, data }: any) => {
      const hit = rows.filter(
        (r) =>
          r.id === where.id &&
          r.businessId === where.businessId &&
          r.usedAt === null &&
          r.expiresAt > where.expiresAt.gt,
      );
      hit.forEach((r) => Object.assign(r, data));
      return Promise.resolve({ count: hit.length });
    }),
  };
  return { rows, client };
}

describe('POS createOrder: manager PIN approval above the STAFF cap (BE-POS-03)', () => {
  const discounted = (token?: string, key = 'disc-key-1') =>
    ({
      orderType: 'takeaway',
      items: [
        { menuItemId: 'm-1', name: 'Burger', quantity: 1, basePrice: 100 },
      ],
      discount: { type: 'percentage', value: 30 },
      idempotencyKey: key,
      ...(token && { managerApprovalToken: token }),
    }) as never;

  it('without a token a STAFF 30% discount is refused', async () => {
    const { service, store } = setup();
    await expect(create(service, discounted())).rejects.toMatchObject({
      response: { code: 'DISCOUNT_REQUIRES_MANAGER' },
    });
    expect(store.orders).toHaveLength(0);
  });

  it('with an approval it is created, the approval is used once and recorded', async () => {
    const { service, store } = setup();
    const approvals = approvalTable('tok-1');
    store.client.managerApproval = approvals.client;

    const { order } = await create(service, discounted('tok-1'));

    expect((order.pricing as { discountAmount: number }).discountAmount).toBe(
      30,
    );
    expect(approvals.rows[0]).toMatchObject({ usedOnOrderId: order.id });
    expect(approvals.rows[0].usedAt).toBeInstanceOf(Date);
    expect((order.discountsApplied as any[])[0]).toMatchObject({
      approvedBy: 'u-mgr',
    });

    // The same token on a second order is refused; nothing is written.
    await expect(
      create(service, discounted('tok-1', 'disc-key-2')),
    ).rejects.toMatchObject({
      response: { code: 'MANAGER_APPROVAL_EXPIRED' },
    });
    expect(store.orders).toHaveLength(1);
  });

  it('an approval for a smaller discount does not cover a bigger one', async () => {
    const { service, store } = setup();
    store.client.managerApproval = approvalTable('tok-1', {
      discountValue: '25.00',
    }).client;
    await expect(create(service, discounted('tok-1'))).rejects.toMatchObject({
      response: { code: 'MANAGER_APPROVAL_EXPIRED' },
    });
  });

  it('an approval issued to another cashier is refused', async () => {
    const { service, store } = setup();
    store.client.managerApproval = approvalTable('tok-1', {
      requestedByUserId: 'u-other',
    }).client;
    await expect(create(service, discounted('tok-1'))).rejects.toMatchObject({
      response: { code: 'MANAGER_APPROVAL_EXPIRED' },
    });
  });

  it('the quote checks the approval without using it', async () => {
    const { service, store } = setup();
    const approvals = approvalTable('tok-1');
    store.client.managerApproval = approvals.client;
    const quote = await service.quoteOrder('r-1', discounted('tok-1'), {
      role: 'staff',
      userId: 'u-1',
    });
    expect(quote.pricing.discountAmount).toBe(30);
    expect(approvals.rows[0].usedAt).toBeNull();
  });
});
