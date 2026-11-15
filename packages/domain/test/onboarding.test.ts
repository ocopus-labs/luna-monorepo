import { describe, expect, it } from 'vitest';
import {
  COUNTRIES,
  INDIAN_PINCODE_PATTERN,
  INDIAN_STATES,
  LAUNCH_CONFIG,
  findCountry,
  menuTemplatesFor,
  setupCapabilities,
  suggestedGstRate,
  GST_INDIA_RATES,
  IMPORT_TEMPLATE_EXAMPLE,
  isCurrentGstIndiaRate,
  defaultPricesIncludeTax,
  suggestedRegimeFor,
  INDIA_TIME_ZONE,
  businessTimeZoneFor,
  isIndianBusiness,
  isUnsetTimeZone,
  DEFAULT_FINANCIAL_YEAR_START,
  INDIA_FINANCIAL_YEAR_START,
  defaultFinancialYearStart,
  financialYearStartFor,
} from '../src';

describe('financial year start default (India: April)', () => {
  it('April for a clearly Indian business, January elsewhere', () => {
    expect(INDIA_FINANCIAL_YEAR_START).toBe(4);
    expect(DEFAULT_FINANCIAL_YEAR_START).toBe(1);
    expect(defaultFinancialYearStart({ country: 'in' })).toBe(4);
    expect(defaultFinancialYearStart({ country: 'IN', currency: 'USD' })).toBe(4);
    expect(defaultFinancialYearStart({ currency: 'INR' })).toBe(4);
    expect(defaultFinancialYearStart({ taxRegime: 'gst_india' })).toBe(4);
    expect(defaultFinancialYearStart({ country: 'us', currency: 'INR' })).toBe(1);
    expect(defaultFinancialYearStart({ country: 'uk', currency: 'GBP' })).toBe(1);
    expect(defaultFinancialYearStart({})).toBe(1);
  });

  it('a stored month always wins, January included; junk falls back to the default', () => {
    expect(financialYearStartFor(1, { country: 'in' })).toBe(1);
    expect(financialYearStartFor(7, { country: 'in' })).toBe(7);
    expect(financialYearStartFor(4, { country: 'us' })).toBe(4);
    for (const junk of [undefined, null, 0, 13, 4.5, '4', NaN]) {
      expect(financialYearStartFor(junk, { country: 'in' })).toBe(4);
      expect(financialYearStartFor(junk, { country: 'us' })).toBe(1);
    }
  });
});

describe('business time zone default (FY boundary in IST)', () => {
  it('treats empty and UTC aliases as unset', () => {
    for (const tz of ['', '  ', null, undefined, 'UTC', 'utc', 'Etc/UTC', 'GMT']) {
      expect(isUnsetTimeZone(tz)).toBe(true);
    }
    expect(isUnsetTimeZone('Asia/Kolkata')).toBe(false);
    expect(isUnsetTimeZone('Europe/London')).toBe(false);
  });

  it('a recognised country decides; otherwise INR or GST does', () => {
    expect(isIndianBusiness({ country: 'in' })).toBe(true);
    expect(isIndianBusiness({ country: 'IN', currency: 'USD' })).toBe(true);
    expect(isIndianBusiness({ country: 'us', currency: 'INR' })).toBe(false);
    expect(isIndianBusiness({ country: '', currency: 'inr' })).toBe(true);
    expect(isIndianBusiness({ taxRegime: 'gst_india' })).toBe(true);
    expect(isIndianBusiness({ country: 'Narnia', currency: 'INR' })).toBe(false);
    expect(isIndianBusiness({})).toBe(false);
  });

  it('defaults an Indian business on UTC to Asia/Kolkata and leaves others alone', () => {
    expect(businessTimeZoneFor('UTC', { country: 'in', currency: 'INR' })).toBe(INDIA_TIME_ZONE);
    expect(businessTimeZoneFor('', { country: 'IN' })).toBe('Asia/Kolkata');
    expect(businessTimeZoneFor('Asia/Calcutta', { country: 'in' })).toBe('Asia/Calcutta');
    expect(businessTimeZoneFor('UTC', { country: 'uk', currency: 'GBP' })).toBe('UTC');
    expect(businessTimeZoneFor('America/New_York', { country: 'us' })).toBe('America/New_York');
    expect(businessTimeZoneFor(undefined, { country: 'us' })).toBeNull();
  });
});

describe('onboarding vocabularies (PRD 02 §6)', () => {
  it('maps countries to regimes generically (ONB-FR-21, G3)', () => {
    expect(suggestedRegimeFor('in')).toBe('gst_india');
    expect(suggestedRegimeFor('uk')).toBe('vat_uk');
    expect(suggestedRegimeFor('GB')).toBe('vat_uk');
    expect(suggestedRegimeFor('us')).toBe('sales_tax_us');
    expect(findCountry('uk')).toMatchObject({
      defaultCurrency: 'GBP',
      defaultTimezone: 'Europe/London',
    });
  });

  it('offers only launch countries through the launch config', () => {
    const offered = COUNTRIES.filter((c) =>
      LAUNCH_CONFIG.launchCountries.includes(c.iso),
    );
    expect(offered.map((c) => c.id)).toEqual(['in']);
  });

  it('lists 36 states and UTs with unique GST codes', () => {
    expect(INDIAN_STATES).toHaveLength(36);
    expect(new Set(INDIAN_STATES.map((s) => s.gstCode)).size).toBe(36);
  });

  it('validates pincodes (FND-FR-113)', () => {
    expect(INDIAN_PINCODE_PATTERN.test('12345')).toBe(false);
    expect(INDIAN_PINCODE_PATTERN.test('560001')).toBe(true);
  });

  it('never offers service-vertical templates at launch (ONB-FR-14)', () => {
    expect(menuTemplatesFor('cafe').map((t) => t.key)).toEqual([
      'cafe',
      'bakery',
    ]);
    expect(menuTemplatesFor('restaurant').map((t) => t.key)).toEqual([
      'indian',
      'italian',
      'fast-food',
    ]);
    const truck = menuTemplatesFor('food_truck').map((t) => t.key);
    expect(truck).not.toContain('salon');
    expect(truck).not.toContain('gym');
    expect(truck).not.toContain('apparel');
    expect(truck.length).toBeGreaterThan(3);
  });

  it('offers a shop its own templates, never a menu (QA ONB-2)', () => {
    expect(menuTemplatesFor('retail').map((t) => t.key)).toEqual([
      'apparel',
      'footwear',
      'general-store',
    ]);
  });

  it('suggests 5% GST for food service', () => {
    expect(suggestedGstRate('food_truck')).toBe(5);
    expect(suggestedGstRate('retail')).toBe(18);
  });

  it('suggests a GST 2.0 default by type and retail subtype, never a blanket 18% (CQ-18)', () => {
    for (const t of ['restaurant', 'cafe', 'bar', 'food_truck']) expect(suggestedGstRate(t)).toBe(5);
    expect(suggestedGstRate('retail', 'clothing')).toBe(5);
    expect(suggestedGstRate('retail', 'grocery')).toBe(5);
    expect(suggestedGstRate('retail', 'electronics')).toBe(18);
    expect(suggestedGstRate('retail', 'general')).toBe(18);
    expect(suggestedGstRate('retail', null)).toBe(18);
    expect(suggestedGstRate('salon')).toBe(5);
    expect(suggestedGstRate('spa')).toBe(5);
    expect(suggestedGstRate('gym')).toBe(5);
    expect(suggestedGstRate('clinic')).toBe(0);
    expect(suggestedGstRate('other')).toBe(18);
    for (const t of ['restaurant', 'retail', 'salon', 'clinic', 'other']) {
      for (const sub of ['clothing', 'grocery', 'electronics', null]) {
        expect(GST_INDIA_RATES as readonly number[]).toContain(suggestedGstRate(t, sub));
      }
    }
  });

  it('the item import template example uses a current GST rate and a 6-digit HSN (CQ-18)', () => {
    expect(IMPORT_TEMPLATE_EXAMPLE.items.gstRate).toBe('5');
    expect(IMPORT_TEMPLATE_EXAMPLE.items.hsn).toMatch(/^\d{6}$/);
    expect(isCurrentGstIndiaRate(Number(IMPORT_TEMPLATE_EXAMPLE.items.gstRate))).toBe(true);
  });

  it('starts retail with MRP (tax-inclusive) prices, food service without (QA ONB-4)', () => {
    expect(defaultPricesIncludeTax('retail')).toBe(true);
    for (const t of ['restaurant', 'cafe', 'bar', 'food_truck', 'salon', undefined, null]) {
      expect(defaultPricesIncludeTax(t)).toBe(false);
    }
  });

  it('seeding the catalog follows the menu gate (menu | services)', () => {
    const owner = {
      role: 'restaurant_owner',
      businessStatus: 'active',
    } as const;
    for (const businessType of ['restaurant', 'cafe', 'bar', 'food_truck']) {
      expect(
        setupCapabilities({
          ...owner,
          businessType,
          enabledFeatures: ['pos', 'orders', 'customers', 'menu'],
        }).seedCatalog,
      ).toBe(true);
    }
    expect(
      setupCapabilities({
        ...owner,
        businessType: 'restaurant',
        enabledFeatures: ['pos', 'orders', 'customers'],
      }).seedCatalog,
    ).toBe(false);
  });
});
