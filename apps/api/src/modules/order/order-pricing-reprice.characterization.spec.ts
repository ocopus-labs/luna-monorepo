/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-return -- the in-memory money db and jest mock args are untyped */
// CH-9 characterisation: offlineStatusIsNoop, repriceFrom with a tax context, and the legacy
// re-price of orders priced before per-line tax. The branches of OrderService's
// pricing and discount code that no other spec reached (found by
// recording which branches the whole API suite executes), pinned before
// the split into order/pricing/; they pass unchanged after it. Fixtures:
// test/helpers/order-pricing-harness.ts.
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
  OrderStatusChangedEvent: class OrderStatusChangedEvent {},
}));

import { OrderService } from './order.service';
import {
  FLAT,
  item,
  TERMS,
  setup,
  type Row,
  muteLoggers,
} from '../../../test/helpers/order-pricing-harness';

muteLoggers();

// ---------------------------------------------------------------------------
// 1. offlineStatusIsNoop
// ---------------------------------------------------------------------------

describe('OrderService.offlineStatusIsNoop', () => {
  it.each([
    // same status
    ['preparing', 'preparing', true],
    ['mystery', 'mystery', true],
    // unknown on either side
    ['mystery', 'ready', false],
    ['ready', 'mystery', false],
    // completed / cancelled win over progress, but not over each other
    ['completed', 'ready', true],
    ['completed', 'mystery', true],
    ['completed', 'cancelled', false],
    ['cancelled', 'completed', false],
    ['cancelled', 'preparing', true],
    // rank: lower is a no-op, higher is not
    ['ready', 'preparing', true],
    ['serving', 'active', true],
    ['preparing', 'ready', false],
    ['active', 'serving', false],
    // a cancel / complete of an open order is never a no-op
    ['serving', 'cancelled', false],
    ['serving', 'completed', false],
  ])('current %s, requested %s → %s', (current, requested, expected) => {
    expect(OrderService.offlineStatusIsNoop(current, requested)).toBe(expected);
  });
});

// ---------------------------------------------------------------------------
// 2. repriceFrom with a tax context
// ---------------------------------------------------------------------------

describe('repriceFrom: loyalty, service charge, delivery, coupons', () => {
  const lines = () => [item('i-1'), item('i-2')];
  const base = { subtotal: 100, taxAmount: 0, total: 100, taxContext: FLAT };
  const points = (n: number) => ({
    customerId: 'cust-1',
    points: n,
    value: n,
    rate: 1,
    maxPctOfBill: 50,
    seq: 1,
  });

  it('points within the cap after a percentage discount stay, valued at what the engine took', () => {
    const { reprice } = setup();
    const out = reprice(
      {
        ...base,
        discountType: 'percentage',
        discountValue: 10,
        loyaltyRedemption: points(30),
      },
      lines(),
    );
    expect(out).toMatchObject({
      subtotal: 100,
      discountType: 'percentage',
      discountValue: 10,
      discountAmount: 10,
      pointsDiscount: 30,
      serviceCharge: 0,
      taxAmount: 0,
      total: 60,
    });
    expect(out.loyaltyRedemption).toEqual({ ...points(30), value: 30 });
  });

  it('points over the cap after a percentage discount drop off', () => {
    const { reprice } = setup();
    // 50 % of (100 − 10) = 45 points at most.
    const out = reprice(
      {
        ...base,
        discountType: 'percentage',
        discountValue: 10,
        loyaltyRedemption: points(46),
      },
      lines(),
    );
    expect(out.loyaltyRedemption).toBeUndefined();
    expect(out.pointsDiscount).toBeUndefined();
    expect(out.total).toBe(90);
  });

  it('a percentage over 100 caps the points base at 100 % (points then cannot fit)', () => {
    const { reprice } = setup();
    const out = reprice(
      {
        ...base,
        discountType: 'percentage',
        discountValue: 150,
        loyaltyRedemption: points(1),
      },
      lines(),
    );
    expect(out.loyaltyRedemption).toBeUndefined();
    expect(out.discountAmount).toBe(100);
    expect(out.total).toBe(0);
  });

  it('points with a fixed discount: the cap is on the subtotal less the fixed amount', () => {
    const { reprice } = setup();
    // (100 − 40) × 50 % = 30 points.
    const kept = reprice(
      {
        ...base,
        discountType: 'fixed',
        discountValue: 40,
        loyaltyRedemption: points(30),
      },
      lines(),
    );
    expect(kept.loyaltyRedemption).toEqual({ ...points(30), value: 30 });
    expect(kept.total).toBe(30);
    const dropped = reprice(
      {
        ...base,
        discountType: 'fixed',
        discountValue: 40,
        loyaltyRedemption: points(31),
      },
      lines(),
    );
    expect(dropped.loyaltyRedemption).toBeUndefined();
    expect(dropped.total).toBe(60);
  });

  it('without a service charge rate the stored flat service charge is kept', () => {
    const { reprice } = setup();
    const out = reprice(
      { ...base, serviceChargeRate: null, serviceCharge: 15 },
      lines(),
    );
    expect(out).toMatchObject({ serviceCharge: 15, total: 115 });
    expect(out.serviceChargeRate).toBeUndefined();
    // A missing / non-numeric flat charge is 0.
    const none = reprice({ ...base, serviceCharge: 'x' }, lines());
    expect(none).toMatchObject({ serviceCharge: 0, total: 100 });
  });

  it('a service charge rate wins and is on the discounted subtotal', () => {
    const { reprice } = setup();
    const out = reprice(
      {
        ...base,
        serviceChargeRate: 10,
        serviceCharge: 99,
        discountType: 'fixed',
        discountValue: 20,
      },
      lines(),
    );
    expect(out).toMatchObject({
      serviceCharge: 8,
      serviceChargeRate: 10,
      discountAmount: 20,
      total: 88,
    });
  });

  it('a taxed delivery fee stays taxed at the principal supply rate', () => {
    const { reprice } = setup();
    const out = reprice({ ...base, deliveryFee: 40, deliveryFeeTaxed: true }, [
      item('i-1', 50, { taxRate: 5 }),
      item('i-2', 50, { taxRate: 5 }),
    ]);
    expect(out).toMatchObject({
      subtotal: 100,
      deliveryFee: 40,
      deliveryFeeTaxed: true,
      deliveryFeeTax: 2,
      deliveryFeeTaxRate: 5,
      taxAmount: 7,
      total: 147,
    });
  });

  it('an untaxed delivery fee is added after tax; a zero fee is not carried', () => {
    const { reprice } = setup();
    const out = reprice({ ...base, deliveryFee: 40 }, [
      item('i-1', 100, { taxRate: 5 }),
    ]);
    expect(out).toMatchObject({ deliveryFee: 40, taxAmount: 5, total: 145 });
    expect(out.deliveryFeeTaxed).toBeUndefined();
    const zero = reprice({ ...base, deliveryFee: 0 }, lines());
    expect(zero.deliveryFee).toBeUndefined();
    expect(zero.total).toBe(100);
  });

  it('an older online coupon order storing only the amount keeps it as a fixed discount', () => {
    const { reprice } = setup();
    const out = reprice({ ...base, discountAmount: 25 }, lines());
    expect(out).toMatchObject({
      discountType: 'fixed',
      discountValue: 25,
      discountAmount: 25,
      total: 75,
    });
  });

  it('a coupon below its minimum drops off and takes nothing (manual terms ignored)', () => {
    const { reprice } = setup();
    const out = reprice(
      {
        ...base,
        coupon: { ...TERMS, minOrderValue: 150 },
        discountType: 'fixed',
        discountValue: 20,
        discountAmount: 20,
      },
      lines(),
    );
    expect(out.coupon).toBeUndefined();
    expect(out.discountType).toBeUndefined();
    expect(out.discountAmount).toBe(0);
    expect(out.total).toBe(100);
  });

  it('a coupon worth nothing on this bill is kept, with no discount', () => {
    const { reprice } = setup();
    const freeDelivery = { ...TERMS, type: 'free_delivery', minOrderValue: 0 };
    const out = reprice({ ...base, coupon: freeDelivery }, lines());
    expect(out.coupon).toEqual(freeDelivery);
    expect(out.discountType).toBeUndefined();
    expect(out.discountAmount).toBe(0);
    expect(out.total).toBe(100);
  });

  it('stored scheme rules are applied again to the lines, stamped in place', () => {
    const { reprice } = setup();
    const rule = {
      id: 'p-10',
      name: 'Ten off',
      kind: 'percent_off',
      value: 10,
      target: { menuItemIds: ['m-1'] },
    };
    const items: Row[] = [item('i-1', 100)];
    const out = reprice({ ...base, promotionRules: [rule] }, items);
    expect(out).toMatchObject({ subtotal: 90, promotionAmount: 10, total: 90 });
    expect(out.promotionRules.map((r: Row) => r.id)).toEqual(['p-10']);
    expect(items[0].promotionId).toBe('p-10');
    expect(items[0].promotions).toEqual([
      { id: 'p-10', name: 'Ten off', amount: 10 },
    ]);
  });

  it('a stale scheme share on a line is cleared when the order has no rules', () => {
    const { reprice } = setup();
    const items: Row[] = [
      item('i-1', 100, {
        promotionId: 'p-old',
        promotions: [{ id: 'p-old', name: 'Old', amount: 30 }],
      }),
    ];
    const out = reprice(base, items);
    expect(out.subtotal).toBe(100);
    expect(out.promotionRules).toBeUndefined();
    expect(items[0].promotionId).toBeUndefined();
    expect(items[0].promotions).toBeUndefined();
  });

  it('a redemption of 0 points is kept with value 0', () => {
    const { reprice } = setup();
    const out = reprice({ ...base, loyaltyRedemption: points(0) }, lines());
    expect(out.loyaltyRedemption).toEqual({ ...points(0), value: 0 });
    expect(out.pointsDiscount).toBeUndefined();
    expect(out.total).toBe(100);
  });

  it('a percentage coupon is re-priced from its terms on the new subtotal', () => {
    const { reprice } = setup();
    const pct = { ...TERMS, type: 'percent', value: 10, minOrderValue: 0 };
    const out = reprice({ ...base, coupon: pct, discountAmount: 10 }, [
      item('i-1', 80),
    ]);
    expect(out).toMatchObject({
      coupon: pct,
      discountType: 'fixed',
      discountValue: 8,
      discountAmount: 8,
      total: 72,
    });
  });
});

// ---------------------------------------------------------------------------
// 3. legacy re-price (no taxContext)
// ---------------------------------------------------------------------------

describe('repriceFrom: orders priced before per-line tax (legacy formula)', () => {
  const legacy = (over: Row = {}) => ({
    subtotal: 100,
    taxRate: 5,
    taxAmount: 5,
    discountAmount: 0,
    serviceCharge: 0,
    total: 105,
    ...over,
  });
  const lines = () => [item('i-1'), item('i-2')];

  it('a percentage discount: tax on the subtotal before discount', () => {
    const { reprice } = setup();
    expect(
      reprice(
        legacy({ discountType: 'percentage', discountValue: 10 }),
        lines(),
      ),
    ).toEqual({
      subtotal: 100,
      taxRate: 5,
      taxAmount: 5,
      discountType: 'percentage',
      discountValue: 10,
      discountAmount: 10,
      serviceCharge: 0,
      total: 95,
    });
  });

  it('a fixed discount bigger than the subtotal is clamped to it', () => {
    const { reprice } = setup();
    expect(
      reprice(legacy({ discountType: 'fixed', discountValue: 150 }), lines()),
    ).toEqual({
      subtotal: 100,
      taxRate: 5,
      taxAmount: 5,
      discountType: 'fixed',
      discountValue: 150,
      discountAmount: 100,
      serviceCharge: 0,
      total: 5,
    });
  });

  it.each([
    ['non-numeric', 'abc'],
    ['negative', -10],
  ])(
    'a %s discount value takes nothing off (CH-FX2: and is no discount, not echoed)',
    (_l, v) => {
      const { reprice } = setup();
      expect(
        reprice(legacy({ discountType: 'fixed', discountValue: v }), lines()),
      ).toEqual({
        subtotal: 100,
        taxRate: 5,
        taxAmount: 5,
        discountAmount: 0,
        serviceCharge: 0,
        total: 105,
      });
    },
  );

  it('a service charge rate is on the subtotal before discount and is carried', () => {
    const { reprice } = setup();
    expect(
      reprice(
        legacy({
          serviceChargeRate: 10,
          serviceCharge: 1,
          discountType: 'fixed',
          discountValue: 20,
        }),
        lines(),
      ),
    ).toEqual({
      subtotal: 100,
      taxRate: 5,
      taxAmount: 5,
      discountType: 'fixed',
      discountValue: 20,
      discountAmount: 20,
      serviceCharge: 10,
      serviceChargeRate: 10,
      total: 95,
    });
  });

  it('a flat service charge is kept (negative → 0); a missing tax rate is 0', () => {
    const { reprice } = setup();
    expect(reprice(legacy({ serviceCharge: 7 }), lines())).toMatchObject({
      serviceCharge: 7,
      total: 112,
    });
    expect(
      reprice(legacy({ serviceCharge: -3, taxRate: 'x' }), lines()),
    ).toEqual({
      subtotal: 100,
      taxRate: 0,
      taxAmount: 0,
      discountAmount: 0,
      serviceCharge: 0,
      total: 100,
    });
  });

  it('a stored GST split is scaled to the new tax', () => {
    const { reprice } = setup();
    const out = reprice(
      legacy({
        taxBreakdown: {
          componentTotals: { CGST: 2.5, SGST: 2.5 },
          totalTax: 5,
          items: [{ itemId: 'i-1' }],
        },
      }),
      [item('i-1', 200)],
    );
    expect(out.taxAmount).toBe(10);
    expect(out.total).toBe(210);
    expect(out.taxBreakdown).toEqual({
      componentTotals: { CGST: 5, SGST: 5 },
      totalTax: 10,
      items: [{ itemId: 'i-1' }],
    });
  });

  it('with no tax stored the split scales by 0 (components zeroed, total tax new)', () => {
    const { reprice } = setup();
    const out = reprice(
      legacy({
        taxAmount: 0,
        taxBreakdown: { componentTotals: { CGST: 2.5 }, totalTax: 0 },
      }),
      lines(),
    );
    expect(out.taxBreakdown).toEqual({
      componentTotals: { CGST: 0 },
      totalTax: 5,
    });
  });

  it('a split without component totals gets an empty map', () => {
    const { reprice } = setup();
    const out = reprice(legacy({ taxBreakdown: { totalTax: 5 } }), lines());
    expect(out.taxBreakdown).toEqual({ componentTotals: {}, totalTax: 5 });
  });

  it('CH-FX2: a legacy order keeps its points (within the cap), after the discount', () => {
    const { reprice } = setup();
    const lr = {
      customerId: 'c',
      points: 10,
      value: 10,
      rate: 1,
      maxPctOfBill: 50,
      seq: 1,
    };
    const out = reprice(legacy({ loyaltyRedemption: lr }), lines());
    // 100 + 5 tax (on the subtotal, the legacy formula) − 10 points.
    expect(out).toMatchObject({
      subtotal: 100,
      taxAmount: 5,
      discountAmount: 0,
      pointsDiscount: 10,
      loyaltyRedemption: { ...lr, value: 10 },
      total: 95,
    });
    // Points over the cap on the re-priced bill drop off (the caller gives
    // them back), as on a per-line-taxed order.
    const over = reprice(
      legacy({ loyaltyRedemption: { ...lr, points: 60, value: 60 } }),
      lines(),
    );
    expect(over.loyaltyRedemption).toBeUndefined();
    expect(over.pointsDiscount).toBeUndefined();
    expect(over.total).toBe(105);
  });

  it('CH-FX2: a legacy order keeps its coupon, re-amounted from its terms', () => {
    const { reprice } = setup();
    const withCoupon = reprice(legacy({ coupon: TERMS }), lines());
    expect(withCoupon).toMatchObject({
      coupon: TERMS,
      discountType: 'fixed',
      discountValue: 20,
      discountAmount: 20,
      total: 85,
    });
    // Below its minimum it drops off (the caller releases the use).
    const below = reprice(legacy({ coupon: TERMS }), [item('i-1', 60)]);
    expect(below.coupon).toBeUndefined();
    expect(below.discountAmount).toBe(0);
  });

  it('CH-FX2: coupon and points together: the points cap is on the bill after the coupon', () => {
    const { reprice } = setup();
    const lr = {
      customerId: 'c',
      points: 40,
      value: 40,
      rate: 1,
      maxPctOfBill: 50,
      seq: 1,
    };
    const out = reprice(
      legacy({ coupon: TERMS, loyaltyRedemption: lr }),
      lines(),
    );
    // 100 − 20 coupon = 80; 50% cap = 40 points: kept. 100 + 5 − 20 − 40.
    expect(out).toMatchObject({
      coupon: TERMS,
      discountAmount: 20,
      pointsDiscount: 40,
      total: 45,
    });
  });
});
