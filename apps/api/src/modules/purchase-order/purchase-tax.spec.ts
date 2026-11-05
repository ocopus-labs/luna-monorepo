// RX-03 purchase GST (money path): place of supply from the outlet's
// GSTIN/state, intra vs inter from the supplier's state, per-head rounding,
// exact totals, and the TAX-1 default rate (apparel slab) on purchases.
import { Prisma } from '@prisma/client';
import {
  defaultPurchaseGstRate,
  lineGstHeads,
  poTaxedAsUnregistered,
  purchaseHeadsSupply,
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
      claimsItc: true,
      placeOfSupply: '27',
      defaultTaxRate: 5,
      approvalThreshold: 50000,
    });
  });

  it('a food business claims no ITC unless Settings › Tax says it may; composition never', () => {
    const tax = { regime: 'gst_india', regionCode: '29' };
    expect(purchaseTaxContextOf({ tax }).claimsItc).toBe(true);
    expect(purchaseTaxContextOf({ tax }, 'restaurant').claimsItc).toBe(false);
    expect(purchaseTaxContextOf({ tax }, 'cafe').claimsItc).toBe(false);
    expect(purchaseTaxContextOf({ tax }, 'retail').claimsItc).toBe(true);
    const specified = { tax: { ...tax, gstConfig: { claimInputTax: true } } };
    expect(purchaseTaxContextOf(specified, 'restaurant').claimsItc).toBe(true);
    const composition = {
      tax: { ...tax, gstConfig: { compositionScheme: true } },
    };
    expect(purchaseTaxContextOf(composition, 'retail').claimsItc).toBe(false);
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

describe('purchaseHeadsSupply (QA INV-2)', () => {
  it('a supplier with a valid GSTIN keeps the supply type', () => {
    expect(purchaseHeadsSupply('intra', { taxId: GSTIN_MH })).toBe('intra');
    expect(purchaseHeadsSupply('inter', { taxId: GSTIN_MH })).toBe('inter');
  });

  it('no GSTIN, a blank one or one failing its checksum: no heads', () => {
    expect(purchaseHeadsSupply('intra', { taxId: null })).toBeNull();
    expect(purchaseHeadsSupply('intra', { taxId: '  ' })).toBeNull();
    expect(
      purchaseHeadsSupply('inter', { taxId: '27AAPFU0939F1ZX' }),
    ).toBeNull();
  });

  it('no supplier yet (a draft) is an estimate with GST; not on GST stays none', () => {
    expect(purchaseHeadsSupply('intra', null)).toBe('intra');
    expect(purchaseHeadsSupply(null, { taxId: GSTIN_MH })).toBeNull();
  });

  it('with no heads, a line is its taxable value', () => {
    const heads = lineGstHeads(
      D('16200'),
      D(5),
      purchaseHeadsSupply('intra', { taxId: null }),
    );
    expect(
      purchaseTotals([{ taxable: D('16200'), ...heads }]).total.toFixed(2),
    ).toBe('16200.00');
  });
});

describe('poTaxedAsUnregistered (QA INV-2)', () => {
  const lines = [{ gstRate: '5.00' }];
  it('rated lines and no heads: taxed as unregistered', () => {
    expect(
      poTaxedAsUnregistered({
        supplyType: 'intra',
        cgstAmount: '0.00',
        sgstAmount: '0.00',
        igstAmount: '0.00',
        lines,
      }),
    ).toBe(true);
  });
  it('zero-rated lines and no heads: unregistered only when the supplier has no valid GSTIN', () => {
    const base = {
      supplyType: 'intra',
      cgstAmount: '0.00',
      sgstAmount: '0.00',
      igstAmount: '0.00',
      lines: [{ gstRate: '0.00' }],
    };
    expect(poTaxedAsUnregistered({ ...base, supplier: { taxId: null } })).toBe(
      true,
    );
    expect(
      poTaxedAsUnregistered({ ...base, supplier: { taxId: GSTIN_MH } }),
    ).toBe(false);
  });

  it('heads present, no rated line, not on GST, or heads hidden: not', () => {
    const base = { cgstAmount: '0.00', sgstAmount: '0.00', igstAmount: '0.00' };
    expect(
      poTaxedAsUnregistered({
        supplyType: 'inter',
        ...base,
        igstAmount: '600.00',
        lines,
      }),
    ).toBe(false);
    expect(
      poTaxedAsUnregistered({
        supplyType: 'intra',
        ...base,
        lines: [{ gstRate: '0.00' }],
      }),
    ).toBe(false);
    expect(poTaxedAsUnregistered({ supplyType: null, ...base, lines })).toBe(
      false,
    );
    expect(
      poTaxedAsUnregistered({
        supplyType: 'intra',
        ...base,
        cgstAmount: null,
        lines,
      }),
    ).toBe(false);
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
