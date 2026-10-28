/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-return -- the in-memory money db and jest mock args are untyped */
// CH-9 characterisation: quoteOrder. The branches of OrderService's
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
  STAFF,
  MANAGER,
  TERMS,
  RESTAURANT,
  setup,
  quoteLine,
  type Row,
  muteLoggers,
} from '../../../test/helpers/order-pricing-harness';

muteLoggers();

// ---------------------------------------------------------------------------
// 8. quoteOrder
// ---------------------------------------------------------------------------

describe('quoteOrder', () => {
  const TEN_OFF = {
    id: 'p-10',
    name: 'Ten off',
    kind: 'percent_off',
    value: 10,
    target: { menuItemIds: ['m-1'] },
  };
  const quote = (s: OrderService, dto: Row, actor: Row = MANAGER) =>
    s.quoteOrder(
      'r-1',
      { orderType: 'takeaway', items: [quoteLine()], ...dto } as never,
      actor,
    );

  it('a plain quote: the outlet currency, no extras', async () => {
    const { service } = setup();
    const res = await quote(service, {});
    expect(res.currency).toBe('AED');
    expect(res.taxRegime).toBe('regular');
    expect(res.taxNote).toBeNull();
    expect(res.pricing).toMatchObject({
      subtotal: 100,
      discountAmount: 0,
      total: 100,
      taxContext: { mode: 'flat' },
    });
    expect(res.lines).toEqual([
      {
        lineIndex: 0,
        menuItemId: 'm-1',
        name: 'Item',
        quantity: 2,
        basePrice: 50,
        modifierUnitPrice: 0,
        totalPrice: 100,
        taxRate: 0,
      },
    ]);
    expect(Object.keys(res)).toEqual([
      'pricing',
      'currency',
      'lines',
      'taxRegime',
      'taxNote',
    ]);
  });

  it("the business's service charge rate on a dine-in quote; no orderType counts as dine-in", async () => {
    const { service } = setup({
      restaurants: [{ ...RESTAURANT, settings: { serviceCharge: 10 } }],
    });
    const res = await service.quoteOrder(
      'r-1',
      { items: [quoteLine()], discount: { type: 'fixed', value: 20 } } as never,
      MANAGER,
    );
    expect(res.pricing).toMatchObject({
      subtotal: 100,
      discountAmount: 20,
      serviceChargeRate: 10,
      serviceCharge: 8,
      total: 88,
    });
    const takeaway = await quote(service, {});
    expect(takeaway.pricing).toMatchObject({ serviceCharge: 0, total: 100 });
  });

  it('a running buy-1-get-1 one unit short: the quote hints at it', async () => {
    const { service } = setup();
    jest.spyOn(service as any, 'runningSchemes').mockResolvedValue([
      {
        id: 'p-b1g1',
        name: 'Buy 1 get 1',
        kind: 'buy_x_get_y',
        buyQty: 1,
        getQty: 1,
        target: { menuItemIds: ['m-1'] },
      },
    ]);
    const res = await quote(service, { items: [quoteLine(1)] });
    expect(res.promotionHints).toEqual([
      {
        promotionId: 'p-b1g1',
        name: 'Buy 1 get 1',
        kind: 'buy_x_get_y',
        addQty: 1,
        getQty: 1,
        getPercent: 100,
      },
    ]);
    expect(res.pricing.total).toBe(50);
  });

  it('points asked for that are worth nothing: a redemption with value 0', async () => {
    const { service } = setup();
    const res = await quote(service, {
      customerId: 'cust-1',
      loyaltyRedemption: { points: 0 },
    });
    expect(res.pricing.pointsDiscount).toBeUndefined();
    expect(res.pricing.loyaltyRedemption).toEqual({
      customerId: 'cust-1',
      points: 0,
      value: 0,
      rate: 1,
      maxPctOfBill: 50,
      seq: 1,
    });
    expect(res.pricing.total).toBe(100);
  });

  it('no outlet row: currency INR', async () => {
    const { service } = setup({ restaurants: [] });
    const res = await quote(service, {});
    expect(res.currency).toBe('INR');
    expect(res.pricing.total).toBe(100);
  });

  it('running schemes: the line discount is re-stamped on what the scheme left; quote lines carry the scheme', async () => {
    const { service } = setup();
    const running = jest
      .spyOn(service as any, 'runningSchemes')
      .mockResolvedValue([TEN_OFF]);
    const res = await quote(service, {
      items: [quoteLine(2, { discount: { type: 'percentage', value: 10 } })],
    });
    expect(running).toHaveBeenCalledWith(
      'r-1',
      expect.objectContaining({ currency: 'AED' }),
      expect.any(Date),
    );
    expect(res.pricing).toMatchObject({
      subtotal: 81,
      promotionAmount: 10,
      lineDiscountAmount: 9,
      total: 81,
    });
    expect(res.lines[0]).toEqual({
      lineIndex: 0,
      menuItemId: 'm-1',
      name: 'Item',
      quantity: 2,
      basePrice: 50,
      modifierUnitPrice: 0,
      totalPrice: 100,
      taxRate: 0,
      lineDiscountAmount: 9,
      promotionId: 'p-10',
      promotionName: 'Ten off',
      promotionAmount: 10,
    });
  });

  it('running schemes without line discounts: no lineDiscountAmount on the quote line', async () => {
    const { service } = setup();
    jest.spyOn(service as any, 'runningSchemes').mockResolvedValue([TEN_OFF]);
    const res = await quote(service, {});
    expect(res.lines[0]).toMatchObject({
      promotionId: 'p-10',
      promotionAmount: 10,
    });
    expect(res.lines[0].lineDiscountAmount).toBeUndefined();
    expect(res.pricing.total).toBe(90);
  });

  it('a line discount without schemes: the quote line shows its gross amount', async () => {
    const { service } = setup();
    const res = await quote(service, {
      items: [quoteLine(2, { discount: { type: 'fixed', value: 15 } })],
    });
    expect(res.lines[0].lineDiscountAmount).toBe(15);
    expect(res.lines[0].promotionId).toBeUndefined();
    expect(res.pricing).toMatchObject({ subtotal: 85, total: 85 });
  });

  it('an order discount with line discounts: range on the net subtotal, cap over both', async () => {
    const { service } = setup();
    const lined = [quoteLine(2, { discount: { type: 'fixed', value: 10 } })];
    // 10 + 10 % of 90 = 19 % of the bill: within the STAFF cap.
    const ok = await quote(
      service,
      { items: lined, discount: { type: 'percentage', value: 10 } },
      STAFF,
    );
    expect(ok.pricing).toMatchObject({
      subtotal: 90,
      lineDiscountAmount: 10,
      discountType: 'percentage',
      discountValue: 10,
      discountAmount: 9,
      total: 81,
    });
    // 10 + 15 % of 90 = 23.5 %: above it.
    await expect(
      quote(
        service,
        { items: lined, discount: { type: 'percentage', value: 15 } },
        STAFF,
      ),
    ).rejects.toMatchObject({
      response: { code: 'DISCOUNT_REQUIRES_MANAGER' },
    });
    // The order discount's own range is on the net subtotal (90), for anyone.
    await expect(
      quote(service, { items: lined, discount: { type: 'fixed', value: 95 } }),
    ).rejects.toThrow('A fixed discount (95) cannot exceed the subtotal (90)');
  });

  it('a customer: the advisory points offer is returned as `loyalty`', async () => {
    const { service, loyalty } = setup();
    const res = await quote(service, {
      customerId: 'cust-1',
      discount: { type: 'fixed', value: 10 },
    });
    expect(loyalty.quoteRedemption).toHaveBeenCalledWith('r-1', 'cust-1', 90);
    expect((res as Row).loyalty).toEqual({
      balance: 500,
      maxPoints: 50,
      maxValue: 50,
    });
    expect(res.pricing.loyaltyRedemption).toBeUndefined();
  });

  it('a null points offer is left off', async () => {
    const { service, loyalty } = setup();
    loyalty.quoteRedemption.mockResolvedValue(null);
    const res = await quote(service, { customerId: 'cust-1' });
    expect('loyalty' in res).toBe(false);
  });

  it('points asked for: previewed and priced, valued at what the engine took', async () => {
    const { service, loyalty, db } = setup();
    const res = await quote(service, {
      customerId: 'cust-1',
      loyaltyRedemption: { points: 30 },
    });
    expect(loyalty.assertRedemptionAllowed).toHaveBeenCalledWith(
      expect.anything(),
      30,
      500,
      100,
    );
    expect(loyalty.assertNotRedeemedToday).toHaveBeenCalledWith(
      'r-1',
      'cust-1',
    );
    expect(db.client.loyaltyAccount.findFirst).toHaveBeenCalledWith({
      where: { businessId: 'r-1', customerId: 'cust-1' },
      select: { points: true },
    });
    expect(res.pricing).toMatchObject({ pointsDiscount: 30, total: 70 });
    expect(res.pricing.loyaltyRedemption).toEqual({
      customerId: 'cust-1',
      points: 30,
      value: 30,
      rate: 1,
      maxPctOfBill: 50,
      seq: 1,
    });
  });

  it('points asked for without a customer: 422 LOYALTY_CUSTOMER_REQUIRED', async () => {
    const { service } = setup();
    await expect(
      quote(service, { loyaltyRedemption: { points: 30 } }),
    ).rejects.toMatchObject({
      response: { code: 'LOYALTY_CUSTOMER_REQUIRED' },
    });
  });

  it('a coupon code: priced by the server and returned on the pricing', async () => {
    const { service, coupons } = setup();
    const res = await quote(service, { couponCode: 'SAVE20' });
    expect(coupons.validateAndCompute).toHaveBeenCalledWith('r-1', 'SAVE20', {
      subtotal: 100,
      orderType: 'takeaway',
      channel: 'pos',
      audience: 'staff',
      customerId: null,
      isFirstOrder: undefined,
    });
    expect(res.pricing).toMatchObject({
      coupon: TERMS,
      discountType: 'fixed',
      discountValue: 20,
      discountAmount: 20,
      total: 80,
    });
  });

  it('a coupon and a manual discount together: 409 COUPON_DISCOUNT_LOCKED', async () => {
    const { service } = setup();
    await expect(
      quote(service, {
        couponCode: 'SAVE20',
        discount: { type: 'fixed', value: 5 },
      }),
    ).rejects.toMatchObject({ response: { code: 'COUPON_DISCOUNT_LOCKED' } });
  });

  describe('delivery', () => {
    const charge = (over: Row = {}) => ({
      fee: 30,
      zoneId: null,
      zoneName: null,
      bandId: null,
      bandMaxKm: null,
      distanceKm: null,
      estimatedMinutes: null,
      minOrderAmount: null,
      override: null,
      ...over,
    });
    const deliveryQuote = (s: OrderService) =>
      quote(s, {
        orderType: 'delivery',
        deliveryLocation: { lat: 18.5, lng: 73.8 },
      });

    it('a zone: fee taxed with the bill, zone echoed, no band', async () => {
      const { service } = setup();
      const spy = jest
        .spyOn(service as any, 'deliveryChargeFor')
        .mockResolvedValue(
          charge({
            zoneId: 'z-1',
            zoneName: 'Near',
            estimatedMinutes: 25,
            minOrderAmount: 50,
            distanceKm: 1.2,
          }),
        );
      const res = await deliveryQuote(service);
      expect(spy).toHaveBeenCalledWith(
        'r-1',
        expect.objectContaining({ orderType: 'delivery' }),
        100,
        { city: 'Pune' },
        'manager',
      );
      expect(res.pricing).toMatchObject({
        deliveryFee: 30,
        deliveryFeeTaxed: true,
        deliveryFeeTax: 0,
        total: 130,
      });
      expect(res.deliveryZone).toEqual({
        zoneId: 'z-1',
        zoneName: 'Near',
        estimatedMinutes: 25,
        minOrderAmount: 50,
      });
      expect(res.deliveryBand).toBeNull();
      expect('deliveryFeeOverride' in res).toBe(false);
    });

    it('a distance band: band echoed, no zone', async () => {
      const { service } = setup();
      jest.spyOn(service as any, 'deliveryChargeFor').mockResolvedValue(
        charge({
          fee: 45,
          bandId: 'b-1',
          bandMaxKm: 5,
          distanceKm: 3.4,
          estimatedMinutes: 35,
        }),
      );
      const res = await deliveryQuote(service);
      expect(res.deliveryZone).toBeNull();
      expect(res.deliveryBand).toEqual({
        bandId: 'b-1',
        maxKm: 5,
        distanceKm: 3.4,
        estimatedMinutes: 35,
        minOrderAmount: null,
      });
      expect(res.pricing.total).toBe(145);
    });

    it("a manager's override: the fee replaced, the matched fee echoed", async () => {
      const { service } = setup();
      jest
        .spyOn(service as any, 'deliveryChargeFor')
        .mockResolvedValue(
          charge({ fee: 0, override: { amount: 0, matchedFee: 30 } }),
        );
      const res = await deliveryQuote(service);
      expect(res.deliveryFeeOverride).toEqual({ amount: 0, matchedFee: 30 });
      expect(res.deliveryZone).toBeNull();
      expect(res.deliveryBand).toBeNull();
      expect(res.pricing.deliveryFee).toBeUndefined();
      expect(res.pricing.total).toBe(100);
    });

    it('not a delivery: no delivery charge is asked for', async () => {
      const { service } = setup();
      const spy = jest.spyOn(service as any, 'deliveryChargeFor');
      const res = await quote(service, {});
      expect(spy).not.toHaveBeenCalled();
      expect('deliveryZone' in res).toBe(false);
    });
  });
});
