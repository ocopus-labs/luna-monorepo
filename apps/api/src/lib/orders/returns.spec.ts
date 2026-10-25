import { priceOrder, toPricingLines } from '@ocopus/domain';
import {
  allocateReturnRefund,
  orderLineValues,
  returnValueFor,
  type OrderLineValue,
} from './returns';

// ORD-4: the pure money of a return. Values come from the order's stored
// pricing only; partial returns add up exactly to what the line sold for.

const items = [
  {
    id: 'l-shirt',
    name: 'Shirt',
    menuItemId: 'm-shirt',
    quantity: 3,
    totalPrice: 3000,
    taxRate: 5,
  },
  {
    id: 'l-cap',
    name: 'Cap',
    menuItemId: 'm-cap',
    quantity: 1,
    totalPrice: 500,
    taxRate: 18,
  },
  {
    id: 'l-gone',
    name: 'Socks',
    quantity: 2,
    totalPrice: 200,
    taxRate: 5,
    status: 'cancelled',
  },
];
const live = items.filter((i) => i.status !== 'cancelled');

describe('orderLineValues', () => {
  it('reads each line from the stored per-line tax breakdown (regime pricing, with an order discount)', () => {
    const pricing = priceOrder({
      lines: toPricingLines(live),
      discount: { type: 'fixed', value: 350 },
      tax: { mode: 'regime', regime: 'gst_india', regionCode: '27' },
    });
    const values = orderLineValues(items, pricing);
    expect([...values.keys()]).toEqual(['l-shirt', 'l-cap']);
    const shirt = values.get('l-shirt');
    const cap = values.get('l-cap');
    // 350 off 3500 = 10 % off each line: 2700 @ 5 %, 450 @ 18 %.
    expect(shirt).toMatchObject({
      quantity: 3,
      taxable: 2700,
      tax: 135,
      total: 2835,
      taxRate: 5,
    });
    expect(cap).toMatchObject({
      quantity: 1,
      taxable: 450,
      tax: 81,
      total: 531,
      taxRate: 18,
    });
    // The lines add up to the invoice.
    expect(shirt.total + cap.total).toBeCloseTo(pricing.total, 2);
  });

  it('without a breakdown, allocates discount, points and service charge like priceOrder and the tax pro-rata', () => {
    const pricing = priceOrder({
      lines: toPricingLines(live),
      discount: { type: 'percentage', value: 10 },
      pointsValue: 35,
      serviceChargeRate: 5,
      tax: { mode: 'flat' },
    });
    const values = orderLineValues(items, pricing);
    const sum = [...values.values()].reduce(
      (s, v) => ({ taxable: s.taxable + v.taxable, tax: s.tax + v.tax }),
      { taxable: 0, tax: 0 },
    );
    expect(sum.taxable).toBeCloseTo(
      pricing.subtotal -
        pricing.discountAmount -
        (pricing.pointsDiscount ?? 0) +
        pricing.serviceCharge,
      2,
    );
    expect(sum.tax).toBeCloseTo(pricing.taxAmount, 2);
    expect(sum.taxable + sum.tax).toBeCloseTo(pricing.total, 2);
  });

  it('CAT-9: a variant line keeps its variant id (the return line records it)', () => {
    const withVariant = [
      {
        ...live[0],
        variantId: 'v-shirt-m',
        variant: { id: 'v-shirt-m', label: 'M / Blue' },
      },
      live[1],
    ];
    const pricing = priceOrder({
      lines: toPricingLines(withVariant),
      tax: { mode: 'regime', regime: 'gst_india', regionCode: '27' },
    });
    const values = orderLineValues(withVariant, pricing);
    expect(values.get('l-shirt')?.variantId).toBe('v-shirt-m');
    expect(values.get('l-shirt')?.variantLabel).toBe('M / Blue');
    expect(values.get('l-cap')).not.toHaveProperty('variantId');
    expect(values.get('l-cap')).not.toHaveProperty('variantLabel');
  });

  it('leaves the delivery fee and its tax out of every line', () => {
    const pricing = priceOrder({
      lines: toPricingLines(live),
      deliveryFee: 40,
      deliveryFeeTaxed: true,
      tax: { mode: 'regime', regime: 'gst_india', regionCode: '27' },
    });
    const total = [...orderLineValues(items, pricing).values()].reduce(
      (s, v) => s + v.total,
      0,
    );
    expect(total).toBeCloseTo(
      pricing.total - 40 - (pricing.deliveryFeeTax ?? 0),
      2,
    );
  });

  it('TAX-2: a tax-inclusive line is worth exactly its inclusive price, in full and piece by piece', () => {
    const lines = [
      {
        id: 'l-kurta',
        name: 'Kurta',
        quantity: 3,
        totalPrice: 2997,
        taxRate: 5,
        taxInclusive: true,
      },
      { id: 'l-cap', name: 'Cap', quantity: 1, totalPrice: 999, taxRate: 18 },
    ];
    const pricing = priceOrder({
      lines: toPricingLines(lines).map((l, i) => ({
        ...l,
        ...(lines[i].taxInclusive && { taxInclusive: true }),
      })),
      tax: {
        mode: 'regime',
        regime: 'gst_india',
        regionCode: '27',
        pricesIncludeTax: true,
      },
    });
    const kurta = orderLineValues(lines, pricing).get('l-kurta');
    expect(kurta.total).toBe(2997);
    expect(kurta.taxable + kurta.tax).toBeCloseTo(2997, 2);
    // One ₹999 piece, then the other two.
    const one = returnValueFor(kurta, 1);
    expect(one.total).toBeCloseTo(999, 2);
    const rest = returnValueFor(kurta, 2, { quantity: 1, ...one });
    expect(one.total + rest.total).toBeCloseTo(2997, 2);
    // The bill adds up: every line returned gives back the whole invoice.
    const all = [...orderLineValues(lines, pricing).values()].reduce(
      (s, v) => s + v.total,
      0,
    );
    expect(all).toBeCloseTo(pricing.total, 2);
  });

  it('is empty for an order with no live lines', () => {
    expect(orderLineValues([], {}).size).toBe(0);
    expect(orderLineValues('nope', null).size).toBe(0);
  });
});

describe('returnValueFor', () => {
  const line: OrderLineValue = {
    lineId: 'l',
    name: 'Shirt',
    menuItemId: null,
    quantity: 3,
    taxRate: 5,
    taxable: 1000,
    tax: 50,
    total: 1050,
  };

  it('values a partial quantity pro-rata, to the paisa', () => {
    expect(returnValueFor(line, 1)).toEqual({
      taxable: 333.33,
      tax: 16.67,
      total: 350,
    });
  });

  it('gives the last units exactly what is left, so the pieces add up to the line', () => {
    const first = returnValueFor(line, 1);
    const second = returnValueFor(line, 1, { quantity: 1, ...first });
    const last = returnValueFor(line, 1, {
      quantity: 2,
      taxable: first.taxable + second.taxable,
      tax: first.tax + second.tax,
    });
    expect(first.taxable + second.taxable + last.taxable).toBeCloseTo(1000, 2);
    expect(first.tax + second.tax + last.tax).toBeCloseTo(50, 2);
    expect(last).toEqual({ taxable: 333.34, tax: 16.66, total: 350 });
  });

  it('is zero for nothing', () => {
    expect(returnValueFor(line, 0)).toEqual({ taxable: 0, tax: 0, total: 0 });
  });
});

describe('allocateReturnRefund', () => {
  it('takes the largest holding first', () => {
    expect(
      allocateReturnRefund(70, [
        { id: 'b', held: 40 },
        { id: 'a', held: 60 },
      ]),
    ).toEqual([
      { paymentId: 'a', amount: 60 },
      { paymentId: 'b', amount: 10 },
    ]);
  });

  it('is deterministic on ties and skips empty payments', () => {
    expect(
      allocateReturnRefund(50, [
        { id: 'z', held: 30 },
        { id: 'y', held: 30 },
        { id: 'x', held: 0 },
      ]),
    ).toEqual([
      { paymentId: 'y', amount: 30 },
      { paymentId: 'z', amount: 20 },
    ]);
  });

  it('is null on an over-refund', () => {
    expect(allocateReturnRefund(100.01, [{ id: 'a', held: 100 }])).toBeNull();
  });

  it('is empty for a zero value', () => {
    expect(allocateReturnRefund(0, [{ id: 'a', held: 10 }])).toEqual([]);
  });
});
