import { describe, expect, it } from 'vitest';
import { gstinMissing, taxedAsUnregistered } from './purchasing';

const zero = { cgstAmount: '0.00', sgstAmount: '0.00', igstAmount: '0.00' };

describe('taxedAsUnregistered (QA INV-2)', () => {
  it('rated lines and no heads: the order carries no GST for an unregistered supplier', () => {
    expect(
      taxedAsUnregistered({ supplyType: 'intra', ...zero, lines: [{ gstRate: '5.00' }] }),
    ).toBe(true);
  });

  it('heads stored win over the supplier today (a GSTIN removed after sending)', () => {
    expect(
      taxedAsUnregistered({
        supplyType: 'intra',
        ...zero,
        cgstAmount: '300.00',
        sgstAmount: '300.00',
        supplier: { taxId: null },
        lines: [{ gstRate: '5.00' }],
      }),
    ).toBe(false);
  });

  it('zero-rated lines: only when the supplier has no valid GSTIN; hidden heads decide nothing', () => {
    const lines = [{ gstRate: '0.00' }];
    expect(
      taxedAsUnregistered({ supplyType: 'intra', ...zero, supplier: { taxId: null }, lines }),
    ).toBe(true);
    expect(
      taxedAsUnregistered({
        supplyType: 'intra',
        ...zero,
        supplier: { taxId: '27AAPFU0939F1ZV' },
        lines,
      }),
    ).toBe(false);
    expect(taxedAsUnregistered({ supplyType: 'intra', ...zero, cgstAmount: null, lines })).toBe(
      false,
    );
    expect(taxedAsUnregistered({ supplyType: null, ...zero, lines })).toBe(false);
  });

  it('gstinMissing: blank or failing the checksum', () => {
    expect(gstinMissing(null)).toBe(true);
    expect(gstinMissing('27AAPFU0939F1ZX')).toBe(true);
    expect(gstinMissing('27AAPFU0939F1ZV')).toBe(false);
  });
});
