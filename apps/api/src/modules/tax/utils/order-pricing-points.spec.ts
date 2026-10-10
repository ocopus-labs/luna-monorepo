import { priceOrder } from './order-pricing';

/**
 * Loyalty points as a second discount line (D6, BE-CUS-01): taken off after
 * the coupon / manual discount and before service charge and tax, clamped to
 * what is left of the subtotal, and allocated pro rata with the discount
 * across lines of different GST rates, exact to the paisa. Every expected
 * number below is worked by hand in the comment beside it.
 */

const line = (id: string, amount: number, taxRate: number) => ({
  id,
  name: id,
  amount,
  taxRate,
});
const GST_INTRA = {
  mode: 'regime' as const,
  regime: 'gst_india' as const,
  regionCode: '29',
  placeOfSupply: '29',
};

describe('priceOrder with pointsValue: clamping', () => {
  it('points are clamped to the subtotal left after the discount', () => {
    // 100 − 30 discount = 70 left; ₹500 of points can only take 70.
    const p = priceOrder({
      lines: [line('a', 100, 5)],
      discount: { type: 'fixed', value: 30 },
      pointsValue: 500,
      tax: { mode: 'flat' },
    });
    expect(p).toMatchObject({
      subtotal: 100,
      discountAmount: 30,
      pointsDiscount: 70,
      taxAmount: 0,
      total: 0,
    });
  });

  it('a 100% discount leaves nothing for points (no points line)', () => {
    const p = priceOrder({
      lines: [line('a', 100, 5)],
      discount: { type: 'percentage', value: 100 },
      pointsValue: 40,
      tax: { mode: 'flat' },
    });
    expect(p.pointsDiscount).toBeUndefined();
    expect(p).toMatchObject({ discountAmount: 100, total: 0 });
  });

  it('negative or non-numeric points are ignored', () => {
    for (const pointsValue of [-50, Number.NaN]) {
      const p = priceOrder({
        lines: [line('a', 100, 0)],
        pointsValue,
        tax: { mode: 'flat' },
      });
      expect(p.pointsDiscount).toBeUndefined();
      expect(p.total).toBe(100);
    }
  });

  it('points alone are not a manual discount: no discountType, discountAmount 0', () => {
    // 200 − 50 points = 150; 18% = 27 → 177.
    const p = priceOrder({
      lines: [line('a', 200, 18)],
      pointsValue: 50,
      tax: { mode: 'flat' },
    });
    expect(p.discountType).toBeUndefined();
    expect(p).toMatchObject({
      discountAmount: 0,
      pointsDiscount: 50,
      taxAmount: 27,
      total: 177,
    });
  });

  it('points never eat the delivery fee (it sits outside the taxable value)', () => {
    // 100 of food, ₹500 of points → 100 off; the ₹40 fee is still charged.
    const p = priceOrder({
      lines: [line('a', 100, 5)],
      pointsValue: 500,
      deliveryFee: 40,
      tax: { mode: 'flat' },
    });
    expect(p).toMatchObject({
      pointsDiscount: 100,
      deliveryFee: 40,
      total: 40,
    });
  });
});

describe('priceOrder with pointsValue: allocation across GST rates', () => {
  it('discount + points are allocated pro rata to 5% and 18% lines', () => {
    // 15 discount + 15 points = 30 off a 100 + 200 bill: 10 and 20.
    // Taxable 90 @5% = 4.50, 180 @18% = 32.40 → tax 36.90; 270 + 36.90.
    const p = priceOrder({
      lines: [line('veg', 100, 5), line('bev', 200, 18)],
      discount: { type: 'fixed', value: 15 },
      pointsValue: 15,
      tax: GST_INTRA,
    });
    expect(p).toMatchObject({
      subtotal: 300,
      discountAmount: 15,
      pointsDiscount: 15,
      taxAmount: 36.9,
      total: 306.9,
    });
    expect(p.taxBreakdown?.items.map((i) => i.taxableValue)).toEqual([90, 180]);
    expect(p.taxBreakdown?.items.map((i) => i.totalTax)).toEqual([4.5, 32.4]);
    expect(p.taxBreakdown?.componentTotals).toEqual({
      CGST: 18.45,
      SGST: 18.45,
    });
  });

  it('the split is exact to the paisa: the rounding drift lands on the last line', () => {
    // 5 discount + 5 points = 10 off 33.33 / 33.33 / 33.34. Pro rata that is
    // 3.333 / 3.333 / 3.334 → 3.33 / 3.33 / 3.33 = 9.99, so the last line
    // takes the 0.01: taxable 30.00 each, summing to exactly 90.00.
    // Tax: 1.50 (5%) + 5.40 + 5.40 (18%) = 12.30.
    const p = priceOrder({
      lines: [line('a', 33.33, 5), line('b', 33.33, 18), line('c', 33.34, 18)],
      discount: { type: 'fixed', value: 5 },
      pointsValue: 5,
      tax: GST_INTRA,
    });
    const taxable = p.taxBreakdown?.items.map((i) => i.taxableValue);
    expect(taxable).toEqual([30, 30, 30]);
    expect(Math.round(taxable.reduce((s, v) => s + v, 0) * 100)).toBe(9000);
    expect(p).toMatchObject({
      subtotal: 100,
      discountAmount: 5,
      pointsDiscount: 5,
      taxAmount: 12.3,
      total: 102.3,
    });
  });
});

describe('priceOrder with pointsValue: service charge', () => {
  it('service charge is computed on the base after discount AND points', () => {
    // 1000 − 100 discount − 200 points = 700; service 10% = 70 (not 90);
    // taxable 770 @5% = 38.50 → 808.50.
    const p = priceOrder({
      lines: [line('a', 1000, 5)],
      discount: { type: 'fixed', value: 100 },
      pointsValue: 200,
      serviceChargeRate: 10,
      tax: { mode: 'flat' },
    });
    expect(p).toMatchObject({
      discountAmount: 100,
      pointsDiscount: 200,
      serviceCharge: 70,
      taxAmount: 38.5,
      total: 808.5,
    });
  });

  it('a flat service charge is unchanged by points', () => {
    // 500 − 100 points = 400 + flat 25 service = 425 taxable @18% = 76.50.
    const p = priceOrder({
      lines: [line('a', 500, 18)],
      pointsValue: 100,
      flatServiceCharge: 25,
      tax: { mode: 'flat' },
    });
    expect(p).toMatchObject({
      serviceCharge: 25,
      taxAmount: 76.5,
      total: 501.5,
    });
  });
});
