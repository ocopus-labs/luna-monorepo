import { describe, expect, it } from 'vitest';
import {
  SERVICE_CHARGE_ORDER_TYPES,
  calculateTaxForOrder,
  priceOrder,
  serviceChargeApplies,
  splitHalves,
} from '../src/pricing';
import { DEFAULT_TAX_SETTINGS } from '../src/pricing-tax-types';

const GST = { mode: 'regime' as const, regime: 'gst_india' as const, regionCode: 'MH' };

describe('QA P2-3: GST halves add up to the tax', () => {
  it('₹295 at 5 % is ₹14.75 of tax, split 7.38 + 7.37', () => {
    const p = priceOrder({
      lines: [{ id: 'a', name: 'Paneer', amount: 295, taxRate: 5 }],
      tax: GST,
    });
    expect(p.taxAmount).toBe(14.75);
    expect(p.total).toBe(309.75);
    const c = p.taxBreakdown!.items[0].components;
    expect(c.map((x) => x.name)).toEqual(['CGST', 'SGST']);
    expect(c[0].amount + c[1].amount).toBeCloseTo(14.75, 10);
    expect(c[0].amount).toBe(7.38);
    expect(c[1].amount).toBe(7.37);
    expect(p.taxBreakdown!.componentTotals).toEqual({ CGST: 7.38, SGST: 7.37 });
  });

  it('every amount from ₹0.01 to ₹500 splits exactly, at 5 / 12 / 18 %', () => {
    for (const rate of [5, 12, 18]) {
      for (let paise = 1; paise <= 50_000; paise += 7) {
        const taxable = paise / 100;
        const b = calculateTaxForOrder(
          [{ id: 'x', name: 'x', customTaxRate: rate, taxableValue: taxable }],
          { ...DEFAULT_TAX_SETTINGS, enabled: true, regime: 'gst_india', regionCode: 'MH' },
        );
        const whole = Math.round(((taxable * rate) / 100) * 100);
        const [cg, sg] = b.items[0].components;
        expect(Math.round(cg.amount * 100) + Math.round(sg.amount * 100)).toBe(whole);
        expect(Math.round(b.totalTax * 100)).toBe(whole);
      }
    }
  });

  it('inter-state IGST is the whole tax, unchanged', () => {
    const b = calculateTaxForOrder(
      [{ id: 'x', name: 'x', customTaxRate: 5, taxableValue: 295 }],
      { ...DEFAULT_TAX_SETTINGS, enabled: true, regime: 'gst_india', regionCode: 'MH' },
      'KA',
    );
    expect(b.items[0].components).toEqual([{ name: 'IGST', rate: 5, amount: 14.75 }]);
  });

  it('splitHalves gives the odd paisa to the first half and never loses one', () => {
    expect(splitHalves(14.75)).toEqual([7.38, 7.37]);
    expect(splitHalves(14.76)).toEqual([7.38, 7.38]);
    expect(splitHalves(0.01)).toEqual([0.01, 0]);
    expect(splitHalves(0)).toEqual([0, 0]);
    const [a, b] = splitHalves(-14.75);
    expect(Math.round(a * 100) + Math.round(b * 100)).toBe(-1475);
  });
});

describe('QA P0-4: service charge by order type', () => {
  const lines = [{ id: 'a', name: 'Thali', amount: 200, taxRate: 5 }];

  it('dine-in is the only charged type', () => {
    expect(SERVICE_CHARGE_ORDER_TYPES).toEqual(['dine_in']);
    expect(serviceChargeApplies('dine_in')).toBe(true);
    for (const t of ['takeaway', 'online', 'delivery', '', null, undefined]) {
      expect(serviceChargeApplies(t)).toBe(false);
    }
  });

  it('a dine-in order takes the rate; takeaway, online and delivery take none', () => {
    const dine = priceOrder({ lines, serviceChargeRate: 10, orderType: 'dine_in', tax: GST });
    expect(dine.serviceCharge).toBe(20);
    expect(dine.serviceChargeRate).toBe(10);
    // Tax on the subtotal + service charge: 220 × 5 % = 11.
    expect(dine.taxAmount).toBe(11);
    expect(dine.total).toBe(231);
    for (const orderType of ['takeaway', 'online', 'delivery']) {
      const p = priceOrder({ lines, serviceChargeRate: 10, orderType, tax: GST });
      expect(p.serviceCharge).toBe(0);
      expect(p.serviceChargeRate).toBeUndefined();
      expect(p.total).toBe(210);
    }
  });

  it('a flat charge follows the same rule', () => {
    expect(priceOrder({ lines, flatServiceCharge: 15, orderType: 'takeaway', tax: GST }).serviceCharge).toBe(0);
    expect(priceOrder({ lines, flatServiceCharge: 15, orderType: 'dine_in', tax: GST }).serviceCharge).toBe(15);
  });

  it('no order type keeps the rate as passed (a re-price of an existing order)', () => {
    expect(priceOrder({ lines, serviceChargeRate: 10, tax: GST }).serviceCharge).toBe(20);
    expect(priceOrder({ lines, serviceChargeRate: 10, orderType: null, tax: GST }).serviceCharge).toBe(20);
  });
});

describe('QA P1-9: default SAC for food service', () => {
  it('restaurants, cafes, bars and food trucks file unlabelled lines under 996331', async () => {
    const { defaultHsnFor, RESTAURANT_SERVICE_SAC } = await import('../src/onboarding');
    expect(RESTAURANT_SERVICE_SAC).toBe('996331');
    for (const t of ['restaurant', 'cafe', 'bar', 'food_truck']) expect(defaultHsnFor(t)).toBe('996331');
    for (const t of ['salon', 'retail', '', null, undefined]) expect(defaultHsnFor(t)).toBeNull();
  });
});
