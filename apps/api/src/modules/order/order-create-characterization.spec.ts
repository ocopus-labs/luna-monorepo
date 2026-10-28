// CH-6: characterisation of OrderService.createOrder branches no other spec
// reached (a hit recorder on every branch of createOrder and createOrderTx
// over one full API jest run). Each test pins today's behaviour, so the
// split into order/create/ must keep it exactly.
jest.mock('src/lib/billing/order-quota', () => ({
  ...jest.requireActual('src/lib/billing/order-quota'),
  consumeOrderQuota: jest.fn().mockResolvedValue({ used: 1, limit: -1 }),
}));
jest.mock('src/lib/common/utils/daily-number.util', () => ({
  assignDailyNumber: jest
    .fn()
    .mockResolvedValue({ dailyNumber: 1, businessDay: '2026-10-07' }),
}));
jest.mock('src/modules/manager-approval', () => ({
  ...jest.requireActual('src/modules/manager-approval'),
  consumeManagerApproval: jest.fn().mockResolvedValue(undefined),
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
  resolvePlaceOfSupply: jest.requireActual(
    'src/modules/tax/utils/place-of-supply',
  ).resolvePlaceOfSupply,
  resolveTaxSettings: jest.requireActual('src/modules/tax/utils/tax-settings')
    .resolveTaxSettings,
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
  ...jest.requireActual('src/lib/common'),
  ...jest.requireActual('src/lib/common/utils/idempotency.util'),
  generateOrderNumber: () => `ORD-${Math.random().toString(36).slice(2, 7)}`,
  PrintService: class PrintService {},
}));
jest.mock('src/lib/events', () => ({
  ...jest.requireActual('src/lib/events'),
  emitTableUpdated: jest.fn(),
  OrderCreatedEvent: class OrderCreatedEvent {
    constructor(...args: unknown[]) {
      Object.assign(this, { args });
    }
  },
  OrderCompletedEvent: class OrderCompletedEvent {
    constructor(...args: unknown[]) {
      Object.assign(this, { args });
    }
  },
  OrderStatusChangedEvent: class OrderStatusChangedEvent {},
}));

import { ConflictException, NotFoundException } from '@nestjs/common';
import { consumeManagerApproval } from 'src/modules/manager-approval';
import { OrderService } from './order.service';
import { OrderLifecycleHooks } from './order-lifecycle-hooks';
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

type Row = Record<string, any>;

function setup(
  over: {
    outlet?: Row | null;
    loyalty?: Row;
    payments?: Row;
  } = {},
) {
  const { store, insertOrder } = createFakeOrderStore({
    business: {
      findUnique: jest
        .fn()
        .mockResolvedValue(
          over.outlet === undefined
            ? { currency: 'INR', settings: { taxRate: '5' } }
            : over.outlet,
        ),
    },
    businessUser: { findMany: jest.fn().mockResolvedValue([]) },
    table: { findFirst: jest.fn().mockResolvedValue(null) },
    customer: { findFirst: jest.fn().mockResolvedValue(null) },
    payment: { findMany: jest.fn().mockResolvedValue([]) },
  });
  // The instant sale's close reads the order back and writes it once.
  store.client.order.findFirst = jest.fn(({ where }: { where: Row }) =>
    Promise.resolve(
      where.id ? (store.orders.find((o) => o.id === where.id) ?? null) : null,
    ),
  );
  store.client.order.updateMany = jest.fn(
    ({ where, data }: { where: Row; data: Row }) => {
      const row = store.orders.find((o) => o.id === where.id);
      if (!row || row.status !== where.status) {
        return Promise.resolve({ count: 0 });
      }
      Object.assign(row, data);
      return Promise.resolve({ count: 1 });
    },
  );
  const events = { emit: jest.fn() };
  const consumption = {
    reconcile: jest
      .fn()
      .mockResolvedValue({ snapshotted: 0, posted: 0, stockStates: [] }),
    checkLines: jest.fn().mockResolvedValue({ overridden: [] }),
  };
  const menu = {
    getPricingMenu: jest.fn().mockResolvedValue(MENU),
  };
  const service = orderServiceWithPacks(
    store.client,
    {} as never,
    {} as never,
    {} as never,
    (over.loyalty ?? {}) as never,
    { getSettings: jest.fn().mockResolvedValue({ enabled: false }) } as never,
    consumption as never,
    menu as never,
    events as never,
    {} as never,
    undefined,
    over.payments as never,
  );
  return { service, store, insertOrder, events, consumption };
}

const line = (quantity = 1) => ({
  menuItemId: 'm-1',
  name: 'Burger',
  quantity,
  basePrice: 100,
});

const cart = (over: Row = {}) =>
  ({
    orderType: 'takeaway',
    items: [line()],
    ...over,
  }) as never;

const create = (
  s: OrderService,
  dto: never,
  options?: Row,
  staffId: string | null = 'u-1',
) =>
  s.createOrder(
    'r-1',
    staffId,
    'Staff',
    dto,
    { actorRole: 'staff' },
    options as never,
  );

/** An offline command captured online: the online rules, no grant. */
const onlineCommand = (fields: Row = {}) => ({
  commandId: 'cmd-1',
  kind: 'order.create',
  deviceId: 'dev-1',
  capturedAt: new Date('2026-10-07T10:00:00Z'),
  online: true,
  fields,
  flags: new Set<string>(),
  notes: {},
  commit: jest.fn().mockResolvedValue(undefined),
});

const p2002 = () =>
  Object.assign(new Error('Unique constraint failed'), { code: 'P2002' });

describe('CH-6 createOrder: branches no other spec reached', () => {
  it('an offline order id nobody holds becomes the primary key; the command commits with it', async () => {
    const { service, store } = setup();
    const offline = onlineCommand({ orderId: 'cli-order-1' });
    const { order } = await create(service, cart({ idempotencyKey: 'cmd-1' }), {
      offline,
    });
    expect(order.id).toBe('cli-order-1');
    expect(store.orders[0]).toMatchObject({
      id: 'cli-order-1',
      offlineDeviceId: 'dev-1',
      clientCapturedAt: offline.capturedAt,
    });
    expect(offline.commit).toHaveBeenCalledWith(expect.anything(), {
      orderId: 'cli-order-1',
    });
    // The order trail records the capture (online source).
    expect((store.orders[0].auditTrail as Row[])[0].details).toMatchObject({
      source: 'online',
      deviceId: 'dev-1',
      commandId: 'cmd-1',
    });
  });

  it('a free offline tracking token is stored bound to this business', async () => {
    const { service, store } = setup();
    const offline = onlineCommand({ trackingToken: 'printed-token-1' });
    await create(service, cart({ idempotencyKey: 'cmd-2' }), { offline });
    expect(store.orders[0].trackingToken).toEqual(expect.any(String));
    expect(store.orders[0].trackingToken).not.toBe('printed-token-1');
  });

  it('allowUnavailableItems skips the till stock check', async () => {
    const { service, consumption } = setup();
    await create(service, cart(), {
      allowUnavailableItems: true,
    });
    expect(consumption.checkLines).not.toHaveBeenCalled();
  });

  it('a table id no pack claims is a 404 and nothing is written', async () => {
    const { service, store } = setup();
    // No table pack (a vertical without tables): the service's own check.
    (service as any).lifecycle = OrderLifecycleHooks.of([]);
    const err = await create(
      service,
      cart({ orderType: 'dine_in', tableId: 't-unknown' }),
    ).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(NotFoundException);
    expect((err as NotFoundException).message).toBe('Table not found');
    expect(store.orders).toHaveLength(0);
  });

  it("a customer id from outside the business is a 404 'Customer not found'", async () => {
    const { service, store } = setup();
    const err = await create(service, cart({ customerId: 'c-x' })).catch(
      (e: unknown) => e,
    );
    expect(err).toBeInstanceOf(NotFoundException);
    expect((err as NotFoundException).message).toBe('Customer not found');
    expect(store.client.customer.findFirst).toHaveBeenCalledWith({
      where: { id: 'c-x', businessId: 'r-1' },
      select: { id: true },
    });
    expect(store.orders).toHaveLength(0);
  });

  it('points whose value moved under the account lock roll the order back (409 ORDER_CHANGED)', async () => {
    const loyalty = {
      redeemForOrderTx: jest.fn().mockResolvedValue({ value: 5 }),
    };
    const { service, store } = setup({ loyalty });
    store.client.customer.findFirst.mockResolvedValue({ id: 'c-1' });
    jest
      .spyOn(service as any, 'previewRedemption')
      .mockResolvedValue({ points: 10, value: 10 });
    const err = await create(
      service,
      cart({ customerId: 'c-1', loyaltyRedemption: { points: 10 } }),
    ).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ConflictException);
    expect((err as ConflictException).getResponse()).toMatchObject({
      code: 'ORDER_CHANGED',
    });
    expect(loyalty.redeemForOrderTx).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ customerId: 'c-1', points: 10, seq: 1 }),
    );
    expect(store.orders).toHaveLength(0);
  });

  it('no staff user: the trail says customer, the audit row has no user, the outlet defaults to INR', async () => {
    const { service, store } = setup({ outlet: null });
    const { order } = await create(service, cart(), undefined, null);
    expect(order.currency).toBe('INR');
    expect((order.auditTrail as Row[])[0].performedBy).toBe('customer');
    const audit = store.sideEffects.find((e) => e.table === 'auditLog');
    expect(audit?.data.userId).toBeNull();
  });

  it('a manager-approved discount with line discounts consumes the approval for the bill discount', async () => {
    const { service } = setup();
    jest
      .spyOn(service as any, 'checkManagerApproval')
      .mockResolvedValue({ approverUserId: 'mgr-1' });
    const { order } = await create(
      service,
      cart({
        items: [{ ...line(), discount: { type: 'percentage', value: 10 } }],
        discount: { type: 'percentage', value: 15 },
        managerApprovalToken: 'tok-1',
      }),
    );
    const consume = consumeManagerApproval as jest.Mock;
    expect(consume).toHaveBeenCalledTimes(1);
    const arg = consume.mock.calls[0][1];
    // RX-20: one fixed discount on the gross subtotal (10 + 13.5 of 100).
    expect(arg).toMatchObject({
      businessId: 'r-1',
      token: 'tok-1',
      requestedByUserId: 'u-1',
      discount: { type: 'fixed', value: 23.5 },
      discountAmount: 23.5,
      orderId: order.id,
    });
    expect(order.discountsApplied).toEqual([
      expect.objectContaining({ approvedBy: 'mgr-1' }),
    ]);
    consume.mockClear();
  });

  it('a device-PIN approved offline discount is stamped on the discount and the trail; a dropped salesperson is recorded', async () => {
    const { service, store } = setup();
    const offline = {
      ...onlineCommand({}),
      online: false,
      grantId: 'g-1',
    };
    jest
      .spyOn(service as any, 'priceLinesSync')
      .mockImplementation((b: unknown, items: unknown) =>
        (service as any).priceLines(b, items),
      );
    jest
      .spyOn(service as any, 'applyOfflineDiscountPolicy')
      .mockResolvedValue('mgr-2');
    const { order } = await create(
      service,
      cart({
        idempotencyKey: 'cmd-3',
        discount: { type: 'fixed', value: 30 },
        salesStaffId: 'ghost-user',
      }),
      { offline },
    );
    expect(order.discountsApplied).toEqual([
      expect.objectContaining({ approvedBy: 'mgr-2', amount: 30 }),
    ]);
    expect((store.orders[0].auditTrail as Row[])[0].details).toMatchObject({
      discountApprovedBy: 'mgr-2',
      approval: 'offline_device_pin',
      source: 'offline',
      salespeopleDropped: ['ghost-user'],
    });
  });

  it('a unique violation that is no replay, on an offline command, is the generic id conflict', async () => {
    const { service, store } = setup();
    const offline = onlineCommand({});
    store.client.order.create.mockImplementationOnce(() => {
      return Promise.reject(p2002());
    });
    const err = await create(service, cart({ idempotencyKey: 'cmd-4' }), {
      offline,
    }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ConflictException);
    expect(err).toEqual(OrderService.offlineIdConflict());
  });

  it('a unique violation that is no replay and no app order is rethrown as it is', async () => {
    const { service, store } = setup();
    const raw = p2002();
    store.client.order.create.mockImplementationOnce(() => Promise.reject(raw));
    const err = await create(service, cart({ idempotencyKey: 'k-5' })).catch(
      (e: unknown) => e,
    );
    expect(err).toBe(raw);
  });

  it('an app order losing to a unique violation with no app winner rethrows', async () => {
    const { service, store } = setup({
      outlet: { currency: 'INR', type: 'restaurant', settings: {} },
    });
    const raw = p2002();
    store.client.order.create.mockImplementationOnce(() => Promise.reject(raw));
    const err = await create(
      service,
      cart({
        orderType: 'delivery',
        orderSource: 'aggregator',
        channel: 'swiggy',
        externalOrderId: '9001',
      }),
    ).catch((e: unknown) => e);
    expect(err).toBe(raw);
  });
});

describe('CH-6 createOrder: the instant sale end to end', () => {
  const tenders = {
    outcomes: [{ payment: { id: 'pay-1', amount: 120 } }],
    change: 15,
    drawerRecorded: false,
    lateCashSessionId: 'sess-late',
  };
  const payments = () => ({
    prepareInstantSale: jest.fn().mockResolvedValue(undefined),
    recordInstantSaleTx: jest.fn(
      (tx: { order: { updateMany: (a: Row) => Promise<unknown> } }, p: Row) =>
        tx.order
          .updateMany({
            where: { id: p.orderId, status: 'active' },
            data: { balanceDue: 0, paymentStatus: 'paid' },
          })
          .then(() => tenders),
    ),
    afterInstantSale: jest.fn().mockResolvedValue({
      code: 'CASH_NOT_IN_DRAWER',
      message: 'No drawer open',
    }),
  });
  const sale = (key = 'sale-1') =>
    cart({
      orderType: 'counter',
      idempotencyKey: key,
      settle: { payments: [{ method: 'cash', amount: 105 }] },
    });

  it('settles, closes, announces the completion and answers the sale block', async () => {
    const pay = payments();
    const { service, store, events } = setup({ payments: pay });
    const res = await create(service, sale());
    expect(pay.prepareInstantSale).toHaveBeenCalledTimes(1);
    expect(pay.recordInstantSaleTx).toHaveBeenCalledTimes(1);
    expect(store.orders[0].status).toBe('completed');
    expect(res.order.status).toBe('completed');
    const emitted = events.emit.mock.calls.map((c) => c[0]);
    expect(emitted).toEqual(['order.created', 'order.completed']);
    expect(pay.afterInstantSale).toHaveBeenCalledWith(
      'r-1',
      res.order.id,
      false,
    );
    expect((res as Row).sale).toEqual({
      payments: [{ id: 'pay-1', amount: 120 }],
      change: 15,
      drawerRecorded: false,
      drawerWarning: { code: 'CASH_NOT_IN_DRAWER', message: 'No drawer open' },
      lateCash: { sessionId: 'sess-late' },
    });
  });

  it('a lost race on the same key returns the winner with its rebuilt sale block', async () => {
    const pay = payments();
    const { service, store } = setup({ payments: pay });
    // The first send commits; the second loses the unique index to it.
    const first = await create(service, sale('sale-2'));
    store.client.order.findUnique
      .mockResolvedValueOnce(null)
      .mockImplementationOnce(({ where }: { where: Row }) =>
        Promise.resolve({
          ...store.orders.find(
            (o) =>
              o.idempotencyKey ===
              where.businessId_idempotencyKey.idempotencyKey,
          ),
          table: null,
        }),
      );
    store.client.payment.findMany.mockResolvedValue([
      { id: 'pay-1', receipt: { change: 15 } },
    ]);
    const res = await create(service, sale('sale-2'));
    expect(res).toMatchObject({
      idempotentReplay: true,
      order: { id: first.order.id },
      sale: {
        payments: [{ id: 'pay-1', receipt: { change: 15 } }],
        change: 15,
      },
    });
    expect(store.client.payment.findMany).toHaveBeenCalledWith({
      where: {
        businessId: 'r-1',
        orderId: first.order.id,
        idempotencyKey: { startsWith: `sale:${first.order.id}:` },
      },
      orderBy: { idempotencyKey: 'asc' },
    });
  });
});

/** CH-6b: a P2002 as Prisma 7 + adapter-pg reports it, naming the index. */
const clashOn = (index: string) =>
  Object.assign(new Error(`Unique constraint failed on ${index}`), {
    code: 'P2002',
    meta: { driverAdapterError: { cause: { constraint: { index } } } },
  });

const codeOf = (err: unknown) =>
  (err as { getResponse?: () => { code?: string } })?.getResponse?.()?.code;

describe('CH-6b createOrder: unique clashes, told apart by index', () => {
  it('a random order number already taken is tried again with a fresh one', async () => {
    const { service, store } = setup();
    let first: string | undefined;
    store.client.order.create.mockImplementationOnce(
      ({ data }: { data: Row }) => {
        first = data.orderNumber as string;
        return Promise.reject(clashOn('orders_order_number_key'));
      },
    );
    const { order } = await create(service, cart());
    expect(store.client.order.create).toHaveBeenCalledTimes(2);
    expect(store.orders).toHaveLength(1);
    expect(order.orderNumber).toEqual(expect.any(String));
    expect(order.orderNumber).not.toBe(first);
  });

  it('three taken numbers in a row: 503 ORDER_NUMBER_UNAVAILABLE, nothing written', async () => {
    const { service, store } = setup();
    for (let i = 0; i < 3; i++) {
      store.client.order.create.mockImplementationOnce(() =>
        Promise.reject(clashOn('orders_order_number_key')),
      );
    }
    const err = await create(service, cart()).catch((e: unknown) => e);
    expect(codeOf(err)).toBe('ORDER_NUMBER_UNAVAILABLE');
    expect((err as { getStatus: () => number }).getStatus()).toBe(503);
    expect(store.client.order.create).toHaveBeenCalledTimes(3);
    expect(store.orders).toHaveLength(0);
  });

  it('a retry puts back what the rolled-back attempt wrote on the offline command', async () => {
    const { service, store } = setup();
    const offline = onlineCommand({});
    store.client.order.create.mockImplementationOnce(() => {
      offline.flags.add('plan_limit_exceeded');
      (offline.notes as Row).leftover = true;
      Object.assign(offline, {
        takings: 99,
        cap: { bucket: 'cash', amount: 99 },
        noop: true,
      });
      return Promise.reject(clashOn('orders_order_number_key'));
    });
    await create(service, cart({ idempotencyKey: 'cmd-r1' }), { offline });
    expect(offline.flags.has('plan_limit_exceeded')).toBe(false);
    expect(offline.notes).not.toHaveProperty('leftover');
    expect(offline).toMatchObject({ takings: undefined, cap: undefined });
    expect((offline as Row).noop).toBeFalsy();
    expect(offline.commit).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['orders_pkey', 'OFFLINE_ID_CONFLICT'],
    ['orders_tracking_token_key', 'OFFLINE_ID_CONFLICT'],
    ['payments_pkey', 'OFFLINE_ID_CONFLICT'],
    ['coupon_redemptions_order_id_live_key', 'COUPON_ONE_PER_ORDER'],
  ])('an offline command losing on %s answers %s', async (index, code) => {
    const { service, store } = setup();
    store.client.order.create.mockImplementationOnce(() =>
      Promise.reject(clashOn(index)),
    );
    const err = await create(service, cart({ idempotencyKey: 'cmd-c' }), {
      offline: onlineCommand({}),
    }).catch((e: unknown) => e);
    expect(codeOf(err)).toBe(code);
  });

  it.each([
    // A concurrent copy of the command: the sync path answers its winner.
    'sync_commands_pkey',
    // Was the generic id conflict (a stored rejection); now a real failure.
    'orders_business_id_invoice_number_key',
  ])(
    'an offline command losing on %s gets the raw error back',
    async (index) => {
      const { service, store } = setup();
      const raw = clashOn(index);
      store.client.order.create.mockImplementationOnce(() =>
        Promise.reject(raw),
      );
      const err = await create(service, cart({ idempotencyKey: 'cmd-d' }), {
        offline: onlineCommand({}),
      }).catch((e: unknown) => e);
      expect(err).toBe(raw);
    },
  );

  it('an online order losing on the coupon index is that coupon 409, not a 500', async () => {
    const { service, store } = setup();
    store.client.order.create.mockImplementationOnce(() =>
      Promise.reject(clashOn('coupon_redemptions_order_id_live_key')),
    );
    const err = await create(service, cart()).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ConflictException);
    expect(codeOf(err)).toBe('COUPON_ONE_PER_ORDER');
  });
});

describe('CH-6b createOrder: approval and clock', () => {
  it('no staff user: the approval is consumed for no cashier (null), never an empty id', async () => {
    const { service } = setup();
    jest
      .spyOn(service as any, 'checkManagerApproval')
      .mockResolvedValue({ approverUserId: 'mgr-1' });
    await create(
      service,
      cart({
        discount: { type: 'percentage', value: 30 },
        managerApprovalToken: 'tok-9',
      }),
      undefined,
      null,
    );
    const consume = consumeManagerApproval as jest.Mock;
    expect(consume).toHaveBeenCalledTimes(1);
    expect(consume.mock.calls[0][1].requestedByUserId).toBeNull();
    consume.mockClear();
  });

  it('one clock reading: the placed time and the schemes date are the same instant', async () => {
    const { service } = setup();
    const schemes = jest
      .spyOn(service as any, 'runningSchemes')
      .mockResolvedValue([]);
    const { order } = await create(service, cart());
    const placedAt = (order.timestamps as Row).placedAt as string;
    expect((schemes.mock.calls[0] as unknown[])[2]).toEqual(new Date(placedAt));
  });
});
