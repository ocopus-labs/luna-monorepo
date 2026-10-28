/* eslint-disable @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-return, @typescript-eslint/no-unsafe-argument, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unnecessary-type-assertion -- jest mocks and fake-db rows are untyped */
// CH-8: the shared fixtures of the order item lifecycle characterisation
// specs (`order-items-*.characterization.spec.ts`): OrderService on the
// in-memory money db, as order-void-approval.spec. The `jest.mock(...)` block
// stays at the top of each spec (hoisting); nothing here mocks a module.
import { Logger } from '@nestjs/common';
import { createFakeMoneyDb, type FakeMoneyDb } from './fake-money-db';
import { orderServiceWithPacks } from './order-packs';

export type Row = Record<string, any>;

export const STAFF = { role: 'staff', userId: 'u-staff' };
export const MANAGER = { role: 'manager', userId: 'u-mgr' };
export type Actor = typeof STAFF;

export const codeOf = (err: any) => err?.getResponse?.()?.code;

/** A promise's rejection (or its value, when it resolves). */
export const rejectionOf = (p: Promise<unknown>): Promise<any> =>
  p.catch((e: unknown) => e);

/** A JSON copy, to compare an order before and after a refused call. */
export const snapshot = (row: unknown): unknown =>
  JSON.parse(JSON.stringify(row));

export const line = (id: string, extra: Row = {}) => ({
  id,
  menuItemId: 'm-1',
  name: `Dish ${id}`,
  quantity: 2,
  basePrice: 100,
  totalPrice: 200,
  status: 'pending',
  ...extra,
});

/** i-sent went out on a KOT; i-new was never sent; both pending. */
export const activeOrder = (overrides: Row = {}) => ({
  id: 'o-1',
  businessId: 'r-1',
  orderNumber: 'ORD-1',
  orderSource: 'pos',
  orderType: 'takeaway',
  status: 'active',
  paymentStatus: 'pending',
  balanceDue: 400,
  currency: 'INR',
  tableId: null,
  customerId: null,
  items: [
    line('i-sent', { kotPrintedAt: '2026-10-20T09:00:00.000Z' }),
    line('i-new'),
  ],
  pricing: { subtotal: 400, taxAmount: 0, discountAmount: 0, total: 400 },
  discountsApplied: [],
  timestamps: {},
  auditTrail: [],
  ...overrides,
});

/** A pricing block of one total, no tax or discount. */
export const pricingOf = (total: number) => ({
  subtotal: total,
  taxAmount: 0,
  discountAmount: 0,
  total,
});

/** An order of one 200 line (i-new), else as activeOrder. */
export const oneLineOrder = (overrides: Row = {}) =>
  activeOrder({
    items: [line('i-new')],
    pricing: pricingOf(200),
    ...overrides,
  });

export const paidCash = (amount: number) => ({
  id: `p-${amount}`,
  businessId: 'r-1',
  orderId: 'o-1',
  amount,
  method: 'cash',
  status: 'completed',
});

// c-1 needs the kitchen; m-water / m-cola are ready to serve.
export const MENU = {
  items: [
    {
      id: 'm-1',
      name: 'Dish',
      price: 100,
      isAvailable: true,
      categoryId: 'c-1',
    },
    {
      id: 'm-water',
      name: 'Water',
      price: 20,
      isAvailable: true,
      categoryId: 'c-1',
      requiresKitchen: false,
    },
    {
      id: 'm-cola',
      name: 'Cola',
      price: 40,
      isAvailable: true,
      categoryId: 'c-1',
      requiresKitchen: false,
    },
  ],
  categories: [{ id: 'c-1', name: 'Mains', requiresKitchen: true }],
  modifierGroups: [],
};

export const dish = (quantity = 1) => ({
  menuItemId: 'm-1',
  name: 'Dish',
  quantity,
  basePrice: 100,
});

export const cola = () => ({
  menuItemId: 'm-cola',
  name: 'Cola',
  quantity: 1,
  basePrice: 40,
});

export function setup(
  orders: Row[] = [activeOrder()],
  opts: { payments?: Row[]; settings?: Row } = {},
) {
  const db: FakeMoneyDb = createFakeMoneyDb({
    orders,
    payments: opts.payments ?? [],
    tables: [],
    restaurants: [
      {
        id: 'r-1',
        currency: 'INR',
        settings: opts.settings ?? {},
        timezone: 'Asia/Kolkata',
        enabledFeatures: [],
      },
    ],
  });
  db.client.outboxEvent = { create: jest.fn() };
  db.client.managerApproval = {
    findUnique: jest.fn().mockResolvedValue(null),
    updateMany: jest.fn().mockResolvedValue({ count: 0 }),
  };
  const inventory = {
    reconcile: jest
      .fn()
      .mockResolvedValue({ snapshotted: 0, posted: 0, stockStates: [] }),
    checkLines: jest.fn().mockResolvedValue({ overridden: [] }),
  };
  const gateway = {
    emitOrderUpdated: jest.fn(),
    emitOrderCreated: jest.fn(),
    emitItemStatusChanged: jest.fn(),
  };
  const events = { emit: jest.fn() };
  const service = orderServiceWithPacks(
    db.client,
    gateway as never,
    {
      checkOrderLimit: jest.fn().mockResolvedValue({ allowed: true }),
    } as never,
    {} as never,
    {} as never,
    { getSettings: jest.fn().mockResolvedValue({ enabled: false }) } as never,
    inventory as never,
    {
      getPricingMenu(
        this: { getMenu: (b: string) => unknown },
        b: string,
      ): unknown {
        return this.getMenu(b);
      },
      getMenu: jest.fn().mockResolvedValue(MENU),
    } as never,
    events as never,
    {} as never,
  );
  const order = (id = 'o-1') => db.orders.find((o) => o.id === id)!;
  const item = (id: string) => order().items.find((i: Row) => i.id === id);
  const statusEvents = () =>
    events.emit.mock.calls
      .filter((c) => c[0] === 'order.status_changed')
      .map((c) => [c[1].previousStatus, c[1].newStatus]);
  return {
    db,
    service,
    order,
    item,
    inventory,
    gateway,
    events,
    statusEvents,
  };
}

export type Harness = ReturnType<typeof setup>;

/** An OfflineContext as SyncService builds it (online: false = lenient). */
export const offlineCtx = (overrides: Row = {}) => ({
  commandId: 'cmd-1',
  kind: 'order.addItems',
  deviceId: 'd-1',
  seq: 1,
  hash: 'h',
  prevHash: 'p',
  capturedAt: new Date(),
  grantId: 'g-1',
  online: false,
  actor: { userId: 'u-staff', name: 'Sam', role: 'staff' },
  menuRevision: 1,
  fields: {} as Row,
  notes: {} as Row,
  flags: new Set<string>(),
  noop: false,
  commit: jest.fn().mockResolvedValue(undefined),
  ...overrides,
});

export type OfflineCtx = ReturnType<typeof offlineCtx>;

/** A void replayed from a device. */
export const voidCtx = (extra: Row = {}) =>
  offlineCtx({ kind: 'order.voidItem', ...extra });

export const voidDto = (extra: Row = {}) =>
  ({ reason: 'customer_changed_mind', ...extra }) as never;

/** A tax resolution with a fixed per-item rate (spied resolveTax). */
export const resolvedTax = (mode: 'flat' | 'regime') => ({
  context: { mode },
  regimeDefaultRate: 0,
  rateFor: () => ({ taxRate: 12, taxCode: '996331' }),
  priceInclusion: null,
});

/** The trail row the order wrote last. */
export const lastTrail = (t: Harness) => t.order().auditTrail.at(-1);

/** Silence the service's logger per test and restore every spy after it. */
export function quietLogs(): void {
  beforeEach(() => {
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
  });
  afterEach(() => jest.restoreAllMocks());
}
