// CQ-6A: explain the apparel slab (5% up to ₹2,500 a piece, 18% above,
// Notification 9/2025-CT(Rate)) without changing any rate it picks.
import { describe, expect, it } from 'vitest';
import {
  applyCommand,
  currentTaxRuleSet,
  evaluateTaxRules,
  evaluateTaxRulesInclusive,
  explainTaxRule,
  formatSlabAmount,
  inInclusiveSlabBand,
  inclusiveSlabBand,
  priceOrder,
  taxPriceSlabFor,
  taxRuleInvoiceNote,
  withTaxRules,
  type OfflineCommand,
  type ReducerContext,
  type TaxContext,
} from '../src';

const set = currentTaxRuleSet('gst_india')!;
const DAY = '2026-11-14';
const AT = '2026-11-14T06:00:00.000Z';
const HSN = '620442';
const SLAB = { threshold: 2500, lowRate: 5, highRate: 18, currencySymbol: '₹' };

const exclusive = (taxableValue: number) =>
  evaluateTaxRules(set, { hsn: HSN, configuredRate: 5, taxableValue }, DAY);
const inclusive = (inclusiveValue: number) =>
  evaluateTaxRulesInclusive(set, { hsn: HSN, configuredRate: 5, inclusiveValue }, DAY);

describe('rate outcomes are unchanged (snapshot of the slab boundary)', () => {
  it('tax-exclusive: the per-piece taxable value', () => {
    expect([2500, 2625, 2799, 2951].map(exclusive)).toEqual([
      { rate: 5, ruleId: 'in-apparel-62-lte' },
      { rate: 18, ruleId: 'in-apparel-62-gt' },
      { rate: 18, ruleId: 'in-apparel-62-gt' },
      { rate: 18, ruleId: 'in-apparel-62-gt' },
    ]);
  });

  it('tax-inclusive: the band (₹2,625, ₹2,950] charges 18% by design (PD-11)', () => {
    expect([2500, 2625, 2799, 2951].map(inclusive)).toEqual([
      { rate: 5, ruleId: 'in-apparel-62-lte' },
      { rate: 5, ruleId: 'in-apparel-62-lte' },
      { rate: 18, ruleId: 'in-apparel-62-gt' },
      { rate: 18, ruleId: 'in-apparel-62-gt' },
    ]);
  });
});

describe('explainTaxRule: the matched rule as a stable id and its threshold', () => {
  it.each([
    {
      label: 'exclusive ₹2,500',
      outcome: exclusive(2500),
      side: 'lte',
      rate: 5,
      note: 'price up to ₹2,500',
    },
    {
      label: 'exclusive ₹2,625',
      outcome: exclusive(2625),
      side: 'gt',
      rate: 18,
      note: 'price above ₹2,500',
    },
    {
      label: 'exclusive ₹2,799',
      outcome: exclusive(2799),
      side: 'gt',
      rate: 18,
      note: 'price above ₹2,500',
    },
    {
      label: 'exclusive ₹2,951',
      outcome: exclusive(2951),
      side: 'gt',
      rate: 18,
      note: 'price above ₹2,500',
    },
    {
      label: 'inclusive ₹2,500',
      outcome: inclusive(2500),
      side: 'lte',
      rate: 5,
      note: 'price up to ₹2,500',
    },
    {
      label: 'inclusive ₹2,625',
      outcome: inclusive(2625),
      side: 'lte',
      rate: 5,
      note: 'price up to ₹2,500',
    },
    {
      label: 'inclusive ₹2,799',
      outcome: inclusive(2799),
      side: 'gt',
      rate: 18,
      note: 'price above ₹2,500',
    },
    {
      label: 'inclusive ₹2,951',
      outcome: inclusive(2951),
      side: 'gt',
      rate: 18,
      note: 'price above ₹2,500',
    },
  ] as const)('$label', ({ outcome, side, rate, note }) => {
    expect(explainTaxRule(outcome.ruleId)).toEqual({
      ruleId: outcome.ruleId,
      side,
      rate,
      slab: SLAB,
    });
    expect(explainTaxRule(outcome.ruleId, set)?.side).toBe(side);
    expect(taxRuleInvoiceNote(outcome.ruleId)).toBe(note);
  });

  it('footwear and made-ups explain the same way; unknown ids and no rule explain nothing', () => {
    expect(explainTaxRule('in-footwear-6403-gt')?.slab).toEqual(SLAB);
    expect(explainTaxRule('in-madeups-63-lte')?.side).toBe('lte');
    expect(explainTaxRule('nope')).toBeNull();
    expect(explainTaxRule(undefined)).toBeNull();
    expect(taxRuleInvoiceNote(null)).toBeNull();
  });
});

describe('taxPriceSlabFor: the product page', () => {
  it('an apparel / footwear HSN has the slab; carve-outs and other HSNs do not', () => {
    expect(taxPriceSlabFor(set, { hsn: HSN }, DAY)).toEqual(SLAB);
    expect(taxPriceSlabFor(set, { hsn: '6403 99' }, DAY)).toEqual(SLAB);
    expect(taxPriceSlabFor(set, { hsn: '630533' }, DAY)).toBeNull();
    expect(taxPriceSlabFor(set, { hsn: '2106' }, DAY)).toBeNull();
    expect(taxPriceSlabFor(set, { hsn: '' }, DAY)).toBeNull();
    expect(taxPriceSlabFor(set, { hsn: HSN }, '2025-09-21')).toBeNull();
    expect(taxPriceSlabFor(null, { hsn: HSN }, DAY)).toBeNull();
  });

  it('the ambiguous inclusive band is (₹2,625, ₹2,950]', () => {
    expect(inclusiveSlabBand(SLAB)).toEqual({ above: 2625, upTo: 2950 });
    expect(
      [2625, 2625.01, 2799, 2950, 2950.01, 2951].map((p) => inInclusiveSlabBand(p, SLAB)),
    ).toEqual([false, true, true, true, false, false]);
  });

  it('formatSlabAmount groups digits the Indian way without Intl', () => {
    expect(formatSlabAmount(2500, '₹')).toBe('₹2,500');
    expect(formatSlabAmount(125000)).toBe('1,25,000');
    expect(formatSlabAmount(2625.5, '₹')).toBe('₹2,625.50');
    expect(formatSlabAmount(950)).toBe('950');
  });
});

describe('the breakdown records the rule the explanation reads (server = offline reducer)', () => {
  const INCL: TaxContext = withTaxRules(
    {
      mode: 'regime',
      regime: 'gst_india',
      regionCode: '27',
      pricesIncludeTax: true,
    },
    AT,
  );

  it('priceOrder: ₹2,799 inclusive kurta is 18% via in-apparel-62-gt', () => {
    const p = priceOrder({
      lines: [
        {
          id: 'line-0',
          name: 'Kurta',
          amount: 2799,
          taxRate: 5,
          taxCode: HSN,
          quantity: 1,
        },
      ],
      tax: INCL,
    });
    const item = p.taxBreakdown!.items[0]!;
    expect([item.taxRate, item.taxRule]).toEqual([18, 'in-apparel-62-gt']);
    expect(taxRuleInvoiceNote(item.taxRule)).toBe('price above ₹2,500');
  });

  it('the offline reducer records the same rule on the same line', () => {
    // The saved menu as the till holds it (with its tax fields), as in TAX-2's tests.
    const menu = {
      revision: 1,
      items: [
        {
          id: 'm-kurta',
          name: 'Kurta',
          price: 2799,
          customTaxRate: 5,
          taxCode: HSN,
        },
      ],
    };
    const ctx: ReducerContext = {
      menu,
      tax: INCL,
      taxDefaults: { regimeDefaultRate: 5, flatRate: 0 },
    };
    const ORDER = '0192f3a1-7c00-7abc-8def-a20000000061';
    const command = {
      v: 1,
      id: '0192f3a1-7c00-7abc-8def-c20000000061',
      businessId: 'b',
      deviceId: 'd',
      seq: 1,
      prevHash: '',
      actorUserId: 'u',
      capturedAt: AT,
      clock: { skewMs: 0, highWater: AT },
      grantId: 'g',
      menuRevision: 1,
      kind: 'order.create',
      dependsOn: [],
      payload: {
        orderType: 'takeaway',
        items: [
          {
            menuItemId: 'm-kurta',
            name: 'Kurta',
            quantity: 1,
            basePrice: 2799,
          },
        ],
        offline: {
          orderId: ORDER,
          lineIds: ['0192f3a1-7c00-7abc-8def-d20000000061'],
        },
      },
      sig: 'x',
    } as unknown as OfflineCommand;
    const order = applyCommand({}, command, ctx)[ORDER]!;
    const items = (
      order.pricing.taxBreakdown as {
        items: { taxRate: number; taxRule?: string }[];
      }
    ).items;
    expect(items.map((i) => [i.taxRate, i.taxRule])).toEqual([[18, 'in-apparel-62-gt']]);
    expect(order.pricing.total).toBe(2799);
  });
});
