// TAX-1: rate rules (foundations-plan §5, docs/tax/gst-rate-rules.md).
import { describe, expect, it } from 'vitest';
import {
  TAX_RULE_SETS,
  currentTaxRuleSet,
  evaluateTaxRules,
  perUnitTaxableValue,
  priceOrder,
  taxRuleSetFor,
  taxRuleSupplyDate,
  toPricingLines,
  withTaxRules,
  type PricingInput,
  type PricingLine,
  type TaxContext,
} from '../src';

const GST: TaxContext = { mode: 'regime', regime: 'gst_india', regionCode: '27' };
const IN = currentTaxRuleSet('gst_india')!;
const AFTER = '2026-10-24T09:00:00.000Z';

const line = (id: string, amount: number, quantity: number, taxCode?: string, taxRate = 5): PricingLine => ({
  id,
  name: id,
  amount,
  taxRate,
  quantity,
  ...(taxCode && { taxCode }),
});

const rateOf = (hsn: string | undefined, taxableValue: number, quantity = 1, configuredRate = 12) =>
  evaluateTaxRules(IN, { hsn, configuredRate, quantity, taxableValue }, '2025-10-01');

describe('the India rule set (Notification 9/2025-CT(Rate))', () => {
  it('is the current set of gst_india only, version 1, on IST', () => {
    expect(IN).toMatchObject({ id: 'in-gst', version: 1, regime: 'gst_india', utcOffsetMinutes: 330 });
    expect(currentTaxRuleSet('vat_uk')).toBeNull();
    expect(currentTaxRuleSet('custom')).toBeNull();
    expect(currentTaxRuleSet(undefined)).toBeNull();
    expect(TAX_RULE_SETS['in-gst']!.map((s) => s.version)).toEqual([1]);
  });

  it('every rule starts on 22 Sep 2025 and has a unique id', () => {
    const ids = IN.rules.map((r) => r.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const r of IN.rules) expect(r.effectiveFrom).toBe('2025-09-22');
  });

  it.each([
    ['61', 'knitted apparel'],
    ['6109', 'T-shirts'],
    ['62034200', 'trousers'],
    ['6211', 'other garments'],
    ['6302', 'bed linen'],
    ['6305', 'a 4-digit sack heading (the carve-out needs 6 digits)'],
    ['6401', 'waterproof footwear'],
    ['64039990', 'leather footwear'],
    ['6405', 'other footwear'],
  ])('HSN %s (%s): 5%% up to ₹2,500 a unit, 18%% above', (hsn) => {
    expect(rateOf(hsn, 2500).rate).toBe(5);
    expect(rateOf(hsn, 2500.01).rate).toBe(18);
    expect(rateOf(hsn, 10).rate).toBe(5);
  });

  it.each([
    ['630532', 'FIBCs'],
    ['63053300', 'PE/PP strip sacks'],
    ['6309', 'worn clothing'],
    ['631010', 'rags'],
    ['6406', 'parts of footwear'],
    ['6501', 'textile caps (another chapter)'],
    ['996331', 'restaurant service'],
    ['2202', 'aerated drinks'],
    ['', 'no HSN'],
    [undefined, 'no HSN'],
  ] as Array<[string | undefined, string]>)('HSN %s (%s) matches no rule: the configured rate', (hsn) => {
    expect(rateOf(hsn, 3000)).toEqual({ rate: 12 });
  });

  it('reads the HSN digits only (spaces, dots)', () => {
    expect(rateOf('6403 99 90', 3000)).toEqual({ rate: 18, ruleId: 'in-footwear-6403-gt' });
    expect(rateOf('6109.10.00', 900)).toEqual({ rate: 5, ruleId: 'in-apparel-61-lte' });
  });

  it('tests the value per unit, to the paisa', () => {
    expect(perUnitTaxableValue({ quantity: 3, taxableValue: 7500 })).toBe(2500);
    expect(perUnitTaxableValue({ quantity: 3, taxableValue: 7500.01 })).toBe(2500);
    expect(perUnitTaxableValue({ quantity: 0, taxableValue: 3000 })).toBe(3000);
    expect(perUnitTaxableValue({ taxableValue: 3000 })).toBe(3000);
    expect(rateOf('6109', 3000, 2).rate).toBe(5);
    expect(rateOf('6109', 7500.03, 3).rate).toBe(18);
  });

  it('is not in force before 22 Sep 2025', () => {
    const before = evaluateTaxRules(IN, { hsn: '6109', configuredRate: 12, quantity: 1, taxableValue: 3000 }, '2025-09-21');
    expect(before).toEqual({ rate: 12 });
    const on = evaluateTaxRules(IN, { hsn: '6109', configuredRate: 12, quantity: 1, taxableValue: 3000 }, '2025-09-22');
    expect(on.rate).toBe(18);
  });

  it('honours effectiveTo and category rules (engine contract)', () => {
    const set = {
      ...IN,
      rules: [
        { id: 'old', match: { taxCategory: 'x' }, rate: 7, effectiveFrom: '2020-01-01', effectiveTo: '2025-09-21' },
        { id: 'new', match: { taxCategory: 'x' }, rate: 9, effectiveFrom: '2025-09-22' },
      ],
    };
    const l = { taxCategory: 'x', configuredRate: 1, taxableValue: 10 };
    expect(evaluateTaxRules(set, l, '2025-09-21')).toEqual({ rate: 7, ruleId: 'old' });
    expect(evaluateTaxRules(set, l, '2025-09-22')).toEqual({ rate: 9, ruleId: 'new' });
    expect(evaluateTaxRules(set, { ...l, taxCategory: 'y' }, '2025-09-22')).toEqual({ rate: 1 });
  });
});

describe('supply date on the statutory clock', () => {
  it('reads instants at IST (+05:30), not UTC', () => {
    expect(taxRuleSupplyDate(IN, '2025-09-21T18:29:59.999Z')).toBe('2025-09-21');
    expect(taxRuleSupplyDate(IN, '2025-09-21T18:30:00.000Z')).toBe('2025-09-22');
    expect(taxRuleSupplyDate(IN, new Date('2025-09-22T00:10:00+05:30'))).toBe('2025-09-22');
    expect(taxRuleSupplyDate(IN, 'not a date')).toBeNull();
  });
});

describe('priceOrder with rate rules', () => {
  const base = (over: Partial<PricingInput> = {}): PricingInput => ({
    lines: [line('jacket', 3200, 1, '6201')],
    tax: GST,
    ...over,
  });

  it('without a stamp or supplyAt, nothing changes (pre-TAX-1 orders, old callers)', () => {
    const p = priceOrder(base());
    expect(p.taxBreakdown!.items[0]!.taxRate).toBe(5);
    expect(p.taxAmount).toBe(160);
    expect(p.taxRules).toBeUndefined();
    expect(p.taxBreakdown!.items[0]!.taxRule).toBeUndefined();
  });

  it('effective-date boundary: 23:59:59 IST on 21 Sep keeps the configured rate, 00:00 on 22 Sep is 18%', () => {
    const before = priceOrder(base({ supplyAt: '2025-09-21T18:29:59.999Z' }));
    const after = priceOrder(base({ supplyAt: '2025-09-21T18:30:00.000Z' }));
    expect(before.taxAmount).toBe(160);
    expect(before.taxRules).toBeUndefined();
    expect(after.taxAmount).toBe(576);
    expect(after.taxRules).toEqual({ set: 'in-gst', version: 1, supplyDate: '2025-09-22' });
    expect(after.taxBreakdown!.items[0]).toMatchObject({ taxRate: 18, taxRule: 'in-apparel-62-gt' });
  });

  it('a percentage discount moves a piece below the slab', () => {
    const full = priceOrder(base({ lines: [line('blazer', 2800, 1, '6203')], supplyAt: AFTER }));
    const off = priceOrder(
      base({ lines: [line('blazer', 2800, 1, '6203')], discount: { type: 'percentage', value: 15 }, supplyAt: AFTER }),
    );
    expect(full.taxBreakdown!.items[0]!.taxRate).toBe(18);
    expect(off.taxBreakdown!.items[0]!.taxRate).toBe(5);
    expect(off.taxAmount).toBe(119); // 5% of 2,380
    expect(off.total).toBe(2499);
  });

  it('per unit, not per line: quantity 3 at ₹999 is 5%, one ₹2,997 piece is 18%', () => {
    const three = priceOrder(base({ lines: [line('tee', 2997, 3, '6109')], supplyAt: AFTER }));
    const one = priceOrder(base({ lines: [line('tee', 2997, 1, '6109')], supplyAt: AFTER }));
    expect(three.taxBreakdown!.items[0]!.taxRate).toBe(5);
    expect(one.taxBreakdown!.items[0]!.taxRate).toBe(18);
  });

  it('keeps per-head rounding: CGST and SGST each rounded on the line', () => {
    // 5% of 999.9 = 49.995: each half 24.9975 → 25.00, so 50.00 in all.
    const p = priceOrder(base({ lines: [line('tee', 999.9, 1, '6109', 12)], supplyAt: AFTER }));
    expect(p.taxBreakdown!.items[0]!.components).toEqual([
      { name: 'CGST', rate: 2.5, amount: 25 },
      { name: 'SGST', rate: 2.5, amount: 25 },
    ]);
    expect(p.taxAmount).toBe(50);
  });

  it('lines with no rule price exactly as without rules', () => {
    const lines = [line('pizza', 600, 2, '996331'), line('cola', 180, 3, '2202', 18), line('cake', 99.99, 1)];
    const input: PricingInput = {
      lines,
      discount: { type: 'percentage', value: 7 },
      serviceChargeRate: 10,
      orderType: 'dine_in',
      deliveryFee: 40,
      deliveryFeeTaxed: true,
      tax: GST,
    };
    expect(priceOrder({ ...input, supplyAt: AFTER })).toEqual(priceOrder(input));
    expect(priceOrder({ ...input, tax: withTaxRules(GST, AFTER) })).toEqual({
      ...priceOrder(input),
      taxContext: withTaxRules(GST, AFTER),
    });
  });

  it('the stamp wins over supplyAt, so a re-price reads the rules of the order date', () => {
    const tax = withTaxRules(GST, '2025-09-20T10:00:00.000Z');
    const p = priceOrder(base({ tax, supplyAt: AFTER }));
    expect(p.taxAmount).toBe(160); // the slab wasn't in force on 20 Sep
    expect(p.taxContext.taxRules).toEqual({ set: 'in-gst', version: 1, supplyAt: '2025-09-20T10:00:00.000Z' });
  });

  it('a stamp of an unknown version reads the latest known one; an unknown set reads none', () => {
    expect(taxRuleSetFor({ set: 'in-gst', version: 99 })).toBe(IN);
    expect(taxRuleSetFor({ set: 'zz', version: 1 })).toBeNull();
    const unknown: TaxContext = { ...GST, taxRules: { set: 'zz', version: 1, supplyAt: AFTER } };
    expect(priceOrder(base({ tax: unknown })).taxAmount).toBe(160);
  });

  it('never under s.9(5) or a flat rate', () => {
    const ecom = priceOrder(base({ tax: { ...GST, orderTaxRegime: 'ecom_9_5' }, supplyAt: AFTER }));
    expect(ecom.taxAmount).toBe(0);
    const flat = priceOrder(base({ tax: { mode: 'flat' }, supplyAt: AFTER }));
    expect(flat.taxAmount).toBe(160);
    expect(flat.taxRules).toBeUndefined();
  });

  it('the taxed delivery fee follows the re-rated principal supply', () => {
    const p = priceOrder(
      base({ deliveryFee: 50, deliveryFeeTaxed: true, supplyAt: AFTER, lines: [line('jacket', 3200, 1, '6201')] }),
    );
    expect(p.deliveryFeeTaxRate).toBe(18);
    expect(p.deliveryFeeTax).toBe(9);
    expect(p.taxBreakdown!.items[1]!.taxRule).toBeUndefined();
  });

  it('rate summary buckets slab lines at their rule rate', () => {
    const p = priceOrder(
      base({
        lines: [line('jacket', 3200, 1, '6201'), line('tee', 1998, 2, '6109'), line('coffee', 180, 1, '996331')],
        supplyAt: AFTER,
      }),
    );
    expect(p.taxBreakdown!.rateSummary.map((r) => [r.rate, r.taxableValue])).toEqual([
      [5, 2178],
      [18, 3200],
    ]);
  });
});

describe('withTaxRules', () => {
  it('stamps a GST context with the current set and the instant', () => {
    expect(withTaxRules(GST, new Date('2026-01-02T03:04:05Z'))).toEqual({
      ...GST,
      taxRules: { set: 'in-gst', version: 1, supplyAt: '2026-01-02T03:04:05.000Z' },
    });
  });

  it('leaves alone what has nothing to stamp, or is stamped already', () => {
    const flat: TaxContext = { mode: 'flat' };
    expect(withTaxRules(flat, AFTER)).toBe(flat);
    const vat: TaxContext = { mode: 'regime', regime: 'vat_uk' };
    expect(withTaxRules(vat, AFTER)).toBe(vat);
    const ecom: TaxContext = { ...GST, orderTaxRegime: 'ecom_9_5' };
    expect(withTaxRules(ecom, AFTER)).toBe(ecom);
    const stamped = withTaxRules(GST, '2025-10-01T00:00:00Z');
    expect(withTaxRules(stamped, AFTER)).toBe(stamped);
    expect(withTaxRules(GST, 'garbage')).toBe(GST);
  });
});

describe('toPricingLines', () => {
  it('carries quantity and tax category for the rules', () => {
    expect(
      toPricingLines([{ id: 'a', name: 'A', totalPrice: 10, taxRate: 5, taxCode: '6109', quantity: 2, taxCategory: 'apparel' }]),
    ).toEqual([{ id: 'a', name: 'A', amount: 10, taxRate: 5, taxCode: '6109', quantity: 2, taxCategory: 'apparel' }]);
  });
});
