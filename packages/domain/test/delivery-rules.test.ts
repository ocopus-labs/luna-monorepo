import { describe, expect, it } from 'vitest';
import {
  COD_REFUSAL_CODES,
  DEFAULT_DELIVERY_SETTINGS,
  DELIVERY_FEE_TAX_LINE_ID,
  bandsProblem,
  codRefusal,
  deliverySettingsOf,
  freeDeliveryApplies,
  haversineKm,
  matchDeliveryBand,
  priceOrder,
  principalSupplyRate,
  type DeliverySettings,
} from '../src';

describe('haversineKm', () => {
  it('is 0 for the same point and symmetric', () => {
    expect(haversineKm([18.52, 73.85], [18.52, 73.85])).toBe(0);
    const a = haversineKm([18.52, 73.85], [18.53, 73.86]);
    const b = haversineKm([18.53, 73.86], [18.52, 73.85]);
    expect(a).toBeCloseTo(b, 10);
  });

  it('matches known distances (1° of latitude ≈ 111.2 km; Pune–Mumbai ≈ 120 km)', () => {
    expect(haversineKm([0, 0], [1, 0])).toBeCloseTo(111.19, 1);
    expect(haversineKm([18.5204, 73.8567], [19.076, 72.8777])).toBeGreaterThan(115);
    expect(haversineKm([18.5204, 73.8567], [19.076, 72.8777])).toBeLessThan(125);
  });
});

describe('matchDeliveryBand', () => {
  const bands = [
    { id: 'b5', maxKm: 5 },
    { id: 'b2', maxKm: 2 },
    { id: 'b8', maxKm: 8, isActive: false },
    { id: 'b10', maxKm: 10 },
  ];

  it('picks the nearest band covering the distance, whatever the order', () => {
    expect(matchDeliveryBand(bands, 0)?.id).toBe('b2');
    expect(matchDeliveryBand(bands, 1.99)?.id).toBe('b2');
    expect(matchDeliveryBand(bands, 3)?.id).toBe('b5');
  });

  it('puts a point exactly on an edge in that band, not the next', () => {
    expect(matchDeliveryBand(bands, 2)?.id).toBe('b2');
    expect(matchDeliveryBand(bands, 5)?.id).toBe('b5');
  });

  it('skips inactive bands and answers null beyond the last', () => {
    expect(matchDeliveryBand(bands, 7)?.id).toBe('b10');
    expect(matchDeliveryBand(bands, 10.01)).toBeNull();
    expect(matchDeliveryBand(bands, Number.NaN)).toBeNull();
    expect(matchDeliveryBand(bands, -1)).toBeNull();
    expect(matchDeliveryBand([], 1)).toBeNull();
  });
});

describe('bandsProblem', () => {
  it('accepts up to six strictly increasing reaches in (0, 50]', () => {
    expect(bandsProblem([])).toBeNull();
    expect(bandsProblem([1, 2, 3, 4, 5, 50].map((maxKm) => ({ maxKm })))).toBeNull();
  });

  it('refuses seven bands, bad reaches and non-increasing ones', () => {
    expect(bandsProblem([1, 2, 3, 4, 5, 6, 7].map((maxKm) => ({ maxKm })))).toBe('too_many');
    expect(bandsProblem([{ maxKm: 0 }])).toBe('bad_distance');
    expect(bandsProblem([{ maxKm: 51 }])).toBe('bad_distance');
    expect(bandsProblem([{ maxKm: Number.NaN }])).toBe('bad_distance');
    expect(bandsProblem([{ maxKm: 3 }, { maxKm: 3 }])).toBe('not_increasing');
    expect(bandsProblem([{ maxKm: 5 }, { maxKm: 3 }])).toBe('not_increasing');
  });
});

describe('deliverySettingsOf', () => {
  it('fills the plan defaults (COD cap ₹2,000, verified phone on)', () => {
    expect(deliverySettingsOf(undefined)).toEqual(DEFAULT_DELIVERY_SETTINGS);
    expect(DEFAULT_DELIVERY_SETTINGS.codCap).toBe(2000);
    expect(DEFAULT_DELIVERY_SETTINGS.codNeedsVerifiedPhone).toBe(true);
    expect(DEFAULT_DELIVERY_SETTINGS.firstOrderPrepaid).toBe(false);
  });

  it('keeps an explicit null (no cap / never free) and drops junk', () => {
    const s = deliverySettingsOf({ codCap: null, freeAbove: null, codFor: { takeaway: false } });
    expect(s.codCap).toBeNull();
    expect(s.freeAbove).toBeNull();
    expect(s.codFor).toEqual({ delivery: true, takeaway: false });
    const junk = deliverySettingsOf({ codCap: -5, freeAbove: 'abc', windows: [1], liveLocation: 'yes' });
    expect(junk.codCap).toBe(2000);
    expect(junk.freeAbove).toBeNull();
    expect(junk.windows).toBeNull();
    expect(junk.liveLocation).toBe(true);
  });

  it('rounds money to the paisa and reads numeric strings', () => {
    expect(deliverySettingsOf({ freeAbove: '499.999' }).freeAbove).toBe(500);
    expect(deliverySettingsOf({ freeAbove: 299.5 }).freeAbove).toBe(299.5);
  });
});

describe('freeDeliveryApplies', () => {
  it('applies at or above the threshold only', () => {
    expect(freeDeliveryApplies(500, 500)).toBe(true);
    expect(freeDeliveryApplies(500, 499.99)).toBe(false);
    expect(freeDeliveryApplies(null, 10_000)).toBe(false);
    expect(freeDeliveryApplies(0, 10)).toBe(false);
    expect(freeDeliveryApplies(500, Number.NaN)).toBe(false);
  });
});

describe('codRefusal (plan §4.12)', () => {
  const base: DeliverySettings = { ...DEFAULT_DELIVERY_SETTINGS };
  const ok = { orderType: 'delivery', total: 500, verifiedPhone: true, isFirstOrder: false };

  it('allows a verified, under-cap delivery and any dine-in', () => {
    expect(codRefusal(base, ok)).toBeNull();
    expect(codRefusal(base, { ...ok, orderType: 'dine_in', verifiedPhone: false })).toBeNull();
  });

  it('switch off per order type', () => {
    expect(codRefusal({ ...base, codFor: { delivery: false, takeaway: true } }, ok)).toBe('cod_off');
    const pickup = { ...ok, orderType: 'takeaway', verifiedPhone: false, total: 99_999 };
    expect(codRefusal(base, pickup)).toBeNull();
    expect(codRefusal({ ...base, codFor: { delivery: true, takeaway: false } }, pickup)).toBe('cod_off');
  });

  it('cap: above refuses, exactly at the cap passes, null cap never refuses', () => {
    expect(codRefusal(base, { ...ok, total: 2000.01 })).toBe('above_cap');
    expect(codRefusal(base, { ...ok, total: 2000 })).toBeNull();
    expect(codRefusal({ ...base, codCap: null }, { ...ok, total: 1e6 })).toBeNull();
  });

  it('verified phone: required by default, off when the owner turns it off', () => {
    expect(codRefusal(base, { ...ok, verifiedPhone: false })).toBe('needs_verified_phone');
    expect(codRefusal({ ...base, codNeedsVerifiedPhone: false }, { ...ok, verifiedPhone: false })).toBeNull();
  });

  it('first order prepaid: refuses a known first order, passes an unknown one', () => {
    const s = { ...base, firstOrderPrepaid: true };
    expect(codRefusal(s, { ...ok, isFirstOrder: true })).toBe('first_order_prepaid');
    expect(codRefusal(s, { ...ok, isFirstOrder: false })).toBeNull();
    expect(codRefusal(s, { ...ok, isFirstOrder: undefined })).toBeNull();
    expect(codRefusal(base, { ...ok, isFirstOrder: true })).toBeNull();
  });

  it('orders the refusals: off, then cap, then phone, then first order', () => {
    const all = { ...base, firstOrderPrepaid: true };
    const worst = { orderType: 'delivery', total: 9999, verifiedPhone: false, isFirstOrder: true };
    expect(codRefusal({ ...all, codFor: { delivery: false, takeaway: true } }, worst)).toBe('cod_off');
    expect(codRefusal(all, worst)).toBe('above_cap');
    expect(codRefusal(all, { ...worst, total: 10 })).toBe('needs_verified_phone');
    expect(codRefusal(all, { ...worst, total: 10, verifiedPhone: true })).toBe('first_order_prepaid');
    expect(COD_REFUSAL_CODES.above_cap).toBe('COD_ABOVE_CAP');
  });
});

describe('GST on the delivery fee (plan §4.13)', () => {
  const food = [
    { id: 'a', name: 'Thali', amount: 300, taxRate: 5, taxCode: '996331' },
    { id: 'b', name: 'Lassi', amount: 100, taxRate: 5, taxCode: '996331' },
  ];

  it('is off unless asked: the fee stays outside tax (old orders re-price unchanged)', () => {
    const p = priceOrder({ lines: food, deliveryFee: 40, tax: { mode: 'flat' } });
    expect(p.taxAmount).toBe(20);
    expect(p.total).toBe(460);
    expect(p.deliveryFeeTax).toBeUndefined();
    expect(p.deliveryFeeTaxed).toBeUndefined();
  });

  it('flat mode: the fee is taxed at the restaurant rate and inside taxAmount', () => {
    const p = priceOrder({ lines: food, deliveryFee: 40, deliveryFeeTaxed: true, tax: { mode: 'flat' } });
    expect(p.deliveryFeeTax).toBe(2);
    expect(p.deliveryFeeTaxRate).toBe(5);
    expect(p.taxAmount).toBe(22);
    expect(p.total).toBe(462);
    expect(p.deliveryFeeTaxed).toBe(true);
  });

  it('regime mode: one more breakdown line, split like the food (CGST + SGST)', () => {
    const p = priceOrder({
      lines: food,
      deliveryFee: 40,
      deliveryFeeTaxed: true,
      tax: { mode: 'regime', regime: 'gst_india', regionCode: 'MH', placeOfSupply: 'MH' },
    });
    const line = p.taxBreakdown!.items.find((i) => i.itemId === DELIVERY_FEE_TAX_LINE_ID)!;
    expect(line.taxableValue).toBe(40);
    expect(line.taxRate).toBe(5);
    expect(line.totalTax).toBe(2);
    expect(line.components.map((c) => c.name).sort()).toEqual(['CGST', 'SGST']);
    expect(p.deliveryFeeTax).toBe(2);
    expect(p.taxAmount).toBe(22);
    expect(p.total).toBe(462);
  });

  it('no fee, a zero fee or a free (waived) delivery: no fee tax', () => {
    const p = priceOrder({ lines: food, deliveryFee: 0, deliveryFeeTaxed: true, tax: { mode: 'flat' } });
    expect(p.deliveryFeeTax).toBe(0);
    expect(p.taxAmount).toBe(20);
    expect(p.total).toBe(420);
  });

  it('never under s.9(5): the operator pays the GST', () => {
    const p = priceOrder({
      lines: food.map((l) => ({ ...l, taxRate: 0 })),
      deliveryFee: 40,
      deliveryFeeTaxed: true,
      tax: { mode: 'flat', orderTaxRegime: 'ecom_9_5' },
    });
    expect(p.deliveryFeeTax).toBe(0);
    expect(p.taxAmount).toBe(0);
    expect(p.total).toBe(440);
  });

  it('zero-rated food: the fee follows it (0%)', () => {
    const p = priceOrder({
      lines: [{ id: 'a', name: 'Bread', amount: 100, taxRate: 0 }],
      deliveryFee: 30,
      deliveryFeeTaxed: true,
      tax: { mode: 'flat' },
    });
    expect(p.deliveryFeeTax).toBe(0);
    expect(p.total).toBe(130);
  });

  it('follows a coupon-discounted cart (the fee is not discounted)', () => {
    const p = priceOrder({
      lines: food,
      discount: { type: 'fixed', value: 100 },
      deliveryFee: 40,
      deliveryFeeTaxed: true,
      tax: { mode: 'flat' },
    });
    expect(p.taxAmount).toBe(17); // 300 × 5% + 40 × 5%
    expect(p.total).toBe(357);
  });
});

describe('principalSupplyRate', () => {
  it('takes the rate carrying the largest taxable value', () => {
    const lines = [
      { id: 'a', name: 'Food', amount: 300, taxRate: 5 },
      { id: 'b', name: 'Merch', amount: 100, taxRate: 18, taxCode: '6109' },
    ];
    expect(principalSupplyRate(lines, [300, 100])).toEqual({ taxRate: 5 });
    expect(principalSupplyRate(lines, [100, 300])).toEqual({ taxRate: 18, taxCode: '6109' });
  });

  it('a tie goes to the higher rate; a fully discounted cart uses list amounts', () => {
    const lines = [
      { id: 'a', name: 'A', amount: 100, taxRate: 5 },
      { id: 'b', name: 'B', amount: 100, taxRate: 12 },
    ];
    expect(principalSupplyRate(lines, [100, 100])?.taxRate).toBe(12);
    expect(principalSupplyRate(lines, [0, 0])?.taxRate).toBe(12);
    expect(principalSupplyRate([], [])).toBeNull();
  });
});
