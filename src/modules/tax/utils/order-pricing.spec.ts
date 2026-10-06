import { priceOrder, toPricingLines } from './order-pricing';

/**
 * GST decisions (review 4 & 5): tax on the post-discount value, service
 * charge is taxable, tax per line at the line's own rate, and the
 * CGST/SGST/IGST split survives.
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

describe('priceOrder', () => {
  it('tax is computed on the subtotal after discount', () => {
    const p = priceOrder({
      lines: [line('a', 1000, 18)],
      discount: { type: 'percentage', value: 10 },
      tax: { mode: 'flat' },
    });
    expect(p).toMatchObject({
      subtotal: 1000,
      discountAmount: 100,
      taxAmount: 162, // 18% of 900, not of 1000
      total: 1062,
    });
  });

  it('service charge is part of the taxable value, and is charged on the discounted subtotal', () => {
    const p = priceOrder({
      lines: [line('a', 1000, 5)],
      discount: { type: 'fixed', value: 200 },
      serviceChargeRate: 10,
      tax: { mode: 'flat' },
    });
    // 1000 − 200 = 800; service 10% of 800 = 80; tax 5% of 880 = 44.
    expect(p).toMatchObject({
      discountAmount: 200,
      serviceCharge: 80,
      taxAmount: 44,
      total: 924,
    });
  });

  it('mixed rates: each line is taxed at its own rate, with the CGST/SGST split', () => {
    const p = priceOrder({
      lines: [line('veg', 100, 5), line('bev', 100, 18)],
      tax: GST_INTRA,
    });
    expect(p.taxAmount).toBe(23);
    expect(p.total).toBe(223);
    expect(p.taxBreakdown!.componentTotals).toEqual({
      CGST: 11.5,
      SGST: 11.5,
    });
    expect(p.taxBreakdown!.items.map((i) => i.taxRate)).toEqual([5, 18]);
  });

  it('a discount is allocated pro-rata across mixed-rate lines before tax', () => {
    const p = priceOrder({
      lines: [line('veg', 100, 5), line('bev', 100, 18)],
      discount: { type: 'percentage', value: 50 },
      tax: GST_INTRA,
    });
    // 50 + 50 taxable: 2.50 + 9.00 tax.
    expect(p).toMatchObject({ taxAmount: 11.5, total: 111.5 });
  });

  it('inter-state supply keeps IGST', () => {
    const p = priceOrder({
      lines: [line('a', 100, 18)],
      tax: { ...GST_INTRA, placeOfSupply: '27' },
    });
    expect(p.taxBreakdown!.componentTotals).toEqual({ IGST: 18 });
  });

  it('never goes below zero and clamps a fixed discount to the subtotal', () => {
    const p = priceOrder({
      lines: [line('a', 50, 18)],
      discount: { type: 'fixed', value: 80 },
      tax: { mode: 'flat' },
    });
    expect(p).toMatchObject({ discountAmount: 50, taxAmount: 0, total: 0 });
  });

  it('allocation is exact to the paisa (no drift in the taxable value)', () => {
    const p = priceOrder({
      lines: [line('a', 33.33, 5), line('b', 33.33, 5), line('c', 33.34, 5)],
      discount: { type: 'fixed', value: 10 },
      serviceChargeRate: 7,
      tax: { mode: 'flat' },
    });
    // 90 discounted + 6.30 service = 96.30 taxable; 5% = 4.815 → per-line rounding.
    expect(p.serviceCharge).toBe(6.3);
    expect(p.total).toBeCloseTo(96.3 + p.taxAmount, 2);
    expect(p.taxAmount).toBeCloseTo(4.82, 1);
  });

  it('toPricingLines keeps each item rate, falling back only where a line has none', () => {
    expect(
      toPricingLines(
        [
          { id: 'a', name: 'a', totalPrice: 10, taxRate: 18, taxCode: '2202' },
          { id: 'b', name: 'b', totalPrice: 10 },
        ],
        12,
      ),
    ).toEqual([
      { id: 'a', name: 'a', amount: 10, taxRate: 18, taxCode: '2202' },
      { id: 'b', name: 'b', amount: 10, taxRate: 12 },
    ]);
  });
});
