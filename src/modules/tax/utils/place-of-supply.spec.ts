import {
  deriveStateCodeFromGstin,
  getSupplyType,
  resolvePlaceOfSupply,
} from './place-of-supply';
import { calculateTaxForOrder } from './tax-calculator';
import type { TaxSettings } from '../interfaces';

const MAHARASHTRA = '27';
const KARNATAKA = '29';

/** A valid Maharashtra (27) GSTIN. */
const MH_GSTIN = '27AAPFU0939F1ZV';
/** A valid Karnataka (29) GSTIN. */
const KA_GSTIN = '29AAPFU0939F1ZV';

const GST_SETTINGS: TaxSettings = {
  enabled: true,
  regime: 'gst_india',
  registrationNumber: MH_GSTIN,
  legalName: 'Test Business',
  regionCode: MAHARASHTRA,
  regionName: 'Maharashtra',
  defaultTaxRate: 18,
  invoicePrefix: 'INV',
  financialYearStart: 4,
};

describe('deriveStateCodeFromGstin', () => {
  it('extracts the leading state code', () => {
    expect(deriveStateCodeFromGstin(MH_GSTIN)).toBe('27');
    expect(deriveStateCodeFromGstin(KA_GSTIN)).toBe('29');
  });

  it('normalizes surrounding whitespace and case', () => {
    expect(deriveStateCodeFromGstin('  29aapfu0939f1zv ')).toBe('29');
  });

  it('returns undefined rather than guessing on unusable input', () => {
    expect(deriveStateCodeFromGstin(null)).toBeUndefined();
    expect(deriveStateCodeFromGstin(undefined)).toBeUndefined();
    expect(deriveStateCodeFromGstin('')).toBeUndefined();
    expect(deriveStateCodeFromGstin('AAPFU0939F1ZV')).toBeUndefined();
  });

  it('rejects state codes outside the valid 01–38 range', () => {
    expect(deriveStateCodeFromGstin('00AAPFU0939F1ZV')).toBeUndefined();
    expect(deriveStateCodeFromGstin('39AAPFU0939F1ZV')).toBeUndefined();
    expect(deriveStateCodeFromGstin('99AAPFU0939F1ZV')).toBeUndefined();
  });
});

describe('getSupplyType', () => {
  it('treats retail and wholesale as goods', () => {
    expect(getSupplyType('retail')).toBe('goods');
    expect(getSupplyType('wholesale')).toBe('goods');
  });

  it('treats hospitality and personal-service verticals as services', () => {
    for (const type of [
      'restaurant',
      'cafe',
      'bar',
      'salon',
      'spa',
      'gym',
      'clinic',
    ]) {
      expect(getSupplyType(type)).toBe('service');
    }
  });

  it('defaults to service when the business type is unknown or missing', () => {
    expect(getSupplyType(null)).toBe('service');
    expect(getSupplyType(undefined)).toBe('service');
    expect(getSupplyType('something-new')).toBe('service');
  });
});

describe('resolvePlaceOfSupply', () => {
  it('uses the supplier state for a service business, even for an out-of-state buyer', () => {
    // Restaurant service place-of-supply is where the service is performed.
    expect(
      resolvePlaceOfSupply({
        businessRegionCode: MAHARASHTRA,
        businessType: 'restaurant',
        customerGstin: KA_GSTIN,
      }),
    ).toBe(MAHARASHTRA);
  });

  it('follows the buyer state for a goods business with an out-of-state GSTIN', () => {
    expect(
      resolvePlaceOfSupply({
        businessRegionCode: MAHARASHTRA,
        businessType: 'retail',
        customerGstin: KA_GSTIN,
      }),
    ).toBe(KARNATAKA);
  });

  it('stays intra-state for a goods business selling to a same-state buyer', () => {
    expect(
      resolvePlaceOfSupply({
        businessRegionCode: MAHARASHTRA,
        businessType: 'retail',
        customerGstin: MH_GSTIN,
      }),
    ).toBe(MAHARASHTRA);
  });

  it('falls back to the supplier state for an unregistered walk-in buyer', () => {
    expect(
      resolvePlaceOfSupply({
        businessRegionCode: MAHARASHTRA,
        businessType: 'retail',
        customerGstin: null,
      }),
    ).toBe(MAHARASHTRA);
  });
});

describe('integration with calculateTaxForOrder', () => {
  const items = [
    { id: 'i1', name: 'Item', taxableValue: 1000, customTaxRate: 18 },
  ];

  it('splits CGST/SGST when the place of supply is the business state', () => {
    const placeOfSupply = resolvePlaceOfSupply({
      businessRegionCode: MAHARASHTRA,
      businessType: 'restaurant',
      customerGstin: KA_GSTIN,
    });

    const breakdown = calculateTaxForOrder(items, GST_SETTINGS, placeOfSupply);

    expect(breakdown.componentTotals).toEqual({ CGST: 90, SGST: 90 });
    expect(breakdown.componentTotals.IGST).toBeUndefined();
    expect(breakdown.totalTax).toBe(180);
    expect(breakdown.metadata?.isInterState).toBe(false);
  });

  it('charges IGST when a goods business ships to another state', () => {
    const placeOfSupply = resolvePlaceOfSupply({
      businessRegionCode: MAHARASHTRA,
      businessType: 'retail',
      customerGstin: KA_GSTIN,
    });

    const breakdown = calculateTaxForOrder(items, GST_SETTINGS, placeOfSupply);

    expect(breakdown.componentTotals).toEqual({ IGST: 180 });
    expect(breakdown.totalTax).toBe(180);
    expect(breakdown.metadata?.isInterState).toBe(true);
    expect(breakdown.metadata?.placeOfSupply).toBe(KARNATAKA);
  });

  it('records the resolved place of supply, not just the business state', () => {
    const breakdown = calculateTaxForOrder(items, GST_SETTINGS, KARNATAKA);
    expect(breakdown.metadata?.placeOfSupply).toBe(KARNATAKA);
    expect(breakdown.metadata?.businessState).toBe(MAHARASHTRA);
  });
});
