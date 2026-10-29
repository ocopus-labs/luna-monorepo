/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-return -- the in-memory money db and jest mock args are untyped */
// CH-9 characterisation: the coupon / points editable guard, setOrderCoupon, and the coupon
// and points settle after a re-price (writeRepricedOrder). The branches of OrderService's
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

import { ConflictException } from '@nestjs/common';
import {
  FLAT,
  UPDATED_AT,
  item,
  order,
  TERMS,
  setup,
  lastAudit,
  type Row,
  muteLoggers,
} from '../../../test/helpers/order-pricing-harness';

muteLoggers();

// ---------------------------------------------------------------------------
// 6. coupon / points editable guard
// ---------------------------------------------------------------------------

describe('coupon and points: only on an open, unpaid, per-line-taxed order', () => {
  it('an expectedUpdatedAt that does not match: 409 ORDER_CHANGED', async () => {
    const { service } = setup();
    const p = service.setLoyaltyRedemption('r-1', 'o-1', 'u-1', {
      points: 10,
      expectedUpdatedAt: '2026-10-02T00:00:00.000Z',
    });
    await expect(p).rejects.toBeInstanceOf(ConflictException);
    await expect(p).rejects.toMatchObject({
      response: {
        code: 'ORDER_CHANGED',
        message: 'This order changed on another screen. Refresh and try again.',
      },
    });
    await expect(
      service.setOrderCoupon('r-1', 'o-1', 'u-1', {
        code: 'SAVE20',
        expectedUpdatedAt: '2026-10-02T00:00:00.000Z',
      }),
    ).rejects.toMatchObject({ response: { code: 'ORDER_CHANGED' } });
  });

  it('a matching expectedUpdatedAt passes', async () => {
    const { service, find } = setup({
      orders: [order({ customerId: null })],
    });
    // Same points (0) as on the bill: a no-op, past the guard.
    const res = await service.setLoyaltyRedemption('r-1', 'o-1', 'u-1', {
      points: 0,
      expectedUpdatedAt: UPDATED_AT.toISOString(),
    });
    expect(res.order).toMatchObject({ id: 'o-1' });
    expect(find().auditTrail).toEqual([]);
  });

  it('a paid order: LOYALTY_REDEMPTION_LOCKED / COUPON_NOT_APPLICABLE', async () => {
    const { service } = setup({ orders: [order({ paymentStatus: 'paid' })] });
    await expect(
      service.setLoyaltyRedemption('r-1', 'o-1', 'u-1', { points: 10 }),
    ).rejects.toMatchObject({
      response: {
        code: 'LOYALTY_REDEMPTION_LOCKED',
        message: 'This order is paid or closed, so its points can’t change.',
      },
    });
    await expect(
      service.setOrderCoupon('r-1', 'o-1', 'u-1', { code: 'SAVE20' }),
    ).rejects.toMatchObject({
      response: {
        code: 'COUPON_NOT_APPLICABLE',
        message: 'This order is paid or closed, so its coupon can’t change.',
      },
    });
  });

  it.each(['completed', 'pending_approval'])(
    'a %s order is locked',
    async (status) => {
      const { service } = setup({ orders: [order({ status })] });
      await expect(
        service.setOrderCoupon('r-1', 'o-1', 'u-1', { code: 'SAVE20' }),
      ).rejects.toMatchObject({ response: { code: 'COUPON_NOT_APPLICABLE' } });
    },
  );

  it('an open, pending order priced before per-line tax is locked', async () => {
    const { service, coupons } = setup({
      orders: [
        order({
          pricing: { subtotal: 100, taxRate: 0, taxAmount: 0, total: 100 },
        }),
      ],
    });
    await expect(
      service.setLoyaltyRedemption('r-1', 'o-1', 'u-1', { points: 10 }),
    ).rejects.toMatchObject({
      response: { code: 'LOYALTY_REDEMPTION_LOCKED' },
    });
    await expect(
      service.setOrderCoupon('r-1', 'o-1', 'u-1', { code: 'SAVE20' }),
    ).rejects.toMatchObject({ response: { code: 'COUPON_NOT_APPLICABLE' } });
    expect(coupons.validateAndCompute).not.toHaveBeenCalled();
  });

  it('a pricing of null is locked', async () => {
    const { service } = setup({ orders: [order({ pricing: null })] });
    await expect(
      service.setOrderCoupon('r-1', 'o-1', 'u-1', { code: 'SAVE20' }),
    ).rejects.toBeInstanceOf(ConflictException);
  });
});

// ---------------------------------------------------------------------------
// 7. setOrderCoupon
// ---------------------------------------------------------------------------

describe('setOrderCoupon', () => {
  const couponLine = (amount = 20) => ({
    id: 'd-c',
    code: 'SAVE20',
    couponId: 'cp-1',
    type: 'fixed',
    value: amount,
    amount,
    reason: 'coupon',
  });
  const liveUse = () => ({
    id: 'cr-1',
    businessId: 'r-1',
    couponId: 'cp-1',
    orderId: 'o-1',
    discountAmount: 20,
    releasedAt: null,
  });

  it('removing a coupon that exists only as a line (online order): released and the bill re-priced', async () => {
    const s = setup({
      orders: [
        order({
          pricing: {
            subtotal: 100,
            discountAmount: 20,
            serviceCharge: 0,
            taxAmount: 0,
            total: 80,
            taxContext: FLAT,
          },
          discountsApplied: [
            couponLine(),
            { id: 'd-x', type: 'fixed', value: 0, amount: 0, reason: 'note' },
          ],
          balanceDue: 80,
        }),
      ],
      redemptions: [liveUse()],
    });
    await s.service.setOrderCoupon('r-1', 'o-1', 'u-1', { code: null });
    const o = s.find();
    expect(o.pricing).toMatchObject({ discountAmount: 0, total: 100 });
    expect(o.pricing.coupon).toBeUndefined();
    expect(o.discountsApplied).toEqual([
      { id: 'd-x', type: 'fixed', value: 0, amount: 0, reason: 'note' },
    ]);
    expect(s.redemptions[0]).toMatchObject({ releaseReason: 'removed' });
    expect(s.redemptions[0].releasedAt).toBeInstanceOf(Date);
    expect(s.db.client.coupon.updateMany).toHaveBeenCalledTimes(1);
    expect(lastAudit(o)).toEqual({
      action: 'order.coupon_removed',
      performedBy: 'u-1',
      performedAt: expect.any(String),
      details: {},
    });
    expect(s.gateway.emitOrderUpdated).toHaveBeenCalledTimes(1);
  });

  it('removing when there is no coupon and no coupon line: no change', async () => {
    const s = setup({ orders: [order({ discountsApplied: null })] });
    const res = await s.service.setOrderCoupon('r-1', 'o-1', 'u-1', {
      code: '  ',
    });
    expect(res.order).toMatchObject({ id: 'o-1' });
    expect(s.find().auditTrail).toEqual([]);
    expect(s.gateway.emitOrderUpdated).not.toHaveBeenCalled();
  });

  it('applying on an order whose discountsApplied is null: one coupon line', async () => {
    const s = setup({ orders: [order({ discountsApplied: null })] });
    await s.service.setOrderCoupon('r-1', 'o-1', 'u-1', { code: ' save20 ' });
    const o = s.find();
    expect(s.coupons.validateAndCompute).toHaveBeenCalledWith('r-1', 'SAVE20', {
      subtotal: 100,
      orderType: 'dine_in',
      channel: 'pos',
      audience: 'staff',
      customerId: null,
    });
    expect(s.coupons.recordRedemption).toHaveBeenCalledWith(s.db.client, {
      couponId: 'cp-1',
      businessId: 'r-1',
      customerId: null,
      orderId: 'o-1',
      discountAmount: 20,
      channel: 'pos',
      audience: 'staff',
    });
    expect(o.discountsApplied).toEqual([
      {
        id: expect.any(String),
        code: 'SAVE20',
        couponId: 'cp-1',
        type: 'fixed',
        value: 20,
        amount: 20,
        reason: 'coupon',
      },
    ]);
    expect(o.pricing).toMatchObject({
      coupon: { ...TERMS, code: 'SAVE20' },
      discountAmount: 20,
      total: 80,
    });
    expect(lastAudit(o).details).toEqual({ code: 'SAVE20', amount: 20 });
  });

  it('the same code again: no change', async () => {
    const s = setup({
      orders: [
        order({
          pricing: {
            ...order().pricing,
            coupon: TERMS,
            discountAmount: 20,
            total: 80,
          },
        }),
      ],
    });
    await s.service.setOrderCoupon('r-1', 'o-1', 'u-1', { code: 'save20' });
    expect(s.coupons.validateAndCompute).not.toHaveBeenCalled();
    expect(s.find().auditTrail).toEqual([]);
    expect(s.gateway.emitOrderUpdated).not.toHaveBeenCalled();
  });

  it('replacing a coupon names the previous code', async () => {
    const s = setup({
      orders: [
        order({
          pricing: {
            ...order().pricing,
            coupon: TERMS,
            discountAmount: 20,
            total: 80,
          },
          discountsApplied: [couponLine()],
        }),
      ],
      redemptions: [liveUse()],
    });
    await s.service.setOrderCoupon('r-1', 'o-1', 'u-1', { code: 'OTHER' });
    const o = s.find();
    expect(lastAudit(o).details).toEqual({
      code: 'OTHER',
      amount: 20,
      previousCode: 'SAVE20',
    });
    expect(o.discountsApplied).toHaveLength(1);
    expect(o.discountsApplied[0].code).toBe('OTHER');
  });

  it('over a manual discount: 409 COUPON_DISCOUNT_LOCKED', async () => {
    const s = setup({
      orders: [
        order({
          pricing: {
            ...order().pricing,
            discountType: 'percentage',
            discountValue: 10,
            discountAmount: 10,
            total: 90,
          },
        }),
      ],
    });
    const p = s.service.setOrderCoupon('r-1', 'o-1', 'u-1', { code: 'SAVE20' });
    await expect(p).rejects.toBeInstanceOf(ConflictException);
    await expect(p).rejects.toMatchObject({
      response: {
        code: 'COUPON_DISCOUNT_LOCKED',
        message:
          'A manual discount is applied. Remove it before adding a coupon.',
      },
    });
  });

  it('a manual discount type with a zero amount does not lock', async () => {
    const s = setup({
      orders: [
        order({
          pricing: {
            ...order().pricing,
            discountType: 'percentage',
            discountValue: 0,
            discountAmount: 0,
          },
        }),
      ],
    });
    await s.service.setOrderCoupon('r-1', 'o-1', 'u-1', { code: 'SAVE20' });
    expect(s.find().pricing).toMatchObject({ discountAmount: 20, total: 80 });
  });

  it('points that no longer fit after the coupon are given back', async () => {
    const lr = {
      customerId: 'cust-1',
      points: 50,
      value: 50,
      rate: 1,
      maxPctOfBill: 50,
      seq: 1,
    };
    const s = setup({
      orders: [
        order({
          customerId: 'cust-1',
          pricing: {
            ...order().pricing,
            loyaltyRedemption: lr,
            pointsDiscount: 50,
            total: 50,
          },
        }),
      ],
    });
    await s.service.setOrderCoupon('r-1', 'o-1', 'u-1', { code: 'SAVE20' });
    expect(s.loyalty.releaseRedemptionTx).toHaveBeenCalledWith(s.db.client, {
      businessId: 'r-1',
      orderId: 'o-1',
      redemption: lr,
      reason: 'bill changed, points over the cap',
      userId: 'u-1',
    });
    const o = s.find();
    expect(o.pricing.loyaltyRedemption).toBeUndefined();
    expect(o.pricing).toMatchObject({ discountAmount: 20, total: 80 });
  });

  it('points that still fit after the coupon stay', async () => {
    const lr = {
      customerId: 'cust-1',
      points: 40,
      value: 40,
      rate: 1,
      maxPctOfBill: 50,
      seq: 1,
    };
    const s = setup({
      orders: [
        order({
          customerId: 'cust-1',
          pricing: {
            ...order().pricing,
            loyaltyRedemption: lr,
            pointsDiscount: 40,
            total: 60,
          },
        }),
      ],
    });
    await s.service.setOrderCoupon('r-1', 'o-1', 'u-1', { code: 'SAVE20' });
    expect(s.loyalty.releaseRedemptionTx).not.toHaveBeenCalled();
    expect(s.find().pricing).toMatchObject({
      discountAmount: 20,
      pointsDiscount: 40,
      total: 40,
      loyaltyRedemption: { ...lr, value: 40 },
    });
  });
});

// ---------------------------------------------------------------------------
// 9. settle coupon / points after a re-price (writeRepricedOrder)
// ---------------------------------------------------------------------------

describe('after a re-price: coupon and points follow the new pricing', () => {
  const ref = { id: 'o-1', businessId: 'r-1', orderNumber: 'ORD-1' };
  const couponLine = (amount: number) => ({
    id: 'd-c',
    code: 'SAVE20',
    couponId: 'cp-1',
    type: 'fixed',
    value: amount,
    amount,
    reason: 'coupon',
  });
  const manualLine = {
    id: 'd-m',
    type: 'fixed',
    value: 5,
    amount: 5,
    reason: 'm',
  };
  const use = () => ({
    id: 'cr-1',
    businessId: 'r-1',
    couponId: 'cp-1',
    orderId: 'o-1',
    discountAmount: 20,
    releasedAt: null,
  });
  const write = (s: ReturnType<typeof setup>, staffId: string, data: Row) =>
    s.db.client.$transaction((tx: unknown) =>
      (s.service as any).writeRepricedOrder(tx, ref, staffId, data),
    );

  it('CH-FX2: a legacy order re-priced keeps its coupon: the use is re-amounted, never released', async () => {
    const pct = { ...TERMS, type: 'percent', value: 10 };
    const legacyPricing = {
      subtotal: 150,
      taxRate: 0,
      taxAmount: 0,
      discountType: 'fixed',
      discountValue: 15,
      discountAmount: 15,
      serviceCharge: 0,
      total: 135,
      coupon: pct,
    };
    const s = setup({
      orders: [
        order({
          items: [item('i-1'), item('i-2'), item('i-3')],
          pricing: legacyPricing,
          discountsApplied: [couponLine(15)],
          balanceDue: 135,
        }),
      ],
      redemptions: [{ ...use(), discountAmount: 15 }],
    });
    // One line voided: ₹100 left, still at the coupon's minimum.
    const pricing = (s.service as any).repriceFrom(legacyPricing, [
      item('i-1'),
      item('i-2'),
    ]);
    expect(pricing).toMatchObject({ coupon: pct, discountAmount: 10 });
    await write(s, 'u-1', { pricing, auditTrail: [] });
    expect(s.redemptions[0]).toMatchObject({
      discountAmount: 10,
      releasedAt: null,
    });
    expect(s.find().discountsApplied).toEqual([couponLine(10)]);
    expect(s.find().pricing.coupon).toEqual(pct);
  });

  it('CH-FX2: a legacy order whose points no longer fit gets them back once, audited', async () => {
    const lr = {
      customerId: 'cust-1',
      points: 60,
      value: 60,
      rate: 1,
      maxPctOfBill: 50,
      seq: 1,
    };
    const legacyPricing = {
      subtotal: 150,
      taxRate: 0,
      taxAmount: 0,
      discountAmount: 0,
      serviceCharge: 0,
      pointsDiscount: 60,
      total: 90,
      loyaltyRedemption: lr,
    };
    const s = setup({
      orders: [
        order({
          customerId: 'cust-1',
          items: [item('i-1'), item('i-2'), item('i-3')],
          pricing: legacyPricing,
        }),
      ],
    });
    // ₹100 left: a 50% cap is 50 points, under the 60 spent.
    const pricing = (s.service as any).repriceFrom(legacyPricing, [
      item('i-1'),
      item('i-2'),
    ]);
    expect(pricing.loyaltyRedemption).toBeUndefined();
    const data: Row = { pricing, auditTrail: [] };
    await write(s, 'u-1', data);
    expect(s.loyalty.releaseRedemptionTx).toHaveBeenCalledTimes(1);
    expect(data.auditTrail).toEqual([
      expect.objectContaining({ action: 'order.points_dropped' }),
    ]);
  });

  it('an order row without pricing: a coupon on the new pricing re-amounts the use and only the coupon lines', async () => {
    const s = setup({
      orders: [
        order({
          pricing: null,
          discountsApplied: [couponLine(20), manualLine],
        }),
      ],
      redemptions: [use()],
    });
    const data: Row = {
      pricing: { subtotal: 100, coupon: TERMS, discountAmount: 15, total: 85 },
      auditTrail: [],
    };
    await write(s, 'u-1', data);
    expect(s.redemptions[0].discountAmount).toBe(15);
    expect(s.find().discountsApplied).toEqual([
      { ...couponLine(15) },
      manualLine,
    ]);
    expect(s.find().balanceDue).toBe(85);
  });

  it('a coupon re-amounted on a row with no discount lines at all: written as an empty list', async () => {
    const s = setup({
      orders: [
        order({
          pricing: { ...order().pricing, coupon: TERMS, discountAmount: 20 },
          discountsApplied: null,
        }),
      ],
      redemptions: [use()],
    });
    await write(s, 'u-1', {
      pricing: { coupon: TERMS, discountAmount: 12, total: 88 },
      auditTrail: [],
    });
    expect(s.find().discountsApplied).toEqual([]);
    expect(s.redemptions[0].discountAmount).toBe(12);
  });

  it('a coupon that stayed with the same amount: nothing synced', async () => {
    const s = setup({
      orders: [
        order({
          pricing: { ...order().pricing, coupon: TERMS, discountAmount: 20 },
          discountsApplied: [couponLine(20)],
        }),
      ],
      redemptions: [use()],
    });
    await write(s, 'u-1', {
      pricing: { coupon: TERMS, discountAmount: 20, total: 80 },
      auditTrail: [],
    });
    expect(s.db.client.couponRedemption.updateMany).not.toHaveBeenCalled();
  });

  it('a coupon re-amounted with the caller passing discountsApplied: maps those', async () => {
    const s = setup({
      orders: [
        order({
          pricing: { ...order().pricing, coupon: TERMS, discountAmount: 20 },
          discountsApplied: [couponLine(20)],
        }),
      ],
      redemptions: [use()],
    });
    await write(s, 'u-1', {
      pricing: { coupon: TERMS, discountAmount: 12, total: 68 },
      auditTrail: [],
      discountsApplied: [manualLine, couponLine(20)],
    });
    expect(s.find().discountsApplied).toEqual([manualLine, couponLine(12)]);
    expect(s.redemptions[0].discountAmount).toBe(12);
  });

  it('a coupon that dropped off: released, its lines removed, audited as the system', async () => {
    const s = setup({
      orders: [
        order({
          pricing: { ...order().pricing, coupon: TERMS, discountAmount: 20 },
          discountsApplied: [couponLine(20), manualLine],
        }),
      ],
      redemptions: [use()],
    });
    await write(s, 'u-1', {
      pricing: { subtotal: 60, discountAmount: 0, total: 60 },
      auditTrail: [],
    });
    const o = s.find();
    expect(o.discountsApplied).toEqual([manualLine]);
    expect(s.redemptions[0].releaseReason).toBe('removed');
    expect(o.auditTrail).toEqual([
      {
        action: 'order.coupon_dropped',
        performedBy: 'system',
        performedAt: expect.any(String),
        details: {
          code: 'SAVE20',
          reason: 'COUPON_MIN_ORDER_NOT_MET',
          minOrderValue: 100,
          triggeredBy: 'u-1',
        },
      },
    ]);
  });

  it('points dropped by a system re-price: given back with no user, audited', async () => {
    const lr = {
      customerId: 'c',
      points: 40,
      value: 40,
      rate: 1,
      maxPctOfBill: 50,
      seq: 2,
    };
    const s = setup({
      orders: [
        order({ pricing: { ...order().pricing, loyaltyRedemption: lr } }),
      ],
    });
    await write(s, 'system', {
      pricing: { subtotal: 60, discountAmount: 0, total: 60 },
      auditTrail: [],
    });
    expect(s.loyalty.releaseRedemptionTx).toHaveBeenCalledWith(s.db.client, {
      businessId: 'r-1',
      orderId: 'o-1',
      redemption: lr,
      reason: 'bill changed, points over the cap',
      userId: null,
    });
    expect(s.find().auditTrail).toEqual([
      {
        action: 'order.points_dropped',
        performedBy: 'system',
        performedAt: expect.any(String),
        details: {
          points: 40,
          reason: 'LOYALTY_REDEMPTION_CAP',
          triggeredBy: 'system',
        },
      },
    ]);
  });

  it('points dropped by a staff re-price: given back as that user', async () => {
    const lr = {
      customerId: 'c',
      points: 40,
      value: 40,
      rate: 1,
      maxPctOfBill: 50,
      seq: 2,
    };
    const s = setup({
      orders: [
        order({ pricing: { ...order().pricing, loyaltyRedemption: lr } }),
      ],
    });
    await write(s, 'u-9', {
      pricing: { subtotal: 60, discountAmount: 0, total: 60 },
      auditTrail: [],
    });
    expect(s.loyalty.releaseRedemptionTx.mock.calls[0][1].userId).toBe('u-9');
  });
});
