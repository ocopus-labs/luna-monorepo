// RX-03 purchase GST (money path): place of supply from the outlet's
// GSTIN/state, intra vs inter from the supplier's state, per-head rounding,
// exact totals, and the TAX-1 default rate (apparel slab) on purchases.
import { Prisma } from '@prisma/client';
import {
  defaultPurchaseGstRate,
  lineGstHeads,
  purchaseSupplyType,
  purchaseTaxContextOf,
  purchaseTotals,
} from './purchase-tax';

const D = (v: string | number) => new Prisma.Decimal(v);
const GSTIN_MH = '27AAPFU0939F1ZV';

describe('purchaseTaxContextOf', () => {
  it('takes the outlet state from its registered GSTIN, over the typed state', () => {
    const ctx = purchaseTaxContextOf({
      tax: {
        regime: 'gst_india',
        registrationNumber: GSTIN_MH,
        regionCode: '29',
        defaultTaxRate: 5,
      },
      inventory: { poApprovalThreshold: 50000 },
    });
    expect(ctx).toEqual({
      gst: true,
      placeOfSupply: '27',
      defaultTaxRate: 5,
      approvalThreshold: 50000,
    });
  });

  it('falls back to Settings › Tax state without a valid GSTIN', () => {
    const ctx = purchaseTaxContextOf({
      tax: {
        regime: 'gst_india',
        registrationNumber: 'nope',
        regionCode: '29',
      },
    });
    expect(ctx.placeOfSupply).toBe('29');
    expect(ctx.approvalThreshold).toBe(0);
  });

  it('is no GST for any other regime', () => {
    const ctx = purchaseTaxContextOf({
      tax: { regime: 'vat_eu', regionCode: '27' },
    });
    expect(ctx.gst).toBe(false);
    expect(ctx.placeOfSupply).toBeNull();
  });
});

describe('purchaseSupplyType', () => {
  const ctx = { gst: true, placeOfSupply: '27' };
  it('same state = intra (CGST + SGST)', () => {
    expect(purchaseSupplyType(ctx, '27')).toBe('intra');
  });
  it('another state = inter (IGST)', () => {
    expect(purchaseSupplyType(ctx, '29')).toBe('inter');
  });
  it('an unknown supplier or outlet state = intra', () => {
    expect(purchaseSupplyType(ctx, null)).toBe('intra');
    expect(purchaseSupplyType({ gst: true, placeOfSupply: null }, '29')).toBe(
      'intra',
    );
  });
  it('no GST = null', () => {
    expect(
      purchaseSupplyType({ gst: false, placeOfSupply: null }, '27'),
    ).toBeNull();
  });
});

describe('lineGstHeads: per-head rounding, half-up to the paisa', () => {
  it('intra: CGST and SGST each rounded on its own half rate, so always equal', () => {
    // 333.33 × 2.5 % = 8.33325 → 8.33 each; 16.66 in all (IGST would be 16.67).
    const h = lineGstHeads(D('333.33'), D(5), 'intra');
    expect(h.cgst.toFixed(2)).toBe('8.33');
    expect(h.sgst.toFixed(2)).toBe('8.33');
    expect(h.igst.toFixed(2)).toBe('0.00');
  });

  it('inter: IGST on the full rate', () => {
    const h = lineGstHeads(D('333.33'), D(5), 'inter');
    expect(h.igst.toFixed(2)).toBe('16.67');
    expect(h.cgst.isZero() && h.sgst.isZero()).toBe(true);
  });

  it('half a paisa rounds up', () => {
    // 10.10 × 9 % = 0.909 → 0.91; 10.10 × 18 % = 1.818 → 1.82
    expect(lineGstHeads(D('10.10'), D(18), 'intra').cgst.toFixed(2)).toBe(
      '0.91',
    );
    expect(lineGstHeads(D('10.10'), D(18), 'inter').igst.toFixed(2)).toBe(
      '1.82',
    );
    // 0.50 × 2.5 % = 0.0125 → 0.01
    expect(lineGstHeads(D('0.50'), D(5), 'intra').cgst.toFixed(2)).toBe('0.01');
  });

  it('no GST, a zero rate or no supply type = no tax', () => {
    expect(lineGstHeads(D(100), D(0), 'intra').cgst.isZero()).toBe(true);
    expect(lineGstHeads(D(100), D(18), null).igst.isZero()).toBe(true);
  });
});

describe('purchaseTotals', () => {
  it('sums the rounded line heads (no re-rounding) and total = taxable + heads', () => {
    const lines = [D('333.33'), D('333.33'), D('333.34')].map((t) => ({
      taxable: t,
      ...lineGstHeads(t, D(5), 'intra'),
    }));
    const t = purchaseTotals(lines);
    expect(t.taxable.toFixed(2)).toBe('1000.00');
    // 8.33 + 8.33 + 8.33 (333.34 × 2.5 % = 8.3335 → 8.33)
    expect(t.cgst.toFixed(2)).toBe('24.99');
    expect(t.sgst.toFixed(2)).toBe('24.99');
    expect(t.total.toFixed(2)).toBe('1049.98');
    expect(t.total.eq(t.taxable.add(t.cgst).add(t.sgst).add(t.igst))).toBe(
      true,
    );
  });
});

describe('defaultPurchaseGstRate (TAX-1 rules on the supplier’s price)', () => {
  const ctx = { gst: true, defaultTaxRate: 18 };
  const after = new Date('2026-10-20T00:00:00.000Z');

  it('apparel HSN 61: 5 % up to ₹2,500 a piece, 18 % above', () => {
    expect(
      defaultPurchaseGstRate(
        ctx,
        { hsn: '6109', quantity: D(10), taxable: D(12000) },
        after,
      ),
    ).toBe(5);
    expect(
      defaultPurchaseGstRate(
        ctx,
        { hsn: '6109', quantity: D(10), taxable: D(26000) },
        after,
      ),
    ).toBe(18);
  });

  it('before 22 Sep 2025 the item’s configured rate holds', () => {
    expect(
      defaultPurchaseGstRate(
        ctx,
        { hsn: '6109', customTaxRate: 12, quantity: D(10), taxable: D(12000) },
        new Date('2025-09-01T00:00:00.000Z'),
      ),
    ).toBe(12);
  });

  it('a line no rule covers: the item’s own rate, else the business default', () => {
    expect(
      defaultPurchaseGstRate(
        ctx,
        { hsn: '3304', customTaxRate: 28, quantity: D(1), taxable: D(100) },
        after,
      ),
    ).toBe(28);
    expect(
      defaultPurchaseGstRate(
        ctx,
        { hsn: '3304', quantity: D(1), taxable: D(100) },
        after,
      ),
    ).toBe(18);
  });

  it('not on GST: 0', () => {
    expect(
      defaultPurchaseGstRate(
        { gst: false, defaultTaxRate: 18 },
        { hsn: '6109', quantity: D(1), taxable: D(100) },
        after,
      ),
    ).toBe(0);
  });
});
