import { ApiError } from '@ocopus/contract';
import { describe, expect, it, vi } from 'vitest';
import {
  cartHash,
  createBody,
  createStaffClient,
  emptyCart,
  parsePosMenu,
  parseQuote,
  parseReceipt,
  pointsValueMinor,
  promotionErrorMessage,
  quoteBody,
  setContext,
  setOrderCoupon,
  setOrderLoyaltyRedemption,
  type PosCart,
} from '../src';

// Customers phase B on the till (customers-brief §5.3, §8, §9; D5, D6):
// coupon and points on the quote/create body, the server's figures read in
// minor units, and the refusals in words.

const menu = parsePosMenu(
  {
    menuVersion: 1,
    totalCategories: 1,
    totalItems: 1,
    totalModifierGroups: 0,
    categories: [
      { id: 'c', name: 'Mains', sortOrder: 0, isActive: true, createdAt: '', updatedAt: '' },
    ],
    modifierGroups: [],
    items: [
      {
        id: 'i-thali',
        name: 'Thali',
        price: 250,
        categoryId: 'c',
        isAvailable: true,
        sortOrder: 0,
        createdAt: '',
        updatedAt: '',
      },
    ],
  },
  'INR',
);

const withLine = (cart: PosCart): PosCart => ({
  ...cart,
  lines: [
    {
      lineId: 'l1',
      menuItemId: 'i-thali',
      name: 'Thali',
      quantity: 2,
      resolvedAt: 1,
      issue: null,
      sizeId: null,
      spiceLevelId: null,
      addOnIds: [],
      groups: {},
      removals: [],
      notes: '',
    },
  ],
});

describe('cart: coupon and points', () => {
  it('sends the coupon (normalised) and the points, never the coupon with a manual discount', () => {
    let cart = withLine(setContext(emptyCart('takeaway'), { customerId: 'cus-1' }));
    cart = setContext(cart, { couponCode: ' welcome10 ', pointsToRedeem: 500 });
    const body = quoteBody(cart, menu);
    expect(body).toMatchObject({
      customerId: 'cus-1',
      couponCode: 'WELCOME10',
      loyaltyRedemption: { points: 500 },
    });
    expect(body).not.toHaveProperty('discount');
    expect(createBody(cart, menu, 'k1')).toMatchObject({
      couponCode: 'WELCOME10',
      loyaltyRedemption: { points: 500 },
    });
  });

  it('a manual discount replaces the coupon, and a coupon replaces the discount', () => {
    const base = withLine(emptyCart('takeaway'));
    const coupon = setContext(base, { couponCode: 'WELCOME10' });
    const discounted = setContext(coupon, { discount: { type: 'percentage', value: '10' } });
    expect(discounted.couponCode).toBeNull();
    expect(quoteBody(discounted, menu)).toMatchObject({
      discount: { type: 'percentage', value: 10 },
    });
    const back = setContext(discounted, { couponCode: 'WELCOME10' });
    expect(back.discount).toBeNull();
    expect(quoteBody(back, menu)).not.toHaveProperty('discount');
  });

  it('points go with the customer: a different or removed customer clears them', () => {
    const cart = withLine(
      setContext(emptyCart('takeaway'), { customerId: 'cus-1', pointsToRedeem: 200 }),
    );
    expect(cart.pointsToRedeem).toBe(200);
    expect(setContext(cart, { customerId: 'cus-2' }).pointsToRedeem).toBeNull();
    expect(setContext(cart, { customerId: null }).pointsToRedeem).toBeNull();
    expect(setContext(cart, { pointsToRedeem: 0 }).pointsToRedeem).toBeNull();
    // No customer, no redemption on the wire.
    expect(quoteBody({ ...cart, customerId: null }, menu)).not.toHaveProperty('loyaltyRedemption');
  });

  it('the hash moves with the coupon and points, and stays put for a cart without them', () => {
    const cart = withLine(setContext(emptyCart('takeaway'), { customerId: 'cus-1' }));
    const plain = cartHash(cart, 1);
    expect(cartHash({ ...cart, couponCode: null, pointsToRedeem: null }, 1)).toBe(plain);
    expect(cartHash({ ...cart, couponCode: 'A' }, 1)).not.toBe(plain);
    expect(cartHash({ ...cart, pointsToRedeem: 100 }, 1)).not.toBe(
      cartHash({ ...cart, pointsToRedeem: 200 }, 1),
    );
  });
});

describe('server figures', () => {
  it('reads the coupon, the points line and the points offer from the quote', () => {
    const q = parseQuote({
      currency: 'INR',
      pricing: {
        subtotal: 500,
        discountAmount: 50,
        pointsDiscount: 50,
        loyaltyRedemption: {
          customerId: 'cus-1',
          points: 500,
          value: 50,
          rate: 0.1,
          maxPctOfBill: 50,
          seq: 1,
        },
        coupon: {
          code: 'WELCOME10',
          couponId: 'cp1',
          type: 'percent',
          value: 10,
          minOrderValue: 300,
          maxDiscount: null,
        },
        taxAmount: 20,
        taxRate: 5,
        total: 420,
      },
      lines: [],
      loyalty: {
        enabled: true,
        balance: 1250,
        rate: 0.1,
        minimumRedemption: 100,
        maxPctOfBill: 50,
        oncePerDay: false,
        redeemedToday: false,
        maxPoints: 1250,
        maxValue: 125,
      },
    });
    expect(q.pricing).toMatchObject({
      discountMinor: 5000n,
      pointsDiscountMinor: 5000n,
      pointsRedeemed: 500,
      coupon: {
        code: 'WELCOME10',
        type: 'percent',
        value: 10,
        minOrderMinor: 30000n,
        maxDiscountMinor: null,
      },
      totalMinor: 42000n,
    });
    expect(q.loyalty).toEqual({
      enabled: true,
      balance: 1250,
      rate: 0.1,
      minimumRedemption: 100,
      maxPctOfBill: 50,
      oncePerDay: false,
      redeemedToday: false,
      maxPoints: 1250,
      maxValueMinor: 12500n,
    });
  });

  it('a quote without loyalty or promotions reads as before', () => {
    const q = parseQuote({
      currency: 'INR',
      pricing: { subtotal: 100, discountAmount: 0, taxAmount: 0, taxRate: 0, total: 100 },
      lines: [],
    });
    expect(q.loyalty).toBeNull();
    expect(q.pricing).toMatchObject({ pointsDiscountMinor: 0n, pointsRedeemed: 0, coupon: null });
  });

  it('the receipt has the coupon and the points on their own lines', () => {
    const r = parseReceipt({
      receipt: {
        business: { name: 'Chai Point' },
        order: {
          id: 'o1',
          orderNumber: 'ORD-1',
          orderType: 'takeaway',
          status: 'active',
          paymentStatus: 'paid',
          currency: 'INR',
          createdAt: '',
        },
        lines: [],
        discounts: [{ type: 'fixed', value: 45, amount: 45, code: 'WELCOME10', reason: 'coupon' }],
        pricing: {
          subtotal: 450,
          discountAmount: 45,
          pointsDiscount: 50,
          pointsRedeemed: 500,
          couponCode: 'WELCOME10',
          serviceCharge: 0,
          deliveryFee: 0,
          taxAmount: 0,
          taxLines: [],
          total: 355,
        },
        payments: [],
        totals: { paid: 355, refunded: 0, netPaid: 355, tips: 0, balanceDue: 0 },
      },
    } as never);
    expect(r.discounts).toEqual([{ label: 'Coupon WELCOME10', amountMinor: 4500n }]);
    expect(r).toMatchObject({
      couponCode: 'WELCOME10',
      pointsDiscountMinor: 5000n,
      pointsRedeemed: 500,
    });
  });

  it('shows what points are worth, rounded like the server (half up, to the paisa)', () => {
    expect(pointsValueMinor(500, 0.1, 'INR')).toBe(5000n);
    expect(pointsValueMinor(3, 0.1, 'INR')).toBe(30n);
    expect(pointsValueMinor(1, 0.125, 'INR')).toBe(13n);
    expect(pointsValueMinor(1, 0.005, 'INR')).toBe(1n);
    expect(pointsValueMinor(0, 0.1, 'INR')).toBe(0n);
    expect(pointsValueMinor(10, 0, 'INR')).toBe(0n);
  });
});

describe('refusals in words', () => {
  const loyalty = {
    enabled: true,
    balance: 1250,
    rate: 0.5,
    minimumRedemption: 100,
    maxPctOfBill: 50,
    oncePerDay: false,
    redeemedToday: false,
    maxPoints: 300,
    maxValueMinor: 15000n,
  };
  const err = (code: string, message = 'server words') =>
    new ApiError({ status: 422, code, message });

  it('says the cap in money from the server figures', () => {
    expect(promotionErrorMessage(err('LOYALTY_REDEMPTION_CAP'), { currency: 'INR', loyalty })).toBe(
      'Up to ₹150.00 (50 % of the bill)',
    );
    expect(promotionErrorMessage(err('LOYALTY_REDEMPTION_CAP'), { currency: 'INR' })).toBe(
      'server words',
    );
  });

  it('says a coupon minimum with the currency when the picker knows it', () => {
    expect(
      promotionErrorMessage(err('COUPON_MIN_ORDER_NOT_MET'), {
        currency: 'INR',
        minOrderMinor: 50000n,
      }),
    ).toBe('The order needs to be at least ₹500.00 for this coupon.');
    expect(
      promotionErrorMessage(err('COUPON_EXPIRED', 'This coupon has expired.'), { currency: 'INR' }),
    ).toBe('This coupon has expired.');
  });
});

describe('open orders', () => {
  const order = {
    order: {
      id: 'o1',
      orderNumber: 'ORD-1',
      currency: 'INR',
      pricing: { subtotal: 100, total: 90, pointsDiscount: 10 },
      items: [],
    },
  };

  it('sets and removes points with one PATCH', async () => {
    const seen: { url: string; method: string; body: unknown }[] = [];
    const fetch = vi.fn(async (req: Request) => {
      seen.push({ url: new URL(req.url).pathname, method: req.method, body: await req.json() });
      return new Response(JSON.stringify(order), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    });
    const client = createStaffClient({ baseUrl: 'https://api.test', fetch });
    const o = await setOrderLoyaltyRedemption(client, 'b1', 'o1', 100, '2026-10-10T10:00:00.000Z');
    await setOrderLoyaltyRedemption(client, 'b1', 'o1', 0);
    expect(o.pricing.pointsDiscountMinor).toBe(1000n);
    expect(seen).toEqual([
      {
        url: '/api/v1/business/b1/orders/o1/loyalty-redemption',
        method: 'PATCH',
        body: { points: 100, expectedUpdatedAt: '2026-10-10T10:00:00.000Z' },
      },
      {
        url: '/api/v1/business/b1/orders/o1/loyalty-redemption',
        method: 'PATCH',
        body: { points: 0 },
      },
    ]);
  });

  it('applies a coupon (normalised) and removes it with null', async () => {
    const bodies: unknown[] = [];
    const fetch = vi.fn(async (req: Request) => {
      bodies.push(await req.json());
      return new Response(JSON.stringify(order), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    });
    const client = createStaffClient({ baseUrl: 'https://api.test', fetch });
    await setOrderCoupon(client, 'b1', 'o1', ' welcome10');
    await setOrderCoupon(client, 'b1', 'o1', null);
    expect(bodies).toEqual([{ code: 'WELCOME10' }, { code: null }]);
  });
});
