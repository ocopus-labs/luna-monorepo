// TAX-2: tax-inclusive (MRP) pricing. docs/tax/gst-rate-rules.md §5.
import { describe, expect, it } from 'vitest';
import {
  currentTaxRuleSet,
  evaluateTaxRulesInclusive,
  inclusiveTaxSummary,
  isOrderItemInvalidError,
  lineTaxInfo,
  priceAboveMrp,
  priceOrder,
  priceSubmittedLines,
  splitInclusive,
  taxableFromInclusive,
  withTaxRules,
  computeSplitShare,
  assertLineWithinMrp,
  carryPriceInclusion,
  linePriceInclusion,
  toPricingLines,
  applyCommand,
  type OfflineCommand,
  type ReducerContext,
  type PricingLine,
  type TaxContext,
} from '../src';

const AT = '2026-10-24T09:00:00.000Z';
const INTRA: TaxContext = { mode: 'regime', regime: 'gst_india', regionCode: '27' };
const INCL: TaxContext = { ...INTRA, pricesIncludeTax: true };
const stamped = (ctx: TaxContext) => withTaxRules(ctx, AT);
const set = currentTaxRuleSet('gst_india')!;
const r2 = (n: number) => Math.round(n * 100) / 100;

const tee = (amount: number, quantity = 1): PricingLine => ({
  id: 'l1',
  name: 'Tee',
  amount,
  taxRate: 5,
  taxCode: '6109',
  quantity,
});

describe('splitInclusive: back-calculation with per-head rounding', () => {
  it('finds the paisa value whose own CGST + SGST land on the price', () => {
    // ₹999 at 5%: T0 = 951.43 gives 999.01; 951.42 (23.79 + 23.79) gives 999.00.
    expect(splitInclusive(999, [2.5, 2.5])).toEqual({ taxableValue: 951.42, taxBase: 951.42, tax: 47.58 });
    expect(splitInclusive(105, [2.5, 2.5])).toEqual({ taxableValue: 100, taxBase: 100, tax: 5 });
    expect(splitInclusive(118, [18])).toEqual({ taxableValue: 100, taxBase: 100, tax: 18 });
  });

  it('when no paisa value fits, heads stay on T0 and the taxable value absorbs the residual', () => {
    // ₹1,049.37 at 5%: T0 = 999.40, CGST = SGST = 24.99 (rounded separately);
    // 999.39…999.42 give 1,049.35 / .38 / .39 / .40, never .37.
    const s = splitInclusive(1049.37, [2.5, 2.5]);
    expect(s).toEqual({ taxableValue: 999.39, taxBase: 999.4, tax: 49.98 });
    expect(r2(s.taxableValue + s.tax)).toBe(1049.37);
  });

  it('taxable + tax is the price to the paisa for every amount up to ₹2,000 and common rates', () => {
    for (const heads of [[2.5, 2.5], [6, 6], [9, 9], [14, 14], [5], [12], [18], [28]]) {
      for (let p = 1; p <= 200_000; p += 7) {
        const s = splitInclusive(p / 100, heads);
        expect(Math.round((s.taxableValue + s.tax) * 100)).toBe(p);
        expect(Math.abs(s.taxableValue - s.taxBase)).toBeLessThanOrEqual(0.02 + 1e-9);
      }
    }
  });

  it('zero, negative and zero-rate amounts', () => {
    expect(splitInclusive(0, [2.5, 2.5])).toEqual({ taxableValue: 0, taxBase: 0, tax: 0 });
    expect(splitInclusive(-5, [9, 9])).toEqual({ taxableValue: 0, taxBase: 0, tax: 0 });
    expect(splitInclusive(250, [0, 0])).toEqual({ taxableValue: 250, taxBase: 250, tax: 0 });
    expect(taxableFromInclusive(2625, 5)).toBe(2500);
  });
});

describe('evaluateTaxRulesInclusive: the slab on an inclusive price (fixed point)', () => {
  const at = (inclusiveValue: number, quantity = 1, hsn = '6203') =>
    evaluateTaxRulesInclusive(set, { hsn, configuredRate: 5, quantity, inclusiveValue }, '2026-10-24');

  it('≤ ₹2,625 inclusive a piece (≤ ₹2,500 taxable at 5%) is 5%', () => {
    expect(at(2625)).toEqual({ rate: 5, ruleId: 'in-apparel-62-lte' });
    expect(at(2625.01).rate).toBe(18);
  });

  it('above ₹2,950 (taxable > ₹2,500 at 18%) is 18%, consistent', () => {
    expect(at(2950.01)).toEqual({ rate: 18, ruleId: 'in-apparel-62-gt' });
  });

  it('the dead zone (₹2,625, ₹2,950] has no consistent rate: tested at 5%, it is 18%', () => {
    expect(at(2800).rate).toBe(18);
    expect(at(2950).rate).toBe(18);
  });

  it('per unit: 3 × ₹2,625 is ₹7,875 a line and 5% a piece', () => {
    expect(at(7875, 3).rate).toBe(5);
  });

  it('a line no rule matches keeps its configured rate', () => {
    expect(evaluateTaxRulesInclusive(set, { hsn: '996331', configuredRate: 5, inclusiveValue: 5000 }, '2026-10-24')).toEqual({
      rate: 5,
    });
    // Before the slab came in: no rule in force.
    expect(at(2000, 1).ruleId).toBeDefined();
    expect(evaluateTaxRulesInclusive(set, { hsn: '6203', configuredRate: 12, inclusiveValue: 2000 }, '2025-09-21')).toEqual({
      rate: 12,
    });
  });
});

describe('priceOrder with tax-inclusive lines', () => {
  it('inclusive, no rule: the customer pays the price; tax is inside it', () => {
    const p = priceOrder({ lines: [{ id: 'c', name: 'Cola', amount: 100, taxRate: 18 }], tax: INCL });
    expect(p.total).toBe(100);
    expect(p.taxAmount).toBe(15.26);
    expect(p.taxIncluded).toBe(15.26);
    expect(p.taxInclusive).toBe(true);
    const item = p.taxBreakdown!.items[0]!;
    expect(item).toMatchObject({ taxableValue: 84.74, taxRate: 18, taxInclusive: true, totalTax: 15.26 });
    expect(item.components.map((c) => [c.name, c.amount])).toEqual([
      ['CGST', 7.63],
      ['SGST', 7.63],
    ]);
  });

  it('a discount moves an inclusive slab item across the boundary: ₹3,000 less 15% = ₹2,550 → 5%', () => {
    const undiscounted = priceOrder({ lines: [tee(3000)], tax: stamped(INCL) });
    expect(undiscounted.taxBreakdown!.items[0]).toMatchObject({ taxRate: 18, taxRule: 'in-apparel-61-gt', taxableValue: 2542.38 });
    expect(undiscounted.total).toBe(3000);

    const p = priceOrder({ lines: [tee(3000)], discount: { type: 'percentage', value: 15 }, tax: stamped(INCL) });
    expect(p.discountAmount).toBe(450);
    expect(p.total).toBe(2550);
    expect(p.taxBreakdown!.items[0]).toMatchObject({ taxRate: 5, taxRule: 'in-apparel-61-lte', taxableValue: 2428.58 });
    expect(p.taxAmount).toBe(121.42);
    expect(p.taxRules).toEqual({ set: 'in-gst', version: 1, supplyDate: '2026-10-24' });
  });

  it('qty > 1: the slab is per piece and the line costs price × qty', () => {
    const p = priceOrder({ lines: [tee(7875, 3)], tax: stamped(INCL) });
    expect(p.total).toBe(7875);
    expect(p.taxBreakdown!.items[0]).toMatchObject({ taxRate: 5, taxableValue: 7500, totalTax: 375 });
  });

  it('per-head rounding residual: line total stays the inclusive price, heads rounded separately', () => {
    const p = priceOrder({ lines: [{ id: 'x', name: 'X', amount: 1049.37, taxRate: 5 }], tax: INCL });
    const item = p.taxBreakdown!.items[0]!;
    expect(item.components.map((c) => c.amount)).toEqual([24.99, 24.99]);
    expect(item.taxableValue).toBe(999.39);
    expect(p.total).toBe(1049.37);
  });

  it('inter-state: IGST in one head, still exactly the price', () => {
    const p = priceOrder({ lines: [tee(999)], tax: stamped({ ...INCL, placeOfSupply: '29' }) });
    expect(p.total).toBe(999);
    expect(p.taxBreakdown!.items[0]!.components.map((c) => c.name)).toEqual(['IGST']);
  });

  it('a mixed bill: inclusive lines cost their price, exclusive lines add tax on top', () => {
    const p = priceOrder({
      lines: [
        { id: 'a', name: 'Tag-priced', amount: 105, taxRate: 5 },
        { id: 'b', name: 'Ex-tax', amount: 100, taxRate: 18, taxInclusive: false },
      ],
      tax: INCL,
    });
    expect(p.taxIncluded).toBe(5);
    expect(p.taxAmount).toBe(23);
    expect(p.total).toBe(223);
    expect(inclusiveTaxSummary(p)).toEqual({ taxableValue: 200, taxIncluded: 5, taxAdded: 18 });
  });

  it('a line can opt in on a tax-exclusive business', () => {
    const p = priceOrder({ lines: [{ ...tee(105), taxCode: undefined, taxInclusive: true }], tax: INTRA });
    expect(p.total).toBe(105);
    expect(p.taxInclusive).toBe(true);
  });

  it('never under a flat rate or s.9(5)', () => {
    const flat = priceOrder({ lines: [{ ...tee(100), taxInclusive: true }], tax: { mode: 'flat' } });
    expect(flat.total).toBe(105);
    expect(flat.taxInclusive).toBeUndefined();
    const app = priceOrder({ lines: [{ ...tee(100), taxRate: 0 }], tax: { ...INCL, orderTaxRegime: 'ecom_9_5' } });
    expect(app.total).toBe(100);
    expect(app.taxAmount).toBe(0);
    expect(app.taxInclusive).toBeUndefined();
  });

  it('exclusive businesses price exactly as before (no new keys, same numbers)', () => {
    const lines = [tee(999, 2), { id: 'c', name: 'Cola', amount: 60, taxRate: 18 }];
    const before = priceOrder({ lines, discount: { type: 'fixed', value: 50 }, tax: stamped(INTRA) });
    expect(Object.keys(before)).not.toContain('taxInclusive');
    expect(Object.keys(before)).not.toContain('taxIncluded');
    for (const item of before.taxBreakdown!.items) expect(Object.keys(item)).not.toContain('taxInclusive');
    expect(before.total).toBe(r2(before.subtotal - before.discountAmount + before.taxAmount));
    expect(inclusiveTaxSummary(before)).toBeNull();
  });

  it('a taxed delivery fee rides at the principal rate on top of inclusive lines', () => {
    const p = priceOrder({ lines: [tee(1050)], deliveryFee: 50, deliveryFeeTaxed: true, tax: stamped(INCL) });
    expect(p.deliveryFeeTax).toBe(2.5);
    expect(p.total).toBe(1102.5);
    expect(inclusiveTaxSummary(p)!.taxAdded).toBe(2.5);
  });
});

describe('lineTaxInfo: tax-inclusive per business and per item', () => {
  const defaults = { regimeDefaultRate: 5, flatRate: 0 };
  it('writes nothing new on a tax-exclusive business without exceptions', () => {
    expect(lineTaxInfo(INTRA, { id: 'm1', taxCode: '6109', customTaxRate: 5 }, defaults)).toEqual({
      taxRate: 5,
      taxCode: '6109',
    });
  });
  it('the business setting, then the item exception', () => {
    expect(lineTaxInfo(INCL, { id: 'm1' }, defaults).taxInclusive).toBe(true);
    expect(lineTaxInfo(INCL, { id: 'm1' }, { ...defaults, priceInclusion: { m1: false } }).taxInclusive).toBe(false);
    expect(lineTaxInfo(INTRA, { id: 'm1' }, { ...defaults, priceInclusion: { m1: true } }).taxInclusive).toBe(true);
  });
  it('never under a flat rate or s.9(5)', () => {
    expect(lineTaxInfo({ mode: 'flat' }, { id: 'm1' }, { ...defaults, priceInclusion: { m1: true } })).toEqual({ taxRate: 0 });
    expect(lineTaxInfo({ ...INCL, orderTaxRegime: 'ecom_9_5' }, { id: 'm1' }, defaults).taxInclusive).toBeUndefined();
  });
});

describe('MRP is a ceiling on tag (tax-inclusive) prices', () => {
  it('priceAboveMrp', () => {
    expect(priceAboveMrp(1299, 1299)).toBe(false);
    expect(priceAboveMrp(1299.01, 1299)).toBe(true);
    expect(priceAboveMrp(1299, null)).toBe(false);
    expect(priceAboveMrp(1299, '1299.0000')).toBe(false);
    expect(priceAboveMrp(1299, 0)).toBe(false);
  });

  it('refuses an inclusive line above its MRP as ORDER_ITEM_INVALID price_above_mrp', () => {
    const line = { menuItemId: 'jeans', name: 'Jeans', unitPrice: 2000, lineIndex: 1 };
    expect(() => assertLineWithinMrp({ ...line, unitPrice: 1999 }, 1999, true)).not.toThrow();
    try {
      assertLineWithinMrp(line, 1999, true);
      throw new Error('expected a refusal');
    } catch (e) {
      expect(isOrderItemInvalidError(e)).toBe(true);
      expect((e as { details: unknown }).details).toEqual({
        reason: 'price_above_mrp',
        lineIndex: 1,
        menuItemId: 'jeans',
        mrp: 1999,
        unitPrice: 2000,
      });
    }
  });

  it('never refuses a tax-exclusive line (a restaurant menu may charge above MRP)', () => {
    expect(() => assertLineWithinMrp({ menuItemId: 'w', name: 'Water', unitPrice: 60 }, 20, false)).not.toThrow();
    expect(() => assertLineWithinMrp({ menuItemId: 'w', name: 'Water', unitPrice: 60 }, 20, undefined)).not.toThrow();
  });

  it('line pricing from the menu is unchanged (the cap is checked with the tax setting)', () => {
    const menu = { items: [{ id: 'over', name: 'Jeans', price: 2000, mrp: 1999 }] };
    expect(priceSubmittedLines(menu, [{ menuItemId: 'over', quantity: 1 }])[0]!.totalPrice).toBe(2000);
  });
});

describe('open orders keep what their prices meant', () => {
  const defaults = { regimeDefaultRate: 5, flatRate: 0 };
  it('linePriceInclusion reads the order context, then the item exception', () => {
    expect(linePriceInclusion(INTRA, 'm1')).toBeUndefined();
    expect(linePriceInclusion(INCL, 'm1')).toBe(true);
    expect(linePriceInclusion(INCL, 'm1', { m1: false })).toBe(false);
    expect(linePriceInclusion({ mode: 'flat' }, 'm1', { m1: true })).toBeUndefined();
    expect(lineTaxInfo(INCL, { id: 'm1' }, defaults).taxInclusive).toBe(linePriceInclusion(INCL, 'm1'));
  });

  it('carryPriceInclusion stamps unflagged lines only when the contexts disagree', () => {
    const items = [{ id: 'a' }, { id: 'b', taxInclusive: false }];
    expect(carryPriceInclusion(items, INTRA, INCL)).toEqual([
      { id: 'a', taxInclusive: false },
      { id: 'b', taxInclusive: false },
    ]);
    expect(carryPriceInclusion(items, INCL, INTRA)[0]).toEqual({ id: 'a', taxInclusive: true });
    expect(carryPriceInclusion(items, INCL, INCL)).toEqual(items);
  });

  it('a merged exclusive line keeps its price on an inclusive order', () => {
    const line: { id: string; name: string; totalPrice: number; taxRate: number; taxInclusive?: boolean } = {
      id: 'x',
      name: 'Tee',
      totalPrice: 1000,
      taxRate: 5,
    };
    const moved = carryPriceInclusion([line], INTRA, INCL);
    const p = priceOrder({ lines: toPricingLines(moved), tax: INCL });
    expect(p.total).toBe(1050);
  });

  it('priceOrder never mutates its input lines', () => {
    const lines = [{ ...tee(3000) }, { id: 'c', name: 'Cola', amount: 100, taxRate: 18, taxInclusive: false }];
    const before = JSON.parse(JSON.stringify(lines));
    priceOrder({ lines, discount: { type: 'percentage', value: 15 }, tax: stamped(INCL) });
    priceOrder({ lines, tax: INCL });
    expect(lines).toEqual(before);
  });
});

describe('split bills on tax-inclusive orders', () => {
  const pricing = priceOrder({
    lines: [
      { id: 'a', name: 'Tee', amount: 1998, taxRate: 5, taxCode: '6109', quantity: 2 },
      { id: 'b', name: 'Alteration', amount: 200, taxRate: 18, taxInclusive: false },
    ],
    tax: stamped(INCL),
  });
  const order = {
    lines: [
      { id: 'a', name: 'Tee', quantity: 2, totalPrice: 1998 },
      { id: 'b', name: 'Alteration', quantity: 1, totalPrice: 200 },
    ],
    pricing,
    balanceDue: pricing.total,
  };

  it('equal shares add up to the bill and never add the included tax again', () => {
    const first = computeSplitShare(order, [], { mode: 'equal', parts: 2 });
    if (!first.ok) throw new Error(first.code);
    const second = computeSplitShare({ ...order, balanceDue: r2(pricing.total - first.share.total) }, [
      { amount: first.share.total, split: first.share },
    ], { mode: 'equal', parts: 2 });
    if (!second.ok) throw new Error(second.code);
    expect(r2(first.share.total + second.share.total)).toBe(pricing.total);
    expect(first.share.taxIncluded).toBe(r2(pricing.taxIncluded! / 2));
  });

  it('by item: the tee costs its tag price, the alteration adds its GST', () => {
    const tee = computeSplitShare(order, [], { mode: 'items', lines: [{ lineId: 'a', quantity: 1 }] });
    if (!tee.ok) throw new Error(tee.code);
    expect(tee.share.total).toBe(999);
    const rest = computeSplitShare({ ...order, balanceDue: r2(pricing.total - 999) }, [{ amount: 999, split: tee.share }], {
      mode: 'items',
      lines: [
        { lineId: 'a', quantity: 1 },
        { lineId: 'b', quantity: 1 },
      ],
    });
    if (!rest.ok) throw new Error(rest.code);
    expect(rest.share.total).toBe(999 + 236);
  });

  it('a tax-exclusive bill keeps its shares exactly (no taxIncluded key)', () => {
    const p = priceOrder({ lines: [{ id: 'a', name: 'Tee', amount: 1000, taxRate: 5 }], tax: INTRA });
    const out = computeSplitShare(
      { lines: [{ id: 'a', name: 'Tee', quantity: 1, totalPrice: 1000 }], pricing: p, balanceDue: p.total },
      [],
      { mode: 'equal', parts: 2 },
    );
    if (!out.ok) throw new Error(out.code);
    expect(out.share.total).toBe(525);
    expect('taxIncluded' in out.share).toBe(false);
  });
});

describe('offline add-items follow the order, not the kit (TAX-2)', () => {
  const menu = { revision: 1, items: [{ id: 'm-tee', name: 'Tee', price: 105, customTaxRate: 5 }] };
  const ctxOf = (tax: TaxContext): ReducerContext => ({
    menu,
    tax,
    taxDefaults: { regimeDefaultRate: 5, flatRate: 0 },
  });
  const cmd = (kind: 'order.create' | 'order.addItems', payload: Record<string, unknown>, n: number) =>
    ({
      v: 1,
      id: `0192f3a1-7c00-7abc-8def-c2000000000${n}`,
      businessId: 'b',
      deviceId: 'd',
      seq: n,
      prevHash: '',
      actorUserId: 'u',
      capturedAt: '2026-10-24T09:00:00.000Z',
      clock: { skewMs: 0, highWater: '2026-10-24T09:00:00.000Z' },
      grantId: 'g',
      menuRevision: 1,
      kind,
      dependsOn: [],
      payload,
      sig: 'x',
    }) as unknown as OfflineCommand;
  const ORDER = '0192f3a1-7c00-7abc-8def-a20000000001';
  const line = { menuItemId: 'm-tee', name: 'Tee', quantity: 1, basePrice: 105 };

  it('a till with the setting now on adds an ex-tax line to an order opened ex-tax', () => {
    let s = applyCommand(
      {},
      cmd('order.create', { orderType: 'takeaway', items: [line], offline: { orderId: ORDER, lineIds: ['0192f3a1-7c00-7abc-8def-d20000000001'] } }, 1),
      ctxOf(INTRA),
    );
    s = applyCommand(
      s,
      cmd('order.addItems', { orderId: ORDER, items: [line], offline: { lineIds: ['0192f3a1-7c00-7abc-8def-d20000000002'] } }, 2),
      ctxOf(INCL),
    );
    expect(s[ORDER]!.items.map((i) => i.taxInclusive)).toEqual([undefined, undefined]);
    expect(s[ORDER]!.pricing.total).toBe(220.52); // 2 × (105 + 2.63 + 2.63), heads rounded per line
  });

  it('and an inclusive order stays inclusive after the setting is turned off', () => {
    let s = applyCommand(
      {},
      cmd('order.create', { orderType: 'takeaway', items: [line], offline: { orderId: ORDER, lineIds: ['0192f3a1-7c00-7abc-8def-d20000000001'] } }, 1),
      ctxOf(INCL),
    );
    s = applyCommand(
      s,
      cmd('order.addItems', { orderId: ORDER, items: [line], offline: { lineIds: ['0192f3a1-7c00-7abc-8def-d20000000002'] } }, 2),
      ctxOf(INTRA),
    );
    expect(s[ORDER]!.pricing.total).toBe(210);
  });
});
