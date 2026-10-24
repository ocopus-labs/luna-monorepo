// The plan's order quota (counted in the order transaction) has its own
// spec, src/lib/billing/order-quota.spec.ts; here it always has room.
jest.mock('src/lib/billing/order-quota', () => ({
  ...jest.requireActual('src/lib/billing/order-quota'),
  consumeOrderQuota: jest.fn().mockResolvedValue({ used: 1, limit: -1 }),
}));
/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-return, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-argument -- fake-db rows and jest mock args are untyped */
/**
 * Coupons and points on POS orders (customers phase B: BE-CUS-01/02/19/20/22/
 * 27/28). OrderService on the in-memory money db, with the real coupon
 * release helper writing to small in-memory coupon tables and a stateful
 * loyalty double (balance + ledger), so assertions are on resulting state:
 *
 *  - a coupon on create is redeemed INSIDE the order-creation transaction, as
 *    staff at the till; a refusal there rolls the order back;
 *  - a coupon and a manual discount never stack (COUPON_DISCOUNT_LOCKED);
 *  - every side effect a promotion created is given back in the transaction
 *    that undoes it (cancel, item removal below the minimum, points over the
 *    cap), and changing points nets out to exactly the new amount;
 *  - completion earns once.
 *
 * "Same transaction" is proven with a transaction id stamped on every write
 * (the fake's `$transaction` is wrapped to number each one).
 */
jest.mock('src/modules/inventory', () => ({
  // The pure flag reader the order service reads through the barrel.
  inventoryFlagsOf: jest.requireActual('src/modules/inventory/inventory-flags')
    .inventoryFlagsOf,
  RefundRestockService: class RefundRestockService {},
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
  generateOrderNumber: () => `ORD-${Math.random().toString(36).slice(2, 7)}`,
  PrintService: class PrintService {},
}));
jest.mock('src/lib/events', () => ({
  emitTableUpdated: jest.fn(),
  OrderCreatedEvent: class OrderCreatedEvent {},
  OrderCompletedEvent: class OrderCompletedEvent {},
  OrderStatusChangedEvent: class OrderStatusChangedEvent {},
}));

import { ConflictException, Logger } from '@nestjs/common';
import { OrderService } from './order.service';
import { CouponService } from 'src/modules/coupon/coupon.service';
import { createFakeMoneyDb } from '../../../test/helpers/fake-money-db';
import { orderServiceWithPacks } from '../../../test/helpers/order-packs';

const MANAGER = { role: 'manager' };
const FLAT = { taxContext: { mode: 'flat' } };
/** ₹1 a point, at most 50% of the (discounted) bill. */
const RATE = 1;
const MAX_PCT = 50;

const item = (id: string, totalPrice = 50) => ({
  id,
  menuItemId: 'm-1',
  name: `Item ${id}`,
  quantity: 1,
  basePrice: totalPrice,
  totalPrice,
  taxRate: 0,
  status: 'pending',
});

/** flat ₹20 off, minimum ₹100. */
const TERMS = {
  couponId: 'cp-1',
  code: 'SAVE20',
  type: 'flat',
  value: 20,
  maxDiscount: null,
  minOrderValue: 100,
};

/** A second code, for replacing one coupon with another. */
const TERMS2 = {
  couponId: 'cp-2',
  code: 'TEN',
  type: 'percent',
  value: 10,
  maxDiscount: null,
  minOrderValue: 0,
};
const CATALOG: Record<string, typeof TERMS | typeof TERMS2> = {
  SAVE20: TERMS,
  TEN: TERMS2,
};

const seedOrder = (overrides: Record<string, unknown> = {}) => ({
  id: 'o-1',
  businessId: 'r-1',
  orderNumber: 'ORD-1',
  status: 'active',
  paymentStatus: 'pending',
  balanceDue: 100,
  currency: 'INR',
  tableId: null,
  customerId: null,
  invoiceNumber: null,
  orderType: 'dine_in',
  items: [item('i-1'), item('i-2')],
  pricing: {
    subtotal: 100,
    taxRate: 0,
    taxAmount: 0,
    discountAmount: 0,
    serviceCharge: 0,
    total: 100,
    ...FLAT,
  },
  discountsApplied: [],
  timestamps: { placedAt: '2026-10-01T00:00:00.000Z' },
  auditTrail: [],
  updatedAt: new Date('2026-10-01T00:00:00.000Z'),
  ...overrides,
});

/** A ₹100 order with the SAVE20 coupon: 100 − 20 = 80, its use live. */
const couponOrder = (terms: Record<string, unknown> = TERMS, discount = 20) =>
  seedOrder({
    pricing: {
      subtotal: 100,
      taxRate: 0,
      taxAmount: 0,
      discountType: 'fixed',
      discountValue: discount,
      discountAmount: discount,
      serviceCharge: 0,
      total: 100 - discount,
      coupon: terms,
      ...FLAT,
    },
    discountsApplied: [
      {
        id: 'd-1',
        code: 'SAVE20',
        couponId: 'cp-1',
        type: 'fixed',
        value: discount,
        amount: discount,
        reason: 'coupon',
      },
    ],
    balanceDue: 100 - discount,
  });

const liveUse = (discountAmount = 20) => ({
  id: 'cr-1',
  businessId: 'r-1',
  couponId: 'cp-1',
  orderId: 'o-1',
  discountAmount,
  releasedAt: null,
  releaseReason: null,
});

/** Tiny Prisma `where` matcher for the coupon tables. */
function matches(row: any, where: Record<string, any> = {}): boolean {
  return Object.entries(where).every(([k, v]) => {
    if (v === undefined) return true;
    if (v === null) return row[k] == null;
    if (v && typeof v === 'object' && !(v instanceof Date)) {
      if ('gt' in v) return row[k] > v.gt;
      if ('in' in v) return v.in.includes(row[k]);
    }
    return row[k] === v;
  });
}

function setup(
  seed: {
    orders?: any[];
    redemptions?: any[];
    coupons?: any[];
    balance?: number;
    payments?: any[];
    /** Wire the real CouponService (on this db) instead of the stub. */
    realCoupons?: boolean;
  } = {},
) {
  const db = createFakeMoneyDb({
    orders: seed.orders ?? [seedOrder()],
    payments: seed.payments ?? [],
    restaurants: [
      {
        id: 'r-1',
        currency: 'INR',
        settings: {},
        enabledFeatures: ['coupons'],
      },
    ],
  });

  // Number every transaction; `txNow()` is the one a write happens in.
  let txSeq = 0;
  let current: number | null = null;
  const realTx = db.client.$transaction;
  db.client.$transaction = async (cb: any) => {
    const prev = current;
    current = ++txSeq;
    try {
      return await realTx(cb);
    } finally {
      current = prev;
    }
  };
  const txNow = () => current;
  const statusWrites: Array<{ tx: number | null; status: unknown }> = [];
  const realUpdateMany = db.client.order.updateMany;
  db.client.order.updateMany = (args: any) => {
    if (args.data?.status)
      statusWrites.push({ tx: txNow(), status: args.data.status });
    return realUpdateMany(args);
  };
  db.client.order.count = ({ where }: any) =>
    Promise.resolve(
      db.orders.filter(
        (o) =>
          o.businessId === where.businessId &&
          o.customerId === where.customerId,
      ).length,
    );

  // Coupon tables: the real releaseCouponsForOrderTx writes here.
  const redemptions: any[] = (seed.redemptions ?? []).map((r) => ({ ...r }));
  const couponRows: any[] = (seed.coupons ?? []).map((c) => ({ ...c }));
  const couponWrites: Array<{ tx: number | null; table: string; data: any }> =
    [];
  db.client.couponRedemption = {
    findMany: ({ where }: any) =>
      Promise.resolve(
        redemptions.filter((r) => matches(r, where)).map((r) => ({ ...r })),
      ),
    findFirst: ({ where }: any) =>
      Promise.resolve(redemptions.find((r) => matches(r, where)) ?? null),
    updateMany: ({ where, data }: any) => {
      const rows = redemptions.filter((r) => matches(r, where));
      rows.forEach((r) => Object.assign(r, data));
      couponWrites.push({ tx: txNow(), table: 'couponRedemption', data });
      return Promise.resolve({ count: rows.length });
    },
  };
  db.client.coupon = {
    findFirst: ({ where }: any) =>
      Promise.resolve(couponRows.find((c) => matches(c, where)) ?? null),
    updateMany: ({ where, data }: any) => {
      const rows = couponRows.filter((c) => matches(c, where));
      for (const c of rows) {
        const d = data.redemptionCount;
        if (d?.decrement) c.redemptionCount -= d.decrement;
        if (d?.increment) c.redemptionCount += d.increment;
      }
      couponWrites.push({ tx: txNow(), table: 'coupon', data });
      return Promise.resolve({ count: rows.length });
    },
  };

  // Stateful loyalty double: a balance and a per-order ledger.
  const account = { points: seed.balance ?? 1000 };
  const ledger: Array<{
    orderId: string;
    type: string;
    points: number;
    seq: number;
    tx: number | null;
    businessId: string;
  }> = [];
  db.client.loyaltyTransaction = {
    count: ({ where }: any) =>
      Promise.resolve(
        ledger.filter(
          (l) =>
            l.businessId === where.businessId &&
            l.orderId === where.orderId &&
            l.type === where.type,
        ).length,
      ),
  };
  db.client.loyaltyAccount = {
    findFirst: () => Promise.resolve({ points: account.points }),
  };
  const loyalty = {
    getProgram: jest.fn().mockResolvedValue({
      settings: { redemptionRate: RATE, redemption: { maxPctOfBill: MAX_PCT } },
    }),
    assertRedemptionAllowed: jest.fn(),
    assertNotRedeemedToday: jest.fn().mockResolvedValue(undefined),
    earnOnCompletionTx: jest.fn(() => {
      ledger.push({
        orderId: 'o-1',
        type: 'earn',
        points: 0,
        seq: 0,
        tx: txNow(),
        businessId: 'r-1',
      });
      return Promise.resolve();
    }),
    redeemForOrderTx: jest.fn((_tx: unknown, p: any) => {
      account.points -= p.points;
      ledger.push({
        orderId: p.orderId,
        type: 'redeem',
        points: -p.points,
        seq: p.seq,
        tx: txNow(),
        businessId: p.businessId,
      });
      return Promise.resolve({
        customerId: p.customerId,
        points: p.points,
        value: p.points * RATE,
        rate: RATE,
        maxPctOfBill: MAX_PCT,
        seq: p.seq,
      });
    }),
    releaseRedemptionTx: jest.fn((_tx: unknown, p: any) => {
      account.points += p.redemption.points;
      ledger.push({
        orderId: p.orderId,
        type: 'release',
        points: p.redemption.points,
        seq: p.redemption.seq,
        tx: txNow(),
        businessId: p.businessId,
      });
      return Promise.resolve(p.redemption.points);
    }),
  };

  // The coupon service: validation is a stub; the redemption records what it
  // saw (transaction, whether the order row exists yet) and writes the use.
  const redeemSeen: Array<{ tx: number | null; orderExists: boolean }> = [];
  const couponService = {
    validateAndCompute: jest.fn((_b: string, code: string, ctx: any) => {
      const terms = CATALOG[code.trim().toUpperCase()] ?? TERMS;
      const discountAmount =
        terms.type === 'percent'
          ? Math.round(ctx.subtotal * terms.value) / 100
          : Math.min(terms.value, ctx.subtotal);
      return Promise.resolve({
        coupon: {},
        terms,
        discountAmount,
        freeDelivery: false,
      });
    }),
    recordRedemption: jest.fn((_tx: unknown, input: any) => {
      redeemSeen.push({
        tx: txNow(),
        orderExists: db.orders.some((o) => o.id === input.orderId),
      });
      redemptions.push({
        id: `cr-${redemptions.length + 1}`,
        businessId: input.businessId,
        couponId: input.couponId,
        orderId: input.orderId,
        discountAmount: input.discountAmount,
        releasedAt: null,
      });
      // The counter moves as the real one does: +1 per recorded use.
      const row = couponRows.find((c) => c.id === input.couponId);
      if (row) row.redemptionCount += 1;
      return Promise.resolve(TERMS);
    }),
  };

  db.client.order.create = ({ data }: any) => {
    const row = {
      id: `o-new-${db.orders.length + 1}`,
      createdAt: new Date(),
      updatedAt: new Date(),
      deletedAt: null,
      ...data,
    };
    db.orders.push(row);
    return Promise.resolve(row);
  };
  db.client.table.findFirst = () => Promise.resolve(null);
  db.client.customer = {
    findFirst: jest.fn(({ where }: any) =>
      Promise.resolve(
        where.id === 'cust-1' && where.businessId === 'r-1'
          ? { id: 'cust-1' }
          : null,
      ),
    ),
  };
  db.client.catalogHead = { findFirst: jest.fn().mockResolvedValue(null) };
  db.client.orderItem = { createMany: jest.fn() };
  db.client.outboxEvent = { create: jest.fn() };
  db.client.businessUser = { findMany: jest.fn().mockResolvedValue([]) };
  db.client.stockTransaction = {
    updateMany: jest.fn().mockResolvedValue({ count: 0 }),
  };

  const menu = {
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
  const inventory = {
    reconcile: jest
      .fn()
      .mockResolvedValue({ snapshotted: 0, posted: 0, stockStates: [] }),
    checkLines: jest.fn().mockResolvedValue({ overridden: [] }),
  };
  const service = orderServiceWithPacks(
    db.client,
    {
      emitOrderUpdated: jest.fn(),
      emitOrderCreated: jest.fn(),
      emitItemStatusChanged: jest.fn(),
    } as never,
    {
      checkOrderLimit: jest.fn().mockResolvedValue({ allowed: true }),
    } as never,
    {
      findByIdOrFail: jest.fn(),
      startSession: jest.fn(),
      endSession: jest.fn(),
      seatReservationForTable: jest.fn().mockResolvedValue(undefined),
    } as never,
    loyalty as never,
    { getSettings: jest.fn().mockResolvedValue({ enabled: false }) } as never,
    inventory as never,
    {
      getPricingMenu(
        this: { getMenu: (b: string) => unknown },
        b: string,
      ): unknown {
        return this.getMenu(b);
      },
      getMenu: jest.fn().mockResolvedValue(menu),
    } as never,
    { emit: jest.fn() } as never,
    {} as never,
    (seed.realCoupons ? new CouponService(db.client) : couponService) as never,
  );
  const order = (id = 'o-1') => db.orders.find((o) => o.id === id);
  return {
    db,
    service,
    order,
    loyalty,
    couponService,
    redemptions,
    couponRows,
    couponWrites,
    redeemSeen,
    statusWrites,
    ledger,
    account,
  };
}

const codeOf = (code: string) => ({
  response: expect.objectContaining({ code }),
});

beforeEach(() => {
  jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
  jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
  jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
});
afterEach(() => jest.restoreAllMocks());

describe('POS create with a coupon (BE-CUS-27)', () => {
  const dto = (extra: Record<string, unknown> = {}) =>
    ({
      orderType: 'dine_in',
      items: [{ menuItemId: 'm-1', name: 'Item', quantity: 2, basePrice: 50 }],
      ...extra,
    }) as never;

  it('prices the coupon server-side and redeems it inside the create transaction, as staff at the till', async () => {
    const { service, db, couponService, redeemSeen } = setup({ orders: [] });
    const res = await service.createOrder(
      'r-1',
      'u-1',
      'Staff',
      // A client-sent total is ignored: only the code is taken.
      dto({ couponCode: 'save20', total: 1 }),
      { actorRole: 'staff' },
    );

    const created = db.orders[0];
    // 2 × ₹50 = ₹100, ₹20 off, no tax/service charge configured.
    expect(created.pricing).toMatchObject({
      subtotal: 100,
      discountAmount: 20,
      total: 80,
      coupon: TERMS,
    });
    expect(created.balanceDue).toBe(80);
    expect(created.discountsApplied).toEqual([
      expect.objectContaining({
        couponId: 'cp-1',
        code: 'SAVE20',
        amount: 20,
        reason: 'coupon',
      }),
    ]);
    expect(couponService.validateAndCompute).toHaveBeenCalledWith(
      'r-1',
      'save20',
      expect.objectContaining({
        subtotal: 100,
        channel: 'pos',
        audience: 'staff',
      }),
    );
    expect(couponService.recordRedemption).toHaveBeenCalledTimes(1);
    expect(couponService.recordRedemption).toHaveBeenCalledWith(
      expect.anything(),
      {
        couponId: 'cp-1',
        businessId: 'r-1',
        customerId: null,
        orderId: res.order.id,
        discountAmount: 20,
        channel: 'pos',
        audience: 'staff',
      },
    );
    // In a transaction, after the order row was written in it.
    expect(redeemSeen).toEqual([{ tx: expect.any(Number), orderExists: true }]);
  });

  it('a refused redemption rolls the order back', async () => {
    const { service, db, couponService } = setup({ orders: [] });
    couponService.recordRedemption.mockRejectedValueOnce(
      new ConflictException({ code: 'COUPON_LIMIT_REACHED' }),
    );
    await expect(
      service.createOrder(
        'r-1',
        'u-1',
        'Staff',
        dto({ couponCode: 'SAVE20' }),
        { actorRole: 'staff' },
      ),
    ).rejects.toMatchObject(codeOf('COUPON_LIMIT_REACHED'));
    expect(db.orders).toHaveLength(0);
  });

  it('a coupon plus a manual discount is 409 COUPON_DISCOUNT_LOCKED and creates nothing', async () => {
    const { service, db, couponService } = setup({ orders: [] });
    await expect(
      service.createOrder(
        'r-1',
        'u-1',
        'Staff',
        dto({ couponCode: 'SAVE20', discount: { type: 'fixed', value: 5 } }),
        { actorRole: 'manager' },
      ),
    ).rejects.toMatchObject({
      status: 409,
      ...codeOf('COUPON_DISCOUNT_LOCKED'),
    });
    expect(couponService.validateAndCompute).not.toHaveBeenCalled();
    expect(couponService.recordRedemption).not.toHaveBeenCalled();
    expect(db.orders).toHaveLength(0);
  });

  it('points on create are spent inside the create transaction, after the coupon', async () => {
    const { service, db, loyalty, ledger, redeemSeen } = setup({ orders: [] });
    await service.createOrder(
      'r-1',
      'u-1',
      'Staff',
      dto({
        couponCode: 'SAVE20',
        customerId: 'cust-1',
        loyaltyRedemption: { points: 30 },
      }),
      { actorRole: 'staff' },
    );
    const created = db.orders[0];
    // 100 − 20 coupon = 80; 30 points at ₹1 = ₹30 → 50.
    expect(created.pricing).toMatchObject({
      subtotal: 100,
      discountAmount: 20,
      pointsDiscount: 30,
      total: 50,
      loyaltyRedemption: expect.objectContaining({
        points: 30,
        value: 30,
        seq: 1,
      }),
    });
    expect(loyalty.redeemForOrderTx).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        orderId: created.id,
        customerId: 'cust-1',
        points: 30,
        discountedSubtotal: 80,
        seq: 1,
      }),
    );
    // Same transaction as the coupon use.
    expect(ledger).toEqual([
      expect.objectContaining({ type: 'redeem', tx: redeemSeen[0].tx }),
    ]);
  });
});

describe('a coupon and a manual discount never stack (BE-CUS-22)', () => {
  it('applyDiscount on a coupon order is 409 COUPON_DISCOUNT_LOCKED and changes nothing', async () => {
    const { service, order, redemptions } = setup({
      orders: [couponOrder()],
      redemptions: [liveUse()],
    });
    await expect(
      service.applyDiscount(
        'r-1',
        'o-1',
        'u-1',
        { type: 'fixed', value: 5 } as never,
        MANAGER,
      ),
    ).rejects.toMatchObject({
      status: 409,
      ...codeOf('COUPON_DISCOUNT_LOCKED'),
    });
    expect(order().pricing).toMatchObject({
      discountAmount: 20,
      total: 80,
      coupon: TERMS,
    });
    expect(redemptions[0].releasedAt).toBeNull();
  });

  it('an online coupon order (a coupon line, no stored terms) is locked too', async () => {
    const { service } = setup({
      orders: [
        seedOrder({
          pricing: {
            subtotal: 100,
            taxRate: 0,
            taxAmount: 0,
            discountAmount: 20,
            serviceCharge: 0,
            total: 80,
            ...FLAT,
          },
          discountsApplied: [
            {
              id: 'd-1',
              couponId: 'cp-1',
              type: 'fixed',
              value: 20,
              amount: 20,
            },
          ],
        }),
      ],
    });
    await expect(
      service.applyDiscount(
        'r-1',
        'o-1',
        'u-1',
        { type: 'fixed', value: 5 } as never,
        MANAGER,
      ),
    ).rejects.toMatchObject(codeOf('COUPON_DISCOUNT_LOCKED'));
  });
});

describe('cancel gives every promotion back, in the cancelling transaction (BE-CUS-20)', () => {
  const lr = {
    customerId: 'cust-1',
    points: 20,
    value: 20,
    rate: RATE,
    maxPctOfBill: MAX_PCT,
    seq: 1,
  };

  it('releases the coupon use (order_cancelled) and the redeemed points with the status write', async () => {
    const o = couponOrder();
    (o.pricing as any).loyaltyRedemption = lr;
    const {
      service,
      order,
      redemptions,
      couponRows,
      couponWrites,
      statusWrites,
      loyalty,
      ledger,
    } = setup({
      orders: [{ ...o, customerId: 'cust-1' }],
      redemptions: [liveUse()],
      coupons: [{ id: 'cp-1', businessId: 'r-1', redemptionCount: 1 }],
    });

    await service.updateOrderStatus(
      'r-1',
      'o-1',
      'u-1',
      { status: 'cancelled' } as never,
      MANAGER,
    );

    expect(order().status).toBe('cancelled');
    // The row is kept, marked released; the counter moved once.
    expect(redemptions).toHaveLength(1);
    expect(redemptions[0]).toMatchObject({
      releaseReason: 'order_cancelled',
      releasedAt: expect.any(Date),
    });
    expect(couponRows[0].redemptionCount).toBe(0);
    expect(loyalty.releaseRedemptionTx).toHaveBeenCalledTimes(1);
    expect(loyalty.releaseRedemptionTx).toHaveBeenCalledWith(
      expect.anything(),
      {
        businessId: 'r-1',
        orderId: 'o-1',
        redemption: lr,
        reason: 'order cancelled',
        userId: 'u-1',
      },
    );
    // One transaction for the status write, the coupon release and the points.
    const tx = statusWrites.find((w) => w.status === 'cancelled')?.tx;
    expect(tx).toEqual(expect.any(Number));
    expect(couponWrites.map((w) => w.tx)).toEqual([tx, tx]);
    expect(ledger.map((l) => l.tx)).toEqual([tx]);
  });

  it('a second cancel is refused and releases nothing again', async () => {
    const { service, couponRows, loyalty } = setup({
      orders: [couponOrder()],
      redemptions: [liveUse()],
      coupons: [{ id: 'cp-1', businessId: 'r-1', redemptionCount: 1 }],
    });
    await service.updateOrderStatus(
      'r-1',
      'o-1',
      'u-1',
      { status: 'cancelled' } as never,
      MANAGER,
    );
    await expect(
      service.updateOrderStatus(
        'r-1',
        'o-1',
        'u-1',
        { status: 'cancelled' } as never,
        MANAGER,
      ),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(couponRows[0].redemptionCount).toBe(0);
    expect(loyalty.releaseRedemptionTx).not.toHaveBeenCalled();
  });
});

describe('re-pricing settles promotions in the same transaction (BE-CUS-28, D6)', () => {
  it('an item removal that takes a coupon order below its minimum drops the coupon and releases it (removed)', async () => {
    const {
      service,
      order,
      redemptions,
      couponRows,
      couponWrites,
      statusWrites,
    } = setup({
      orders: [couponOrder()],
      redemptions: [liveUse()],
      coupons: [{ id: 'cp-1', businessId: 'r-1', redemptionCount: 1 }],
    });

    await service.removeItemFromOrder('r-1', 'o-1', 'u-1', 'i-2');

    // ₹50 left is below the ₹100 minimum: no coupon, no discount.
    expect(order().pricing.coupon).toBeUndefined();
    expect(order().pricing).toMatchObject({
      subtotal: 50,
      discountAmount: 0,
      total: 50,
    });
    expect(order().balanceDue).toBe(50);
    expect(redemptions[0]).toMatchObject({
      releaseReason: 'removed',
      releasedAt: expect.any(Date),
    });
    expect(couponRows[0].redemptionCount).toBe(0);
    // The receipt line goes with the coupon, in the same write.
    expect(order().discountsApplied).toEqual([]);
    expect(order().auditTrail).toContainEqual(
      expect.objectContaining({
        action: 'order.coupon_dropped',
        details: expect.objectContaining({
          code: 'SAVE20',
          reason: 'COUPON_MIN_ORDER_NOT_MET',
        }),
      }),
    );
    // Released in a transaction (the order edit's): no write happened outside one.
    expect(couponWrites.every((w) => w.tx !== null)).toBe(true);
    expect(statusWrites).toEqual([]);
  });

  it('a percentage coupon that still qualifies is re-priced and its recorded amount follows', async () => {
    const pct = { ...TERMS, type: 'percent', value: 10, minOrderValue: 0 };
    const { service, order, redemptions, couponRows } = setup({
      orders: [couponOrder(pct, 10)],
      redemptions: [liveUse(10)],
      coupons: [{ id: 'cp-1', businessId: 'r-1', redemptionCount: 1 }],
    });

    await service.removeItemFromOrder('r-1', 'o-1', 'u-1', 'i-2');

    // 10% of ₹50, not the old ₹10.
    expect(order().pricing).toMatchObject({
      subtotal: 50,
      discountAmount: 5,
      total: 45,
      coupon: pct,
    });
    expect(redemptions[0]).toMatchObject({
      discountAmount: 5,
      releasedAt: null,
    });
    expect(couponRows[0].redemptionCount).toBe(1);
    // The receipt line follows the new amount.
    expect(order().discountsApplied).toEqual([
      expect.objectContaining({ couponId: 'cp-1', value: 5, amount: 5 }),
    ]);
  });

  it('points over the cap after an item removal are dropped from the bill and given back', async () => {
    const lr = {
      customerId: 'cust-1',
      points: 500,
      value: 500,
      rate: RATE,
      maxPctOfBill: MAX_PCT,
      seq: 1,
    };
    const { service, order, loyalty, account } = setup({
      balance: 500,
      orders: [
        seedOrder({
          customerId: 'cust-1',
          items: [item('i-1', 500), item('i-2', 500)],
          pricing: {
            subtotal: 1000,
            taxRate: 0,
            taxAmount: 0,
            discountAmount: 0,
            pointsDiscount: 500,
            serviceCharge: 0,
            total: 500,
            loyaltyRedemption: lr,
            ...FLAT,
          },
          balanceDue: 500,
        }),
      ],
    });

    await service.removeItemFromOrder('r-1', 'o-1', 'u-1', 'i-2');

    // ₹500 left; 50% cap = ₹250 = 250 points < 500: the points come off.
    expect(order().pricing.loyaltyRedemption).toBeUndefined();
    expect(order().pricing).toMatchObject({ subtotal: 500, total: 500 });
    expect(loyalty.releaseRedemptionTx).toHaveBeenCalledTimes(1);
    expect(loyalty.releaseRedemptionTx).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        orderId: 'o-1',
        redemption: lr,
        reason: 'bill changed, points over the cap',
      }),
    );
    expect(account.points).toBe(1000);
    expect(order().auditTrail).toContainEqual(
      expect.objectContaining({ action: 'order.points_dropped' }),
    );
  });
});

describe('setLoyaltyRedemption (BE-CUS-01/02)', () => {
  const pointsOrder = (overrides: Record<string, unknown> = {}) =>
    seedOrder({
      customerId: 'cust-1',
      items: [item('i-1', 500), item('i-2', 500)],
      pricing: {
        subtotal: 1000,
        taxRate: 0,
        taxAmount: 0,
        discountAmount: 0,
        serviceCharge: 0,
        total: 1000,
        ...FLAT,
      },
      balanceDue: 1000,
      ...overrides,
    });

  it('300 then 500: gives back 300, spends 500 as seq 2, nets −500, and prices the bill at 500', async () => {
    const { service, order, ledger, account, loyalty } = setup({
      orders: [pointsOrder()],
    });

    await service.setLoyaltyRedemption('r-1', 'o-1', 'u-1', {
      points: 300,
    });
    expect(order().pricing).toMatchObject({ pointsDiscount: 300, total: 700 });

    await service.setLoyaltyRedemption('r-1', 'o-1', 'u-1', {
      points: 500,
    });

    expect(
      ledger.map(({ type, points, seq }) => ({ type, points, seq })),
    ).toEqual([
      { type: 'redeem', points: -300, seq: 1 },
      { type: 'release', points: 300, seq: 1 },
      { type: 'redeem', points: -500, seq: 2 },
    ]);
    expect(ledger.reduce((s, l) => s + l.points, 0)).toBe(-500);
    expect(account.points).toBe(500);
    // The release and the new spend share one transaction.
    expect(ledger[1].tx).toBe(ledger[2].tx);
    expect(ledger[0].tx).not.toBe(ledger[1].tx);
    expect(loyalty.releaseRedemptionTx).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        reason: 'redemption changed',
        redemption: expect.objectContaining({ points: 300, seq: 1 }),
      }),
    );
    expect(order().pricing).toMatchObject({
      pointsDiscount: 500,
      total: 500,
      loyaltyRedemption: expect.objectContaining({
        points: 500,
        value: 500,
        seq: 2,
      }),
    });
    expect(order().balanceDue).toBe(500);
  });

  it('the same points again is a no-op', async () => {
    const { service, order, ledger, loyalty } = setup({
      orders: [pointsOrder()],
    });
    await service.setLoyaltyRedemption('r-1', 'o-1', 'u-1', {
      points: 300,
    });
    const before = structuredClone(order().pricing);
    loyalty.redeemForOrderTx.mockClear();

    await service.setLoyaltyRedemption('r-1', 'o-1', 'u-1', {
      points: 300,
    });

    expect(ledger).toHaveLength(1);
    expect(loyalty.redeemForOrderTx).not.toHaveBeenCalled();
    expect(loyalty.releaseRedemptionTx).not.toHaveBeenCalled();
    expect(order().pricing).toEqual(before);
  });

  it('points 0 removes the redemption and gives it all back', async () => {
    const { service, order, ledger, account } = setup({
      orders: [pointsOrder()],
    });
    await service.setLoyaltyRedemption('r-1', 'o-1', 'u-1', {
      points: 300,
    });
    await service.setLoyaltyRedemption('r-1', 'o-1', 'u-1', {
      points: 0,
    });
    expect(ledger.reduce((s, l) => s + l.points, 0)).toBe(0);
    expect(account.points).toBe(1000);
    expect(order().pricing.loyaltyRedemption).toBeUndefined();
    expect(order().pricing.total).toBe(1000);
  });

  it('a paid order is 409 LOYALTY_REDEMPTION_LOCKED and spends nothing', async () => {
    const { service, ledger } = setup({
      orders: [pointsOrder({ paymentStatus: 'paid', balanceDue: 0 })],
    });
    await expect(
      service.setLoyaltyRedemption('r-1', 'o-1', 'u-1', {
        points: 300,
      }),
    ).rejects.toMatchObject({
      status: 409,
      ...codeOf('LOYALTY_REDEMPTION_LOCKED'),
    });
    expect(ledger).toHaveLength(0);
  });

  it('a stale screen (expectedUpdatedAt) is 409 ORDER_CHANGED', async () => {
    const { service, ledger } = setup({ orders: [pointsOrder()] });
    await expect(
      service.setLoyaltyRedemption('r-1', 'o-1', 'u-1', {
        points: 300,
        expectedUpdatedAt: '2020-01-01T00:00:00.000Z',
      }),
    ).rejects.toMatchObject(codeOf('ORDER_CHANGED'));
    expect(ledger).toHaveLength(0);
  });

  it('points without a customer attached are LOYALTY_CUSTOMER_REQUIRED', async () => {
    const { service, ledger } = setup({
      orders: [pointsOrder({ customerId: null })],
    });
    await expect(
      service.setLoyaltyRedemption('r-1', 'o-1', 'u-1', {
        points: 300,
      }),
    ).rejects.toMatchObject(codeOf('LOYALTY_CUSTOMER_REQUIRED'));
    expect(ledger).toHaveLength(0);
  });
});

describe('completion earns once, in the completing transaction (BE-CUS-19)', () => {
  it('calls earnOnCompletionTx once with the order, and a second completion never reaches it', async () => {
    const { service, loyalty, ledger, statusWrites } = setup({
      orders: [seedOrder({ customerId: 'cust-1' })],
    });
    // Unpaid: a manager closes it on purpose (QA P0-1).
    await service.updateOrderStatus(
      'r-1',
      'o-1',
      'u-1',
      { status: 'completed', closeUnpaid: true } as never,
      { role: 'manager' },
    );
    await expect(
      service.updateOrderStatus(
        'r-1',
        'o-1',
        'u-2',
        { status: 'completed', closeUnpaid: true } as never,
        { role: 'manager' },
      ),
    ).rejects.toBeInstanceOf(ConflictException);

    expect(loyalty.earnOnCompletionTx).toHaveBeenCalledTimes(1);
    expect(loyalty.earnOnCompletionTx).toHaveBeenCalledWith(
      expect.anything(),
      'r-1',
      expect.objectContaining({
        id: 'o-1',
        customerId: 'cust-1',
        status: 'completed',
        orderNumber: 'ORD-1',
      }),
    );
    expect(ledger[0].tx).toBe(
      statusWrites.find((w) => w.status === 'completed')?.tx,
    );
  });

  it('a walk-in (no customer) earns nothing', async () => {
    const { service, loyalty } = setup();
    await service.updateOrderStatus('r-1', 'o-1', 'u-1', {
      status: 'completed',
    } as never);
    expect(loyalty.earnOnCompletionTx).not.toHaveBeenCalled();
  });
});

describe('after a coupon drops, the order is a plain order again (review fix)', () => {
  it('a manual discount can be applied once the coupon fell off (no COUPON_DISCOUNT_LOCKED)', async () => {
    const { service, order } = setup({
      orders: [couponOrder()],
      redemptions: [liveUse()],
      coupons: [{ id: 'cp-1', businessId: 'r-1', redemptionCount: 1 }],
    });
    await service.removeItemFromOrder('r-1', 'o-1', 'u-1', 'i-2');

    await service.applyDiscount(
      'r-1',
      'o-1',
      'u-1',
      { type: 'fixed', value: 5 },
      MANAGER,
    );

    // ₹50 − ₹5.
    expect(order().pricing).toMatchObject({
      subtotal: 50,
      discountType: 'fixed',
      discountAmount: 5,
      total: 45,
    });
    expect(order().pricing.coupon).toBeUndefined();
    expect(order().discountsApplied).toEqual([
      expect.objectContaining({ type: 'fixed', value: 5, amount: 5 }),
    ]);
  });

  it('STAFF above the discount cap on a coupon order hears COUPON_DISCOUNT_LOCKED, not the cap', async () => {
    const { service, order } = setup({
      orders: [couponOrder()],
      redemptions: [liveUse()],
    });
    await expect(
      service.applyDiscount(
        'r-1',
        'o-1',
        'u-1',
        { type: 'percentage', value: 50 },
        { role: 'staff' },
      ),
    ).rejects.toMatchObject({
      status: 409,
      ...codeOf('COUPON_DISCOUNT_LOCKED'),
    });
    expect(order().pricing).toMatchObject({ discountAmount: 20, total: 80 });
  });
});

describe('POS create with a free-delivery code (real CouponService)', () => {
  it.each(['dine_in', 'takeaway'])(
    'is refused with 422 COUPON_CHANNEL_UNAVAILABLE on a %s order, and nothing is written',
    async (orderType) => {
      const { service, db, redemptions, couponRows } = setup({
        orders: [],
        realCoupons: true,
        coupons: [
          {
            id: 'cp-fd',
            businessId: 'r-1',
            code: 'FREEDEL',
            discountType: 'free_delivery',
            discountValue: 0,
            maxDiscount: null,
            minOrderValue: 0,
            firstOrderOnly: false,
            perCustomerLimit: null,
            totalRedemptionLimit: null,
            redemptionCount: 0,
            validFrom: null,
            validUntil: null,
            active: true,
            archivedAt: null,
            requiresCustomer: false,
            channels: ['pos', 'qr', 'online'],
          },
        ],
      });
      await expect(
        service.createOrder(
          'r-1',
          'u-1',
          'Staff',
          {
            orderType,
            items: [
              { menuItemId: 'm-1', name: 'Item', quantity: 2, basePrice: 50 },
            ],
            couponCode: 'freedel',
          } as never,
          { actorRole: 'manager' },
        ),
      ).rejects.toMatchObject({
        status: 422,
        ...codeOf('COUPON_CHANNEL_UNAVAILABLE'),
      });
      expect(db.orders).toHaveLength(0);
      expect(redemptions).toHaveLength(0);
      expect(couponRows[0].redemptionCount).toBe(0);
    },
  );
});

describe('setOrderCoupon (BE-CUS-27)', () => {
  const COUNTERS = () => [
    { id: 'cp-1', businessId: 'r-1', redemptionCount: 1 },
    { id: 'cp-2', businessId: 'r-1', redemptionCount: 0 },
  ];
  const liveCount = (rows: any[]) => rows.filter((r) => !r.releasedAt).length;

  it('applies a code: priced from its terms, redeemed in the order transaction as staff', async () => {
    const { service, order, couponService, redeemSeen, couponRows } = setup({
      coupons: COUNTERS().map((c) => ({ ...c, redemptionCount: 0 })),
    });

    await service.setOrderCoupon('r-1', 'o-1', 'u-1', { code: 'save20' });

    expect(couponService.validateAndCompute).toHaveBeenCalledWith(
      'r-1',
      'SAVE20',
      expect.objectContaining({
        subtotal: 100,
        channel: 'pos',
        audience: 'staff',
      }),
    );
    expect(couponService.recordRedemption).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        couponId: 'cp-1',
        orderId: 'o-1',
        discountAmount: 20,
        channel: 'pos',
        audience: 'staff',
      }),
    );
    expect(redeemSeen[0].tx).toEqual(expect.any(Number));
    expect(order().pricing).toMatchObject({
      subtotal: 100,
      discountAmount: 20,
      total: 80,
      coupon: TERMS,
    });
    expect(order().balanceDue).toBe(80);
    expect(order().discountsApplied).toEqual([
      expect.objectContaining({ couponId: 'cp-1', amount: 20 }),
    ]);
    expect(couponRows[0].redemptionCount).toBe(1);
  });

  it("replaces a coupon: the old use is released ('removed'), the new one recorded, live uses +0", async () => {
    const { service, order, redemptions, couponRows } = setup({
      orders: [couponOrder()],
      redemptions: [liveUse()],
      coupons: COUNTERS(),
    });
    const liveBefore = liveCount(redemptions);
    const countBefore = couponRows.reduce((s, c) => s + c.redemptionCount, 0);

    await service.setOrderCoupon('r-1', 'o-1', 'u-1', { code: 'TEN' });

    expect(redemptions[0]).toMatchObject({
      couponId: 'cp-1',
      releaseReason: 'removed',
      releasedAt: expect.any(Date),
    });
    expect(redemptions[1]).toMatchObject({
      couponId: 'cp-2',
      orderId: 'o-1',
      discountAmount: 10,
      releasedAt: null,
    });
    expect(liveCount(redemptions)).toBe(liveBefore);
    expect(couponRows.map((c) => c.redemptionCount)).toEqual([0, 1]);
    expect(couponRows.reduce((s, c) => s + c.redemptionCount, 0)).toBe(
      countBefore,
    );
    // 10% of ₹100, and only the new coupon line on the receipt.
    expect(order().pricing).toMatchObject({
      discountAmount: 10,
      total: 90,
      coupon: TERMS2,
    });
    expect(order().discountsApplied).toEqual([
      expect.objectContaining({ couponId: 'cp-2', amount: 10 }),
    ]);
  });

  it('removes a coupon (code null): released, full price, no coupon line', async () => {
    const { service, order, redemptions, couponRows, couponService } = setup({
      orders: [couponOrder()],
      redemptions: [liveUse()],
      coupons: COUNTERS(),
    });

    await service.setOrderCoupon('r-1', 'o-1', 'u-1', { code: null });

    expect(redemptions[0]).toMatchObject({ releaseReason: 'removed' });
    expect(couponRows[0].redemptionCount).toBe(0);
    expect(couponService.recordRedemption).not.toHaveBeenCalled();
    expect(order().pricing.coupon).toBeUndefined();
    expect(order().pricing).toMatchObject({ discountAmount: 0, total: 100 });
    expect(order().discountsApplied).toEqual([]);
  });

  it('the same code again is a no-op', async () => {
    const { service, order, redemptions, couponRows, couponService } = setup({
      orders: [couponOrder()],
      redemptions: [liveUse()],
      coupons: COUNTERS(),
    });
    const before = structuredClone(order().pricing);

    await service.setOrderCoupon('r-1', 'o-1', 'u-1', { code: ' save20 ' });

    expect(couponService.validateAndCompute).not.toHaveBeenCalled();
    expect(couponService.recordRedemption).not.toHaveBeenCalled();
    expect(redemptions[0].releasedAt).toBeNull();
    expect(couponRows[0].redemptionCount).toBe(1);
    expect(order().pricing).toEqual(before);
  });

  it('a manual discount on the order is 409 COUPON_DISCOUNT_LOCKED', async () => {
    const { service, order, couponService } = setup({
      orders: [
        seedOrder({
          pricing: {
            subtotal: 100,
            taxRate: 0,
            taxAmount: 0,
            discountType: 'fixed',
            discountValue: 10,
            discountAmount: 10,
            serviceCharge: 0,
            total: 90,
            ...FLAT,
          },
        }),
      ],
    });
    await expect(
      service.setOrderCoupon('r-1', 'o-1', 'u-1', { code: 'SAVE20' }),
    ).rejects.toMatchObject({
      status: 409,
      ...codeOf('COUPON_DISCOUNT_LOCKED'),
    });
    expect(couponService.recordRedemption).not.toHaveBeenCalled();
    expect(order().pricing.total).toBe(90);
  });

  it('a paid order is 409 COUPON_NOT_APPLICABLE', async () => {
    const { service, couponService } = setup({
      orders: [seedOrder({ paymentStatus: 'paid', balanceDue: 0 })],
    });
    await expect(
      service.setOrderCoupon('r-1', 'o-1', 'u-1', { code: 'SAVE20' }),
    ).rejects.toMatchObject({
      status: 409,
      ...codeOf('COUPON_NOT_APPLICABLE'),
    });
    expect(couponService.validateAndCompute).not.toHaveBeenCalled();
  });

  it('points that no longer fit the cap after the coupon are dropped and given back', async () => {
    const lr = {
      customerId: 'cust-1',
      points: 50,
      value: 50,
      rate: RATE,
      maxPctOfBill: MAX_PCT,
      seq: 1,
    };
    const { service, order, loyalty, account } = setup({
      balance: 950,
      orders: [
        seedOrder({
          customerId: 'cust-1',
          pricing: {
            subtotal: 100,
            taxRate: 0,
            taxAmount: 0,
            discountAmount: 0,
            pointsDiscount: 50,
            serviceCharge: 0,
            total: 50,
            loyaltyRedemption: lr,
            ...FLAT,
          },
          balanceDue: 50,
        }),
      ],
      coupons: COUNTERS().map((c) => ({ ...c, redemptionCount: 0 })),
    });

    await service.setOrderCoupon('r-1', 'o-1', 'u-1', { code: 'SAVE20' });

    // 100 − 20 = 80; 50% cap = 40 points < 50: the points come off.
    expect(order().pricing.loyaltyRedemption).toBeUndefined();
    expect(order().pricing).toMatchObject({ discountAmount: 20, total: 80 });
    expect(loyalty.releaseRedemptionTx).toHaveBeenCalledTimes(1);
    expect(loyalty.releaseRedemptionTx).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        redemption: lr,
        reason: 'bill changed, points over the cap',
      }),
    );
    expect(account.points).toBe(1000);
  });
});
