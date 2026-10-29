/* eslint-disable @typescript-eslint/no-unsafe-argument, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-return -- the in-memory money db and jest mock args are untyped */
// CH-7 characterisation: the branches of transferOrder, mergeOrders and
// splitOrder that no other spec reached (found by recording which branches
// the whole API suite executes). They pin today's behaviour before the
// split into order/table-ops/ and must pass unchanged after it. OrderService
// on the in-memory money db, as order-money.spec.
jest.mock('src/lib/billing/order-quota', () => ({
  ...jest.requireActual('src/lib/billing/order-quota'),
  consumeOrderQuota: jest.fn().mockResolvedValue({ used: 1, limit: -1 }),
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
  generateOrderNumber: () => 'ORD-NEW',
  generatePaymentNumber: () => `PAY-${Math.random().toString(36).slice(2)}`,
  PrintService: class PrintService {},
}));
jest.mock('src/lib/events', () => ({
  emitTableUpdated: jest.fn(),
  OrderCreatedEvent: class OrderCreatedEvent {},
  OrderCompletedEvent: class OrderCompletedEvent {},
  OrderStatusChangedEvent: class OrderStatusChangedEvent {
    constructor(
      public businessId: string,
      public orderId: string,
      public previousStatus: string,
      public newStatus: string,
      public order: unknown,
    ) {}
  },
}));

import {
  BadRequestException,
  ConflictException,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { OrderService } from './order.service';
import { OrderLifecycleHooks } from './order-lifecycle-hooks';
import {
  createFakeMoneyDb,
  type FakeMoneyDb,
} from '../../../test/helpers/fake-money-db';
import { orderServiceWithPacks } from '../../../test/helpers/order-packs';

type Row = Record<string, any>;

const item = (id: string, totalPrice = 50, extra: Row = {}) => ({
  id,
  menuItemId: 'm-1',
  name: `Item ${id}`,
  quantity: 1,
  basePrice: totalPrice,
  totalPrice,
  status: 'pending',
  ...extra,
});

const order = (overrides: Row = {}) => ({
  id: 'o-1',
  businessId: 'r-1',
  orderNumber: 'ORD-1',
  orderSource: 'pos',
  orderType: 'dine_in',
  status: 'active',
  paymentStatus: 'pending',
  balanceDue: 100,
  currency: 'INR',
  tableId: 't-1',
  tableNumber: 'T1',
  customerId: null,
  customerInfo: null,
  invoiceNumber: null,
  priority: 'normal',
  items: [item('i-1'), item('i-2')],
  pricing: {
    subtotal: 100,
    taxRate: 0,
    taxAmount: 0,
    discountAmount: 0,
    serviceCharge: 0,
    total: 100,
  },
  discountsApplied: [],
  timestamps: { placedAt: '2026-10-01T00:00:00.000Z' },
  createdAt: new Date('2026-10-01T00:00:00.000Z'),
  auditTrail: [],
  deletedAt: null,
  ...overrides,
});

const table = (id: string, extra: Row = {}) => ({
  id,
  businessId: 'r-1',
  tableNumber: id.toUpperCase(),
  status: 'available',
  currentSession: null,
  ...extra,
});

type Seed = { orders?: Row[]; payments?: Row[]; tables?: Row[] };

/** The money db plus the Prisma surface table operations use beyond it. */
function fakeDb(seed: Seed) {
  const db: FakeMoneyDb = createFakeMoneyDb({
    orders: seed.orders ?? [order()],
    payments: seed.payments ?? [],
    tables: seed.tables ?? [table('t-1'), table('t-2')],
    restaurants: [
      { id: 'r-1', currency: 'INR', settings: {}, enabledFeatures: ['tables'] },
    ],
  });
  const created: Row[] = [];
  db.client.order.create = ({ data }: any) => {
    const row = {
      id: 'o-new-' + String(created.length + 1),
      createdAt: new Date(),
      deletedAt: null,
      ...data,
    };
    created.push(row);
    db.orders.push(row);
    return Promise.resolve(row);
  };
  db.client.table.findFirst = ({ where }: any) =>
    Promise.resolve(
      db.tables.find(
        (t) => t.id === where.id && t.businessId === where.businessId,
      ) ?? null,
    );
  db.client.businessUser = { findMany: jest.fn().mockResolvedValue([]) };
  const stockRepoint = jest.fn().mockResolvedValue({ count: 0 });
  db.client.stockTransaction = { updateMany: stockRepoint };
  return { db, created, stockRepoint };
}

/** A TableService stub over the fake db's tables. */
function tableServiceOf(db: FakeMoneyDb) {
  return {
    findByIdOrFail: jest.fn((_b: string, id: string) => {
      const t = db.tables.find((x) => x.id === id);
      if (!t) {
        return Promise.reject(
          new NotFoundException('Table with ID ' + id + ' not found'),
        );
      }
      return Promise.resolve(t);
    }),
    startSession: jest.fn(),
    endSession: jest.fn(),
    seatReservationForTable: jest.fn().mockResolvedValue(undefined),
  };
}

/** The sibling services OrderService takes, as the specs always stubbed them. */
function siblingStubs() {
  return {
    usage: { checkOrderLimit: jest.fn().mockResolvedValue({ allowed: true }) },
    loyalty: {
      earnOnCompletionTx: jest.fn().mockResolvedValue(undefined),
      releaseRedemptionTx: jest.fn().mockResolvedValue(0),
    },
    tax: { getSettings: jest.fn().mockResolvedValue({ enabled: false }) },
    inventory: {
      reconcile: jest
        .fn()
        .mockResolvedValue({ snapshotted: 0, posted: 0, stockStates: [] }),
      checkLines: jest.fn().mockResolvedValue({ overridden: [] }),
    },
    menu: {
      getPricingMenu: jest.fn().mockResolvedValue({ items: [] }),
      getMenu: jest.fn().mockResolvedValue({ items: [] }),
    },
  };
}

function setup(seed: Seed = {}, opts: { noPacks?: boolean } = {}) {
  const { db, created, stockRepoint } = fakeDb(seed);
  const auditCreate = jest.spyOn(db.client.auditLog, 'create');
  const events = { emit: jest.fn() };
  const gateway = {
    emitOrderUpdated: jest.fn(),
    emitItemStatusChanged: jest.fn(),
    emitOrderCreated: jest.fn(),
  };
  const s = siblingStubs();
  const args = [
    db.client,
    gateway,
    s.usage,
    opts.noPacks ? OrderLifecycleHooks.of([]) : tableServiceOf(db),
    s.loyalty,
    s.tax,
    s.inventory,
    s.menu,
    events,
    {},
  ] as unknown as ConstructorParameters<typeof OrderService>;
  const service = opts.noPacks
    ? new OrderService(...args)
    : orderServiceWithPacks(...args);
  const find = (id = 'o-1') => db.orders.find((o) => o.id === id);
  return {
    db,
    service,
    find,
    created,
    stockRepoint,
    auditCreate,
    events,
    gateway,
  };
}

/** A command replayed from a till (LAN-02). */
function offlineCtx(overrides: Row = {}) {
  return {
    commandId: 'cmd-1',
    online: false,
    capturedAt: new Date('2026-10-01T09:30:00.000Z'),
    actor: { userId: 'u-1', name: 'Asha', role: 'manager' },
    fields: {},
    flags: new Set(),
    notes: {} as Record<string, unknown>,
    noop: false,
    commit: jest.fn().mockResolvedValue(undefined),
    ...overrides,
  };
}

const auditActions = (spy: jest.SpyInstance) =>
  spy.mock.calls.map((c) => (c[0] as { data: { action: string } }).data.action);

/** The first audit row written for `action`. */
const auditRow = (spy: jest.SpyInstance, action: string): Row =>
  (spy.mock.calls as Row[][]).find((c) => c[0].data.action === action)?.[0] ??
  {};

beforeEach(() => {
  jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
  jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
});
afterEach(() => jest.restoreAllMocks());

describe('transferOrder: guards', () => {
  it.each(['completed', 'cancelled'])(
    'refuses a %s order, writing nothing',
    async (status) => {
      const { service, find, auditCreate } = setup({
        orders: [order({ status })],
      });
      await expect(
        service.transferOrder('r-1', 'o-1', 'u-1', {
          targetTableId: 't-2',
        }),
      ).rejects.toThrow(`Cannot transfer a ${status} order`);
      expect(find().tableId).toBe('t-1');
      expect(auditCreate).not.toHaveBeenCalled();
    },
  );

  it('refuses an order with no table', async () => {
    const { service } = setup({
      orders: [order({ tableId: null, tableNumber: null })],
    });
    await expect(
      service.transferOrder('r-1', 'o-1', 'u-1', { targetTableId: 't-2' }),
    ).rejects.toThrow(
      new BadRequestException('Order is not assigned to a table'),
    );
  });

  it('refuses a live move onto the table the order is already on', async () => {
    const { service } = setup();
    await expect(
      service.transferOrder('r-1', 'o-1', 'u-1', { targetTableId: 't-1' }),
    ).rejects.toThrow(
      new BadRequestException('Order is already on this table'),
    );
  });

  it('with no table pack, the core answers 404 for the target', async () => {
    const { service, find } = setup({}, { noPacks: true });
    await expect(
      service.transferOrder('r-1', 'o-1', 'u-1', { targetTableId: 't-2' }),
    ).rejects.toThrow(new NotFoundException('Table with ID t-2 not found'));
    expect(find().tableId).toBe('t-1');
  });
});

describe('transferOrder: an offline replay (LAN-02)', () => {
  it('already on the target: a no-op that commits its command and answers the order', async () => {
    const { service, auditCreate, gateway } = setup();
    const offline = offlineCtx();
    const result = await service.transferOrder(
      'r-1',
      'o-1',
      'u-1',
      { targetTableId: 't-1' },
      offline as never,
    );
    expect(offline.noop).toBe(true);
    expect(offline.commit).toHaveBeenCalledWith(expect.anything(), {
      orderId: 'o-1',
    });
    expect(result).toMatchObject({
      message: 'Order transferred',
      order: { id: 'o-1', tableId: 't-1' },
    });
    expect(auditCreate).not.toHaveBeenCalled();
    expect(gateway.emitOrderUpdated).not.toHaveBeenCalled();
  });

  it.each([true, false])(
    'a real move stamps the source and capture time on the trail and commits the command (online %s)',
    async (online) => {
      const { service, find, auditCreate } = setup();
      const offline = offlineCtx({ online });
      await service.transferOrder(
        'r-1',
        'o-1',
        'u-1',
        { targetTableId: 't-2' },
        offline as never,
      );
      expect(find().tableId).toBe('t-2');
      expect(find().auditTrail.at(-1)).toMatchObject({
        action: 'order.transferred',
        details: {
          fromTableId: 't-1',
          toTableId: 't-2',
          toTableNumber: 'T-2',
          source: online ? 'online' : 'offline',
          capturedAt: '2026-10-01T09:30:00.000Z',
        },
      });
      expect(offline.noop).toBe(false);
      expect(offline.commit).toHaveBeenCalledTimes(1);
      expect(auditActions(auditCreate)).toEqual(['order.transfer']);
    },
  );
});

describe('mergeOrders: guards', () => {
  const pair = (source: Row = {}, target: Row = {}) => [
    order(target),
    order({
      id: 'o-2',
      orderNumber: 'ORD-2',
      items: [item('i-9', 40)],
      ...source,
    }),
  ];

  it('refuses merging an order with itself, before any read', async () => {
    const { service, db } = setup();
    const tx = jest.spyOn(db.client, '$transaction');
    await expect(
      service.mergeOrders('r-1', 'o-1', 'u-1', { sourceOrderId: 'o-1' }),
    ).rejects.toThrow(
      new BadRequestException('Cannot merge an order with itself'),
    );
    expect(tx).not.toHaveBeenCalled();
  });

  it('404s a missing target, then a missing source', async () => {
    const { service } = setup({ orders: pair() });
    await expect(
      service.mergeOrders('r-1', 'o-x', 'u-1', { sourceOrderId: 'o-2' }),
    ).rejects.toThrow(new NotFoundException('Target order not found'));
    await expect(
      service.mergeOrders('r-1', 'o-1', 'u-1', { sourceOrderId: 'o-x' }),
    ).rejects.toThrow(new NotFoundException('Source order not found'));
  });

  it.each(['completed', 'cancelled', 'pending_approval'])(
    'refuses a %s source',
    async (status) => {
      const { service, find } = setup({ orders: pair({ status }) });
      await expect(
        service.mergeOrders('r-1', 'o-1', 'u-1', { sourceOrderId: 'o-2' }),
      ).rejects.toThrow(`Order ORD-2 is ${status} and cannot be merged`);
      expect(find('o-1').items).toHaveLength(2);
    },
  );

  it('refuses a target in a closed status (checked before the source)', async () => {
    const { service } = setup({
      orders: pair({ status: 'cancelled' }, { status: 'completed' }),
    });
    await expect(
      service.mergeOrders('r-1', 'o-1', 'u-1', { sourceOrderId: 'o-2' }),
    ).rejects.toThrow('Order ORD-1 is completed and cannot be merged');
  });

  it('refuses a kitchen order joining a direct one', async () => {
    const { service } = setup({ orders: pair({ orderType: 'counter' }) });
    await expect(
      service.mergeOrders('r-1', 'o-1', 'u-1', { sourceOrderId: 'o-2' }),
    ).rejects.toThrow(
      "Order ORD-2 and order ORD-1 can't be merged: one goes through the kitchen and the other doesn't.",
    );
  });

  it('CH-FX2: refuses orders in two currencies (400 ORDER_MERGE_CURRENCY_MISMATCH), nothing written', async () => {
    const { service, find } = setup({ orders: pair({ currency: 'USD' }) });
    const err: any = await service
      .mergeOrders('r-1', 'o-1', 'u-1', { sourceOrderId: 'o-2' })
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(BadRequestException);
    expect(err.getResponse()).toMatchObject({
      code: 'ORDER_MERGE_CURRENCY_MISMATCH',
      details: { sourceCurrency: 'USD', targetCurrency: 'INR' },
    });
    expect(find('o-1').items).toHaveLength(2);
    expect(find('o-2').status).toBe('active');
  });

  it('a source with no stored total and a payment is still refused as paid', async () => {
    const { service } = setup({
      orders: pair({ pricing: { subtotal: 40 } }),
      payments: [
        {
          id: 'p-1',
          businessId: 'r-1',
          orderId: 'o-2',
          amount: 10,
          method: 'cash',
          status: 'completed',
        },
      ],
    });
    await expect(
      service.mergeOrders('r-1', 'o-1', 'u-1', { sourceOrderId: 'o-2' }),
    ).rejects.toThrow(
      'Order ORD-2 already has payments. Merge the other way round, or refund it first.',
    );
  });
});

describe('mergeOrders: the merged bill', () => {
  it('prices the merged lines under both orders’ schemes, the target’s first, once each', async () => {
    const rule = (id: string) => ({
      id,
      name: id,
      kind: 'percent_off',
      value: 0,
      appliesTo: { scope: 'all' },
    });
    const { service, db } = setup({
      orders: [
        order({
          pricing: { ...order().pricing, promotionRules: [rule('s-1')] },
        }),
        order({
          id: 'o-2',
          orderNumber: 'ORD-2',
          items: [item('i-9', 40)],
          pricing: {
            ...order().pricing,
            total: 40,
            promotionRules: [rule('s-1'), rule('s-2')],
          },
        }),
      ],
    });
    const reprice = jest.spyOn(service as any, 'repriceFrom');
    await service.mergeOrders('r-1', 'o-1', 'u-1', { sourceOrderId: 'o-2' });
    const [pricing, lines] = reprice.mock.calls[0] as [Row, Row[]];
    expect(pricing.promotionRules.map((r: Row) => r.id)).toEqual([
      's-1',
      's-2',
    ]);
    expect(lines.map((l) => l.id)).toEqual(['i-1', 'i-2', 'i-9']);
    expect(db.orders[0].items).toHaveLength(3);
  });

  it('a ready target taking kitchen lines goes back to the kitchen: status, trail, a second status event', async () => {
    const { service, find, events } = setup({
      orders: [
        order({
          status: 'ready',
          items: [item('i-1', 50, { status: 'ready', readyToServe: true })],
          pricing: { ...order().pricing, subtotal: 50, total: 50 },
          timestamps: {
            placedAt: '2026-10-01T00:00:00.000Z',
            readyAt: '2026-10-01T00:05:00.000Z',
          },
        }),
        order({ id: 'o-2', orderNumber: 'ORD-2', items: [item('i-9', 40)] }),
      ],
    });
    await service.mergeOrders('r-1', 'o-1', 'u-1', { sourceOrderId: 'o-2' });
    expect(find('o-1').status).toBe('active');
    expect(find('o-1').timestamps.readyAt).toBeUndefined();
    expect(find('o-1').auditTrail.map((e: Row) => e.action)).toEqual([
      'order.merged_in',
      'order.auto_status_active',
    ]);
    expect(find('o-1').auditTrail[1]).toMatchObject({
      performedBy: 'system',
      details: { trigger: 'merge', previousStatus: 'ready' },
    });
    const statusEvents = events.emit.mock.calls
      .filter((c) => c[0] === 'order.status_changed')
      .map((c) => [c[1].orderId, c[1].previousStatus, c[1].newStatus]);
    expect(statusEvents).toEqual([
      ['o-2', 'active', 'cancelled'],
      ['o-1', 'ready', 'active'],
    ]);
  });

  it('a serving target taking only ready-to-serve lines re-derives its status (by its order type)', async () => {
    const { service, find, db } = setup({
      orders: [
        order({
          status: 'serving',
          items: [item('i-1', 50, { status: 'served', readyToServe: true })],
          pricing: { ...order().pricing, subtotal: 50, total: 50 },
          timestamps: {
            placedAt: '2026-10-01T00:00:00.000Z',
            servingAt: '2026-10-01T00:05:00.000Z',
          },
        }),
        order({
          id: 'o-2',
          orderNumber: 'ORD-2',
          items: [item('i-9', 40, { status: 'ready', readyToServe: true })],
        }),
      ],
    });
    const derive = jest.spyOn(service as any, 'deriveOrderStatus');
    await service.mergeOrders('r-1', 'o-1', 'u-1', { sourceOrderId: 'o-2' });
    expect(derive).toHaveBeenCalledWith(
      expect.any(Array),
      'serving',
      'dine_in',
    );
    expect(find('o-1').status).toBe('ready');
    expect(find('o-1').timestamps.readyAt).toEqual(expect.any(String));
    expect(find('o-1').auditTrail.at(-1)).toMatchObject({
      action: 'order.auto_status_ready',
      details: { trigger: 'merge', previousStatus: 'serving' },
    });
    expect(db.orders.find((o) => o.id === 'o-2').status).toBe('cancelled');
  });
});

describe('mergeOrders: an offline replay (LAN-02)', () => {
  const merged = (into: string, id = 'o-2', extra: Row = {}) =>
    order({
      id,
      orderNumber: id.toUpperCase(),
      status: 'cancelled',
      mergedIntoOrderId: into,
      items: [item(`i-${id}`, 40)],
      ...extra,
    });

  it('a source already merged into this target: a no-op that commits its command', async () => {
    const { service, auditCreate, events, find } = setup({
      orders: [order(), merged('o-1')],
    });
    const offline = offlineCtx();
    const result = await service.mergeOrders(
      'r-1',
      'o-1',
      'u-1',
      { sourceOrderId: 'o-2' },
      offline as never,
    );
    expect(offline.noop).toBe(true);
    expect(offline.commit).toHaveBeenCalledTimes(1);
    expect(offline.commit).toHaveBeenCalledWith(expect.anything(), {
      orderId: 'o-1',
    });
    expect(result).toMatchObject({
      message: 'Orders merged',
      order: { id: 'o-1' },
    });
    expect(find('o-1').items).toHaveLength(2);
    expect(auditCreate).not.toHaveBeenCalled();
    expect(events.emit).not.toHaveBeenCalled();
  });

  it('follows the merge chain: source → o-3 (merged into this target) is the same end state', async () => {
    const { service } = setup({
      orders: [order(), merged('o-3'), merged('o-1', 'o-3')],
    });
    const offline = offlineCtx();
    await service.mergeOrders(
      'r-1',
      'o-1',
      'u-1',
      { sourceOrderId: 'o-2' },
      offline as never,
    );
    expect(offline.noop).toBe(true);
  });

  it('a chain that ends at a live order elsewhere is refused as a cancelled source', async () => {
    const { service } = setup({
      orders: [
        order(),
        merged('o-3'),
        order({ id: 'o-3', orderNumber: 'ORD-3' }),
      ],
    });
    const offline = offlineCtx();
    await expect(
      service.mergeOrders(
        'r-1',
        'o-1',
        'u-1',
        { sourceOrderId: 'o-2' },
        offline as never,
      ),
    ).rejects.toThrow('Order O-2 is cancelled and cannot be merged');
    expect(offline.noop).toBe(false);
    expect(offline.commit).not.toHaveBeenCalled();
  });

  it('gives up after five hops', async () => {
    const chain = [
      merged('o-3'),
      merged('o-4', 'o-3'),
      merged('o-5', 'o-4'),
      merged('o-6', 'o-5'),
      merged('o-7', 'o-6'),
      merged('o-8', 'o-7'),
      merged('o-1', 'o-8'),
    ];
    const { service, db } = setup({ orders: [order(), ...chain] });
    const reads = jest.spyOn(db.client.order, 'findFirst');
    const offline = offlineCtx();
    await expect(
      service.mergeOrders(
        'r-1',
        'o-1',
        'u-1',
        { sourceOrderId: 'o-2' },
        offline as never,
      ),
    ).rejects.toThrow('is cancelled and cannot be merged');
    // Two fresh reads, then exactly five hops.
    expect(reads).toHaveBeenCalledTimes(7);
  });

  it.each([true, false])(
    'a real merge stamps the audit row and commits its command in the transaction (online %s)',
    async (online) => {
      const { service, auditCreate, find } = setup({
        orders: [
          order(),
          order({ id: 'o-2', orderNumber: 'ORD-2', items: [item('i-9', 40)] }),
        ],
      });
      const offline = offlineCtx({ online });
      await service.mergeOrders(
        'r-1',
        'o-1',
        'u-1',
        { sourceOrderId: 'o-2' },
        offline as never,
      );
      expect(find('o-2')).toMatchObject({
        status: 'cancelled',
        mergedIntoOrderId: 'o-1',
      });
      const merge = auditRow(auditCreate, 'order.merge');
      expect(merge.data.details).toEqual({
        sourceOrderId: 'o-2',
        sourceOrderNumber: 'ORD-2',
        targetOrderNumber: 'ORD-1',
        source: online ? 'online' : 'offline',
        capturedAt: '2026-10-01T09:30:00.000Z',
      });
      expect(offline.commit).toHaveBeenCalledTimes(1);
      expect(offline.noop).toBe(false);
    },
  );
});

describe('splitOrder: guards', () => {
  const split = (
    service: OrderService,
    itemIds: string[],
    targetTableId = 't-2',
  ) =>
    service.splitOrder('r-1', 'o-1', 'u-1', 'Asha', { itemIds, targetTableId });

  it('404s an order that is not there (the preview read)', async () => {
    const { service } = setup();
    await expect(
      service.splitOrder('r-1', 'o-x', 'u-1', 'Asha', {
        itemIds: ['i-1'],
        targetTableId: 't-2',
      }),
    ).rejects.toThrow(new NotFoundException('Order not found'));
  });

  it('moving every line is a transfer', async () => {
    const { service, find, created } = setup();
    const result = await split(service, ['i-1', 'i-2']);
    expect(result).toMatchObject({
      message: 'Order transferred',
      order: { id: 'o-1', tableId: 't-2' },
    });
    expect(find().tableId).toBe('t-2');
    expect(created).toHaveLength(0);
  });

  it('with no table pack, the core answers 404 for the target', async () => {
    const { service, created } = setup({}, { noPacks: true });
    await expect(split(service, ['i-2'])).rejects.toThrow(
      new NotFoundException('Table with ID t-2 not found'),
    );
    expect(created).toHaveLength(0);
  });

  it.each(['pending_approval', 'serving'])(
    'refuses a %s order',
    async (status) => {
      const { service } = setup({ orders: [order({ status })] });
      await expect(split(service, ['i-2'])).rejects.toThrow(
        `Cannot split a ${status} order`,
      );
    },
  );

  it('refuses a recalled order (409 ORDER_RECALL_NOT_ALLOWED)', async () => {
    const { service } = setup({
      orders: [
        order({
          timestamps: {
            placedAt: '2026-10-01T00:00:00.000Z',
            recalledAt: '2026-10-01T01:00:00.000Z',
          },
        }),
      ],
    });
    const err = await split(service, ['i-2']).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ConflictException);
    expect((err as ConflictException).getResponse()).toMatchObject({
      code: 'ORDER_RECALL_NOT_ALLOWED',
      details: { status: 'active' },
    });
  });

  it('refuses when none of the named lines is on the order (the preview had others)', async () => {
    const { service } = setup();
    await expect(split(service, ['i-x'])).rejects.toThrow(
      new BadRequestException('No matching items found to split'),
    );
  });

  it('CH-FX2: "every line moves" is judged on the order read under the lock (then it is a transfer)', async () => {
    const { service, db, find, created } = setup();
    // By the time the lock is held only i-2 is left: moving it moves all.
    db.orders[0].items = [item('i-2')];
    const result = await split(service, ['i-2']);
    expect(result).toMatchObject({
      message: 'Order transferred',
      order: { id: 'o-1', tableId: 't-2' },
    });
    expect(find().tableId).toBe('t-2');
    expect(created).toHaveLength(0);
  });

  it('CH-FX2: the target table is checked in the split transaction (an occupied one refuses, nothing written)', async () => {
    const { service, created, find } = setup({
      tables: [table('t-1'), table('t-2', { status: 'occupied' })],
    });
    const tables = (service as any).tableService;
    await expect(split(service, ['i-2'])).rejects.toThrow(
      new BadRequestException(
        'Target table is occupied, must be available or reserved',
      ),
    );
    // Read through the transaction, not the TableService's own connection.
    expect(tables.findByIdOrFail).not.toHaveBeenCalled();
    expect(created).toHaveLength(0);
    expect(find().items).toHaveLength(2);
  });

  it('CH-FX2: a target table of another business is not found', async () => {
    const { service, created } = setup({
      tables: [table('t-1'), table('t-2', { businessId: 'r-2' })],
    });
    await expect(split(service, ['i-2'])).rejects.toThrow(
      new NotFoundException('Table with ID t-2 not found'),
    );
    expect(created).toHaveLength(0);
  });

  it('CH-FX2: splitting off only cancelled lines is refused (400 ORDER_SPLIT_NOTHING_TO_MOVE)', async () => {
    const { service, created, find } = setup({
      orders: [
        order({
          items: [item('i-1'), item('i-2', 50, { status: 'cancelled' })],
        }),
      ],
    });
    const err: any = await split(service, ['i-2']).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(BadRequestException);
    expect(err.getResponse()).toMatchObject({
      code: 'ORDER_SPLIT_NOTHING_TO_MOVE',
    });
    expect(created).toHaveLength(0);
    expect(find().items).toHaveLength(2);
  });

  it('a cancelled line may move along with a live one', async () => {
    const { service, created } = setup({
      orders: [
        order({
          items: [
            item('i-1'),
            item('i-2'),
            item('i-3', 50, { status: 'cancelled' }),
          ],
        }),
      ],
    });
    await split(service, ['i-2', 'i-3']);
    expect(created[0]).toMatchObject({
      paymentStatus: 'pending',
      balanceDue: 50,
    });
  });
});

describe('splitOrder: the new order', () => {
  it('a split-off bill of nothing is settled and invoiced as it is made', async () => {
    const { service, created, auditCreate, gateway } = setup({
      orders: [order({ items: [item('i-1'), item('i-2', 0)] })],
    });
    const result = await service.splitOrder('r-1', 'o-1', 'u-1', 'Asha', {
      itemIds: ['i-2'],
      targetTableId: 't-2',
    });
    expect(created[0]).toMatchObject({
      orderNumber: 'ORD-NEW',
      paymentStatus: 'paid',
      balanceDue: 0,
      staffName: 'Asha',
      tableId: 't-2',
      tableNumber: 'T-2',
    });
    expect(created[0].invoicedAt).toBeInstanceOf(Date);
    const splitRow = auditRow(auditCreate, 'order.split');
    expect(splitRow.data.details).toEqual({
      sourceOrderNumber: 'ORD-1',
      newOrderNumber: 'ORD-NEW',
      itemCount: 1,
      targetTableNumber: 'T-2',
    });
    expect(gateway.emitOrderCreated).toHaveBeenCalledWith('r-1', created[0]);
    expect(result).toMatchObject({ message: 'Order split' });
  });

  it('a split-off bill with something to pay is pending and not invoiced', async () => {
    const { service, created } = setup();
    await service.splitOrder('r-1', 'o-1', 'u-1', 'Asha', {
      itemIds: ['i-2'],
      targetTableId: 't-2',
    });
    expect(created[0]).toMatchObject({
      paymentStatus: 'pending',
      balanceDue: 50,
    });
    expect('invoicedAt' in created[0]).toBe(false);
  });
});
