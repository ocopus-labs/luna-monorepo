/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-return, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-argument -- fake-db rows and jest mock args are untyped */
/**
 * Splitting an order with promotions on it (BE-CUS-04). The money contract:
 * a split must never hand out a discount twice. A fixed discount, a coupon
 * and redeemed points stay on the source order only; a manual percentage
 * discount is a rate, so it applies to both halves. Tax is 0% (flat context,
 * 0-rated lines) so every total is exact.
 *
 * The headline case: a ₹1,000 order with ₹200 off, ₹400 of items split away
 * → the new order is ₹400 with nothing off, the source ₹600 − 200 = ₹400, and
 * the customer pays ₹800 in all (the old code re-read the leftover
 * `discountAmount` as a fixed discount on the new order: ₹600 total).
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

import { Logger } from '@nestjs/common';
import { randomBytes } from 'crypto';
import {
  customerPhoneIndex,
  isCiphertextEnvelope,
  openContact,
  sealContact,
} from 'src/lib/crypto';
import { createFakeMoneyDb } from '../../../test/helpers/fake-money-db';
import { orderServiceWithPacks } from '../../../test/helpers/order-packs';

const FLAT = { taxContext: { mode: 'flat' } };

const item = (id: string, totalPrice: number) => ({
  id,
  menuItemId: 'm-1',
  name: `Item ${id}`,
  quantity: 1,
  basePrice: totalPrice,
  totalPrice,
  taxRate: 0,
  status: 'pending',
});

/** ₹1,000 of items: ₹400 (moves) + ₹300 + ₹300 (stay). */
const ITEMS = [item('i-1', 400), item('i-2', 300), item('i-3', 300)];

const order = (
  pricing: Record<string, unknown>,
  extra: Record<string, unknown> = {},
) => ({
  id: 'o-1',
  businessId: 'r-1',
  orderNumber: 'ORD-1',
  status: 'active',
  paymentStatus: 'pending',
  currency: 'INR',
  tableId: 't-1',
  customerId: 'cust-1',
  orderType: 'dine_in',
  priority: 'normal',
  invoiceNumber: null,
  items: ITEMS,
  pricing: {
    subtotal: 1000,
    taxRate: 0,
    taxAmount: 0,
    serviceCharge: 0,
    ...FLAT,
    ...pricing,
  },
  balanceDue: pricing.total,
  timestamps: { placedAt: '2026-10-01T00:00:00.000Z' },
  auditTrail: [],
  ...extra,
});

function setup(seed: { order: any; redemptions?: any[] }) {
  const db = createFakeMoneyDb({
    orders: [seed.order],
    // CH-FX2: the split reads its target table in its transaction.
    tables: [
      {
        id: 't-9',
        businessId: 'r-1',
        tableNumber: 'T9',
        status: 'available',
        currentSession: null,
      },
    ],
    restaurants: [
      { id: 'r-1', currency: 'INR', settings: {}, enabledFeatures: [] },
    ],
  });
  const created: any[] = [];
  db.client.order.create = ({ data }: any) => {
    const row = {
      id: `o-new-${created.length + 1}`,
      createdAt: new Date(),
      deletedAt: null,
      ...data,
    };
    created.push(row);
    db.orders.push(row);
    return Promise.resolve(row);
  };
  db.client.stockTransaction = {
    updateMany: jest.fn().mockResolvedValue({ count: 0 }),
  };

  // Coupon uses, written by the real release / sync helpers.
  const redemptions: any[] = (seed.redemptions ?? []).map((r) => ({ ...r }));
  const live = (where: any) => (r: any) =>
    r.businessId === where.businessId &&
    (where.orderId === undefined || r.orderId === where.orderId) &&
    (where.releasedAt !== null || r.releasedAt == null) &&
    (where.id === undefined || r.id === where.id);
  db.client.couponRedemption = {
    findMany: ({ where }: any) =>
      Promise.resolve(redemptions.filter(live(where))),
    updateMany: ({ where, data }: any) => {
      const rows = redemptions.filter(live(where));
      rows.forEach((r) => Object.assign(r, data));
      return Promise.resolve({ count: rows.length });
    },
  };
  const couponCounter = jest.fn().mockResolvedValue({ count: 1 });
  db.client.coupon = { updateMany: couponCounter };

  const loyalty = {
    releaseRedemptionTx: jest.fn().mockResolvedValue(0),
    earnOnCompletionTx: jest.fn(),
  };
  const tableService = {
    findByIdOrFail: jest.fn((_b: string, id: string) =>
      Promise.resolve({
        id,
        tableNumber: 'T9',
        status: 'available',
      }),
    ),
    startSession: jest.fn(),
  };
  const service = orderServiceWithPacks(
    db.client,
    { emitOrderUpdated: jest.fn(), emitOrderCreated: jest.fn() } as never,
    {} as never,
    tableService as never,
    loyalty as never,
    {} as never,
    {} as never,
    {} as never,
    { emit: jest.fn() } as never,
    {} as never,
  );
  const source = () => db.orders.find((o) => o.id === 'o-1');
  const split = () =>
    service.splitOrder('r-1', 'o-1', 'u-1', 'Staff', {
      itemIds: ['i-1'],
      targetTableId: 't-9',
    });
  return {
    db,
    service,
    source,
    created,
    split,
    redemptions,
    couponCounter,
    loyalty,
  };
}

beforeEach(() => {
  jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
  jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
});
afterEach(() => jest.restoreAllMocks());

describe('split with a fixed manual discount (BE-CUS-04)', () => {
  it('₹1,000 − ₹200, ₹400 split away: new ₹400 with no discount, source ₹400, ₹800 in all', async () => {
    const { split, source, created } = setup({
      order: order(
        {
          discountType: 'fixed',
          discountValue: 200,
          discountAmount: 200,
          total: 800,
        },
        {
          discountsApplied: [
            { id: 'd-1', type: 'fixed', value: 200, amount: 200 },
          ],
        },
      ),
    });

    await split();

    expect(created).toHaveLength(1);
    const fresh = created[0];
    expect(fresh.pricing).toMatchObject({
      subtotal: 400,
      discountAmount: 0,
      total: 400,
    });
    expect(fresh.pricing.discountType).toBeUndefined();
    expect(fresh.pricing.discountValue).toBeUndefined();
    expect(fresh.discountsApplied).toEqual([]);
    expect(fresh).toMatchObject({ balanceDue: 400, paymentStatus: 'pending' });

    expect(source().pricing).toMatchObject({
      subtotal: 600,
      discountType: 'fixed',
      discountValue: 200,
      discountAmount: 200,
      total: 400,
    });
    expect(source().balanceDue).toBe(400);

    // The customer pays what they owed before the split: ₹800.
    expect(source().pricing.total + fresh.pricing.total).toBe(800);
    expect(source().balanceDue + fresh.balanceDue).toBe(800);
  });

  it('a legacy fixed discount stored only as an amount stays on the source too', async () => {
    const { split, source, created } = setup({
      order: order({ discountAmount: 200, total: 800 }),
    });
    await split();
    expect(created[0].pricing).toMatchObject({ discountAmount: 0, total: 400 });
    expect(source().pricing).toMatchObject({ discountAmount: 200, total: 400 });
  });
});

describe('split with a coupon (BE-CUS-04 / BE-CUS-28)', () => {
  const terms = (over: Record<string, unknown> = {}) => ({
    couponId: 'cp-1',
    code: 'SAVE200',
    type: 'flat',
    value: 200,
    maxDiscount: null,
    minOrderValue: 0,
    ...over,
  });
  const use = (discountAmount = 200) => ({
    id: 'cr-1',
    businessId: 'r-1',
    couponId: 'cp-1',
    orderId: 'o-1',
    discountAmount,
    releasedAt: null,
  });
  const couponLine = {
    id: 'd-1',
    code: 'SAVE200',
    couponId: 'cp-1',
    type: 'fixed',
    value: 200,
    amount: 200,
    reason: 'coupon',
  };

  it('keeps the coupon on the source only; its one use stays live on the source', async () => {
    const t = terms();
    const { split, source, created, redemptions, couponCounter } = setup({
      order: order(
        {
          discountType: 'fixed',
          discountValue: 200,
          discountAmount: 200,
          total: 800,
          coupon: t,
        },
        { discountsApplied: [couponLine] },
      ),
      redemptions: [use()],
    });

    await split();

    const fresh = created[0];
    expect(fresh.pricing.coupon).toBeUndefined();
    expect(fresh.pricing).toMatchObject({
      subtotal: 400,
      discountAmount: 0,
      total: 400,
    });
    expect(fresh.discountsApplied).toEqual([]);

    expect(source().pricing).toMatchObject({
      subtotal: 600,
      discountAmount: 200,
      total: 400,
      coupon: t,
    });
    expect(source().discountsApplied).toEqual([couponLine]);
    // Still one live use, on the source, for the same amount; no counter move.
    expect(redemptions).toEqual([
      expect.objectContaining({
        orderId: 'o-1',
        discountAmount: 200,
        releasedAt: null,
      }),
    ]);
    expect(couponCounter).not.toHaveBeenCalled();
    expect(source().pricing.total + fresh.pricing.total).toBe(800);
  });

  it('a percentage coupon is re-priced on what stays, and its recorded amount follows', async () => {
    const t = terms({ type: 'percent', value: 10 });
    const { split, source, created, redemptions } = setup({
      order: order(
        {
          discountType: 'fixed',
          discountValue: 100,
          discountAmount: 100,
          total: 900,
          coupon: t,
        },
        { discountsApplied: [{ ...couponLine, value: 100, amount: 100 }] },
      ),
      redemptions: [use(100)],
    });

    await split();

    // 10% of ₹600 on the source; nothing on the new ₹400 order.
    expect(source().pricing).toMatchObject({
      subtotal: 600,
      discountAmount: 60,
      total: 540,
      coupon: t,
    });
    expect(created[0].pricing).toMatchObject({ discountAmount: 0, total: 400 });
    expect(redemptions[0]).toMatchObject({
      discountAmount: 60,
      releasedAt: null,
    });
    // The source receipt line follows the re-priced coupon amount.
    expect(source().discountsApplied).toEqual([
      expect.objectContaining({ couponId: 'cp-1', value: 60, amount: 60 }),
    ]);
  });

  it('a split that takes the source below the coupon minimum drops and releases the coupon', async () => {
    const t = terms({ minOrderValue: 800 });
    const { split, source, created, redemptions, couponCounter } = setup({
      order: order(
        {
          discountType: 'fixed',
          discountValue: 200,
          discountAmount: 200,
          total: 800,
          coupon: t,
        },
        { discountsApplied: [couponLine] },
      ),
      redemptions: [use()],
    });

    await split();

    expect(source().pricing.coupon).toBeUndefined();
    expect(source().pricing).toMatchObject({
      subtotal: 600,
      discountAmount: 0,
      total: 600,
    });
    expect(created[0].pricing).toMatchObject({ discountAmount: 0, total: 400 });
    expect(redemptions[0]).toMatchObject({
      releaseReason: 'removed',
      releasedAt: expect.any(Date),
    });
    // The coupon line leaves the source receipt with the coupon.
    expect(source().discountsApplied).toEqual([]);
    expect(created[0].discountsApplied).toEqual([]);
    expect(couponCounter).toHaveBeenCalledTimes(1);
    expect(couponCounter).toHaveBeenCalledWith({
      where: { id: 'cp-1', businessId: 'r-1', redemptionCount: { gt: 0 } },
      data: { redemptionCount: { decrement: 1 } },
    });
  });
});

describe('split with a percentage manual discount', () => {
  it('10% carries to both halves: source 600 − 60 = 540, new 400 − 40 = 360, ₹900 in all', async () => {
    const { split, source, created } = setup({
      order: order({
        discountType: 'percentage',
        discountValue: 10,
        discountAmount: 100,
        total: 900,
      }),
    });

    await split();

    expect(source().pricing).toMatchObject({
      subtotal: 600,
      discountType: 'percentage',
      discountValue: 10,
      discountAmount: 60,
      total: 540,
    });
    expect(created[0].pricing).toMatchObject({
      subtotal: 400,
      discountType: 'percentage',
      discountValue: 10,
      discountAmount: 40,
      total: 360,
    });
    expect(source().pricing.total + created[0].pricing.total).toBe(900);
  });
});

describe('split with redeemed points', () => {
  it('the points stay on the source only; the new order carries none', async () => {
    const lr = {
      customerId: 'cust-1',
      points: 100,
      value: 100,
      rate: 1,
      maxPctOfBill: 50,
      seq: 1,
    };
    const { split, source, created, loyalty } = setup({
      order: order({
        discountAmount: 0,
        pointsDiscount: 100,
        total: 900,
        loyaltyRedemption: lr,
      }),
    });

    await split();

    // Source ₹600: cap 50% = 300 points ≥ 100, so the points stay.
    expect(source().pricing).toMatchObject({
      subtotal: 600,
      pointsDiscount: 100,
      total: 500,
      loyaltyRedemption: lr,
    });
    expect(created[0].pricing.loyaltyRedemption).toBeUndefined();
    expect(created[0].pricing.pointsDiscount).toBeUndefined();
    expect(created[0].pricing.total).toBe(400);
    expect(loyalty.releaseRedemptionTx).not.toHaveBeenCalled();
    expect(source().pricing.total + created[0].pricing.total).toBe(900);
  });
});

describe('split copies the guest contact sealed (compliance PR-2)', () => {
  const saved = {
    FIELD_ENCRYPTION_KEY: process.env.FIELD_ENCRYPTION_KEY,
    BLIND_INDEX_KEY: process.env.BLIND_INDEX_KEY,
  };
  beforeEach(() => {
    process.env.FIELD_ENCRYPTION_KEY = randomBytes(32).toString('hex');
    process.env.BLIND_INDEX_KEY = randomBytes(24).toString('hex');
  });
  afterEach(() => {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  });

  it('a sealed source is copied as is; the money split is unchanged', async () => {
    const info = sealContact({ name: 'Asha', phone: '+919876543210' });
    const { split, created, source } = setup({
      order: order({ total: 1000 }, { customerInfo: info }),
    });
    await split();
    expect(created[0].customerInfo).toEqual(info);
    expect(created[0].pricing).toMatchObject({ subtotal: 400, total: 400 });
    expect(source().pricing).toMatchObject({ subtotal: 600, total: 600 });
  });

  it('a legacy plaintext source comes out sealed with a phone index', async () => {
    const { split, created } = setup({
      order: order(
        { total: 1000 },
        { customerInfo: { name: 'Asha', phone: '+919876543210' } },
      ),
    });
    await split();
    const copy = created[0].customerInfo;
    expect(isCiphertextEnvelope(copy.phone)).toBe(true);
    expect(copy.phoneIndex).toBe(customerPhoneIndex('+919876543210'));
    expect(openContact(copy).phone).toBe('+919876543210');
    expect(copy.name).toBe('Asha');
  });
});
