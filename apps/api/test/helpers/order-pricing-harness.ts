/* eslint-disable @typescript-eslint/no-unsafe-argument, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-return -- the in-memory money db and jest mock args are untyped */
// CH-9: the fixtures and the OrderService the pricing characterisation
// specs (src/modules/order/order-pricing-*.characterization.spec.ts) run
// on: the in-memory money db, plus the coupon, approval and loyalty tables
// the pricing routes touch, with stubbed loyalty and coupon services.
// Each spec still declares its own jest.mock header (hoisted per file).
import { Logger } from '@nestjs/common';
import type { OrderService } from 'src/modules/order/order.service';
import { createFakeMoneyDb, type FakeMoneyDb } from './fake-money-db';
import { orderServiceWithPacks } from './order-packs';

export type Row = Record<string, any>;

export const FLAT = { mode: 'flat' };
export const STAFF = { role: 'staff', userId: 'u-staff' };
export const MANAGER = { role: 'manager', userId: 'u-mgr' };
export const UPDATED_AT = new Date('2026-10-01T00:00:00.000Z');

export const item = (id: string, totalPrice = 50, extra: Row = {}) => ({
  id,
  menuItemId: 'm-1',
  name: `Item ${id}`,
  quantity: 1,
  basePrice: totalPrice,
  totalPrice,
  taxRate: 0,
  status: 'pending',
  ...extra,
});

/** A ₹100 open order (two ₹50 lines), priced with a flat tax context. */
export const order = (overrides: Row = {}) => ({
  id: 'o-1',
  businessId: 'r-1',
  orderNumber: 'ORD-1',
  orderSource: 'pos',
  orderType: 'dine_in',
  status: 'active',
  paymentStatus: 'pending',
  balanceDue: 100,
  currency: 'INR',
  tableId: null,
  customerId: null,
  invoiceNumber: null,
  items: [item('i-1'), item('i-2')],
  pricing: {
    subtotal: 100,
    taxRate: 0,
    taxAmount: 0,
    discountAmount: 0,
    serviceCharge: 0,
    total: 100,
    taxContext: FLAT,
  },
  discountsApplied: [],
  timestamps: { placedAt: '2026-10-01T00:00:00.000Z' },
  createdAt: UPDATED_AT,
  updatedAt: UPDATED_AT,
  auditTrail: [],
  deletedAt: null,
  ...overrides,
});

/** flat ₹20 off, minimum ₹100. */
export const TERMS = {
  couponId: 'cp-1',
  code: 'SAVE20',
  type: 'flat',
  value: 20,
  maxDiscount: null,
  minOrderValue: 100,
};

export const RESTAURANT = {
  id: 'r-1',
  currency: 'AED',
  settings: {},
  address: { city: 'Pune' },
  type: 'restaurant',
  enabledFeatures: [],
  timezone: 'Asia/Kolkata',
};

const MENU = {
  items: [
    {
      id: 'm-1',
      name: 'Item',
      price: 50,
      isAvailable: true,
      categoryId: 'c-1',
    },
  ],
  categories: [],
  modifierGroups: [],
};

/** A discount approval issued by u-mgr to u-staff (BE-POS-03). */
export const approvalRow = (over: Row = {}) => ({
  id: 'ma-1',
  businessId: 'r-1',
  requestedByUserId: 'u-staff',
  approverUserId: 'u-mgr',
  approverMemberId: 'bu-mgr',
  action: 'discount',
  usedAt: null,
  expiresAt: new Date('2999-01-01T00:00:00.000Z'),
  discountType: 'percentage',
  discountValue: 30,
  orderId: null,
  maxAmount: null,
  ...over,
});

export interface Seed {
  orders?: Row[];
  payments?: Row[];
  restaurants?: Row[];
  approval?: Row | null;
  redemptions?: Row[];
}

/** A `where` field that is absent matches any row. */
function fieldMatches(where: Row, row: Row, key: string): boolean {
  return where[key] === undefined || row[key] === where[key];
}

function liveRedemption(where: Row, row: Row): boolean {
  if (row.businessId !== where.businessId) return false;
  if (!fieldMatches(where, row, 'orderId')) return false;
  if (!fieldMatches(where, row, 'id')) return false;
  return row.releasedAt == null;
}

/** Coupon uses: the real release / sync helpers write here. */
function fakeCouponTables(db: FakeMoneyDb, seed: Seed): Row[] {
  const redemptions: Row[] = (seed.redemptions ?? []).map((r) => ({ ...r }));
  const live = (where: Row) =>
    redemptions.filter((r) => liveRedemption(where, r));
  db.client.couponRedemption = {
    findMany: jest.fn(({ where }: any) =>
      Promise.resolve(live(where).map((r) => ({ ...r }))),
    ),
    updateMany: jest.fn(({ where, data }: any) => {
      const rows = live(where);
      rows.forEach((r) => Object.assign(r, data));
      return Promise.resolve({ count: rows.length });
    }),
  };
  db.client.coupon = {
    updateMany: jest.fn().mockResolvedValue({ count: 1 }),
  };
  return redemptions;
}

/** The manager approval table the real consume/find helpers read. */
function fakeApprovals(db: FakeMoneyDb, seed: Seed): Row[] {
  const approvals: Row[] = seed.approval ? [{ ...seed.approval }] : [];
  db.client.managerApproval = {
    findUnique: jest.fn(() => Promise.resolve(approvals[0] ?? null)),
    updateMany: jest.fn(({ data }: any) => {
      const row = approvals.find((a) => a.usedAt === null);
      if (!row) return Promise.resolve({ count: 0 });
      Object.assign(row, data);
      return Promise.resolve({ count: 1 });
    }),
  };
  return approvals;
}

function fakeOtherTables(db: FakeMoneyDb): void {
  db.client.loyaltyAccount = {
    findFirst: jest.fn().mockResolvedValue({ points: 500 }),
  };
  db.client.loyaltyTransaction = { count: jest.fn().mockResolvedValue(0) };
  db.client.customer = { findFirst: jest.fn().mockResolvedValue(null) };
  db.client.businessUser = { findMany: jest.fn().mockResolvedValue([]) };
  db.client.stockTransaction = {
    updateMany: jest.fn().mockResolvedValue({ count: 0 }),
  };
}

function loyaltyStub() {
  return {
    quoteRedemption: jest.fn().mockResolvedValue({
      balance: 500,
      maxPoints: 50,
      maxValue: 50,
    }),
    getProgram: jest.fn().mockResolvedValue({
      settings: { redemptionRate: 1, redemption: { maxPctOfBill: 50 } },
    }),
    assertRedemptionAllowed: jest.fn(),
    assertNotRedeemedToday: jest.fn().mockResolvedValue(undefined),
    releaseRedemptionTx: jest.fn((_tx: unknown, p: any) =>
      Promise.resolve(p.redemption.points),
    ),
    redeemForOrderTx: jest.fn(),
    earnOnCompletionTx: jest.fn().mockResolvedValue(undefined),
  };
}

function couponStub() {
  return {
    validateAndCompute: jest.fn((_b: string, code: string, ctx: any) =>
      Promise.resolve({
        coupon: {},
        terms: { ...TERMS, code },
        discountAmount: Math.min(20, ctx.subtotal),
        freeDelivery: false,
      }),
    ),
    recordRedemption: jest.fn().mockResolvedValue(TERMS),
  };
}

function gatewayStub() {
  return {
    emitOrderUpdated: jest.fn(),
    emitOrderCreated: jest.fn(),
    emitItemStatusChanged: jest.fn(),
  };
}

interface ServiceStubs {
  gateway: ReturnType<typeof gatewayStub>;
  loyalty: ReturnType<typeof loyaltyStub>;
  coupons: ReturnType<typeof couponStub>;
}

function buildService(db: FakeMoneyDb, stubs: ServiceStubs): OrderService {
  const tax = { getSettings: jest.fn().mockResolvedValue({ enabled: false }) };
  return orderServiceWithPacks(
    db.client,
    stubs.gateway as never,
    {
      checkOrderLimit: jest.fn().mockResolvedValue({ allowed: true }),
    } as never,
    {
      findByIdOrFail: jest.fn(),
      startSession: jest.fn(),
      endSession: jest.fn(),
      seatReservationForTable: jest.fn().mockResolvedValue(undefined),
    } as never,
    stubs.loyalty as never,
    tax as never,
    {
      reconcile: jest
        .fn()
        .mockResolvedValue({ snapshotted: 0, posted: 0, stockStates: [] }),
      checkLines: jest.fn().mockResolvedValue({ overridden: [] }),
    } as never,
    {
      getPricingMenu: jest.fn().mockResolvedValue(MENU),
      getMenu: jest.fn().mockResolvedValue(MENU),
    } as never,
    { emit: jest.fn() } as never,
    {} as never,
    stubs.coupons as never,
  );
}

export function setup(seed: Seed = {}) {
  const db: FakeMoneyDb = createFakeMoneyDb({
    orders: seed.orders ?? [order()],
    payments: seed.payments ?? [],
    restaurants: seed.restaurants ?? [RESTAURANT],
  });
  const redemptions = fakeCouponTables(db, seed);
  const approvals = fakeApprovals(db, seed);
  fakeOtherTables(db);
  const auditCreate = jest.spyOn(db.client.auditLog, 'create');
  const stubs = {
    gateway: gatewayStub(),
    loyalty: loyaltyStub(),
    coupons: couponStub(),
  };
  const service = buildService(db, stubs);
  const find = (id = 'o-1') => db.orders.find((o) => o.id === id);
  const reprice = (pricing: Row, items: Row[]) =>
    (service as any).repriceFrom(pricing, items) as Row;
  return {
    db,
    service,
    find,
    reprice,
    ...stubs,
    approvals,
    redemptions,
    auditCreate,
  };
}

/** A command replayed from a till (OFF-03a). */
export function offlineCtx(overrides: Row = {}) {
  return {
    commandId: 'cmd-1',
    deviceId: 'dev-1',
    online: false,
    capturedAt: new Date('2026-10-01T09:30:00.000Z'),
    actor: { userId: 'u-1', name: 'Asha', role: 'manager' },
    fields: {},
    flags: new Set<string>(),
    notes: {} as Record<string, unknown>,
    noop: false,
    commit: jest.fn().mockResolvedValue(undefined),
    ...overrides,
  };
}

export const quoteLine = (quantity = 2, extra: Row = {}) => ({
  menuItemId: 'm-1',
  name: 'Item',
  quantity,
  basePrice: 50,
  ...extra,
});

export const lastAudit = (o: Row) => o.auditTrail[o.auditTrail.length - 1];

/** Quiet loggers for each test; restored after. */
export function muteLoggers(): void {
  beforeEach(() => {
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
  });
  afterEach(() => jest.restoreAllMocks());
}
