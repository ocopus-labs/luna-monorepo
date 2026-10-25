// RX-21 (retail-erp-plan §6 lane T): schemes. API/reducer/hub parity of the
// money is in pricing-parity.test.ts (`scheme:*` cases); this file covers the
// rules themselves.
import { describe, expect, it } from 'vitest';
import {
  activePromotions,
  applyCommand,
  billDiscountForApproval,
  linePromotionAmount,
  localOrderFromServer,
  netSubtotal,
  priceOrder,
  promotionActiveAt,
  promotionRuleProblem,
  resolvePromotions,
  toPricingLines,
  withLinePromotions,
  type OfflineCommand,
  type PromotionLine,
  type PromotionRule,
  type ReducerContext,
} from '../src';

const L = (id: string, unit: number, quantity: number, extra: Partial<PromotionLine> = {}): PromotionLine => ({
  id,
  amount: Math.round(unit * quantity * 100) / 100,
  quantity,
  menuItemId: `m-${id}`,
  categoryId: 'c-wear',
  ...extra,
});
const sumOf = (xs: readonly (number | undefined)[]) => Math.round(xs.reduce<number>((s, x) => s + (x ?? 0), 0) * 100) / 100;

describe('resolvePromotions: each kind', () => {
  it('percent_off takes the percent off the matching lines only', () => {
    const r = resolvePromotions(
      [L('a', 1000, 1), L('b', 500, 2, { categoryId: 'c-other' })],
      [{ id: 'p1', name: 'Season 20%', kind: 'percent_off', value: 20, target: { categoryIds: ['c-wear'] } }],
    );
    expect(r.lines.map((l) => l?.amount)).toEqual([200, undefined]);
    expect(r.total).toBe(200);
    expect(r.applied).toEqual([
      { id: 'p1', name: 'Season 20%', kind: 'percent_off', value: 20, target: { categoryIds: ['c-wear'] }, amount: 200 },
    ]);
  });

  it('amount_off is per unit, never below zero', () => {
    const r = resolvePromotions([L('a', 300, 3), L('b', 80, 2)], [{ id: 'p', name: '₹100 off', kind: 'amount_off', value: 100 }]);
    expect(r.lines.map((l) => l?.amount)).toEqual([300, 160]);
  });

  it('buy 2 get 1: dearest first, the cheapest of each set free, the saving shared pro rata', () => {
    // Units: 1000, 800, 600 | 400 (left over). The free unit is the 600.
    const lines = [L('a', 1000, 1), L('b', 600, 1), L('c', 800, 1), L('d', 400, 1)];
    const r = resolvePromotions(lines, [{ id: 'bxgy', name: 'Buy 2 get 1', kind: 'buy_x_get_y', buyQty: 2, getQty: 1 }]);
    expect(r.total).toBe(600);
    // 600 shared over the set 1000 + 800 + 600 = 2400.
    expect(r.lines.map((l) => l?.amount)).toEqual([250, 150, 200, undefined]);
    expect(sumOf(r.lines.map((l) => l?.amount))).toBe(600);
  });

  it('buy 1 get 1 at 50% on one line of identical units', () => {
    const r = resolvePromotions([L('a', 999, 4)], [{ id: 'b', name: 'B1G1 50%', kind: 'buy_x_get_y', buyQty: 1, getQty: 1, getPercent: 50 }]);
    expect(r.lines[0]!.amount).toBe(999); // two half-price units
  });

  it('n_for_price: 3 for ₹999 on the dearest units, exact to the paisa', () => {
    const r = resolvePromotions([L('a', 499, 2), L('b', 399, 2)], [{ id: 'n', name: '3 for 999', kind: 'n_for_price', bundleQty: 3, bundlePrice: 999 }]);
    // Set: 499, 499, 399 = 1397 → 398 off; the last 399 at full price.
    expect(r.total).toBe(398);
    expect(sumOf(r.lines.map((l) => l?.amount))).toBe(398);
    expect(r.lines[0]!.amount).toBe(284.33);
    expect(r.lines[1]!.amount).toBe(113.67);
  });

  it('bill_tier: the highest tier reached, shared pro rata', () => {
    const rule: PromotionRule = {
      id: 't',
      name: 'Spend more',
      kind: 'bill_tier',
      tiers: [
        { minSubtotal: 2000, type: 'percentage', value: 5 },
        { minSubtotal: 5000, type: 'fixed', value: 600 },
      ],
    };
    expect(resolvePromotions([L('a', 1999, 1)], [rule]).total).toBe(0);
    expect(resolvePromotions([L('a', 2000, 1)], [rule]).total).toBe(100);
    const r = resolvePromotions([L('a', 3000, 1), L('b', 2000, 1)], [rule]);
    expect(r.lines.map((l) => l?.amount)).toEqual([360, 240]);
  });

  it('ignores whole-unit kinds on fractional quantities and unknown kinds', () => {
    const r = resolvePromotions(
      [L('a', 100, 1.5)],
      [
        { id: 'b', name: 'B1G1', kind: 'buy_x_get_y', buyQty: 1, getQty: 1 },
        { id: 'x', name: 'X', kind: 'bogus' as never, value: 50 },
      ],
    );
    expect(r.total).toBe(0);
    expect(r.applied).toEqual([]);
  });
});

describe('resolvePromotions: precedence', () => {
  const pct: PromotionRule = { id: 'pct', name: '10%', kind: 'percent_off', value: 10 };
  const bxgy: PromotionRule = { id: 'bxgy', name: 'B1G1', kind: 'buy_x_get_y', buyQty: 1, getQty: 1 };

  it('non-stacking: the larger saving wins the line, the other gets what is left', () => {
    const r = resolvePromotions([L('a', 1000, 2), L('b', 500, 1, { categoryId: 'c-acc' })], [pct, { ...bxgy, target: { categoryIds: ['c-wear'] } }]);
    expect(r.lines[0]!.shares.map((s) => s.id)).toEqual(['bxgy']);
    expect(r.lines[0]!.amount).toBe(1000);
    expect(r.lines[1]!.shares.map((s) => s.id)).toEqual(['pct']);
    expect(r.applied.map((a) => a.id)).toEqual(['bxgy', 'pct']);
  });

  it('a tie goes to the higher priority, then the smaller id, whatever the input order', () => {
    const a: PromotionRule = { id: 'b-rule', name: 'B', kind: 'percent_off', value: 10 };
    const b: PromotionRule = { id: 'a-rule', name: 'A', kind: 'amount_off', value: 100 };
    const lines = [L('x', 1000, 1)];
    expect(resolvePromotions(lines, [a, b]).applied.map((p) => p.id)).toEqual(['a-rule']);
    expect(resolvePromotions(lines, [b, a]).applied.map((p) => p.id)).toEqual(['a-rule']);
    expect(resolvePromotions(lines, [{ ...a, priority: 5 }, b]).applied.map((p) => p.id)).toEqual(['b-rule']);
  });

  it('a stackable item scheme applies on top, on what is left', () => {
    const r = resolvePromotions([L('a', 1000, 1)], [pct, { id: 's', name: 'Extra ₹50', kind: 'amount_off', value: 50, stackable: true }]);
    expect(r.lines[0]!.shares).toEqual([
      { id: 'pct', name: '10%', amount: 100 },
      { id: 's', name: 'Extra ₹50', amount: 50 },
    ]);
  });

  it('a bill tier skips lines with an item scheme unless it stacks; only one tier applies', () => {
    const tier: PromotionRule = { id: 'tier', name: '₹1000+ 10%', kind: 'bill_tier', tiers: [{ minSubtotal: 1000, type: 'percentage', value: 10 }] };
    const lines = [L('a', 2000, 1, { categoryId: 'c-sale' }), L('b', 1500, 1)];
    const sale: PromotionRule = { id: 'sale', name: 'Sale', kind: 'percent_off', value: 20, target: { categoryIds: ['c-sale'] } };
    const plain = resolvePromotions(lines, [sale, tier]);
    expect(plain.lines[0]!.shares.map((s) => s.id)).toEqual(['sale']);
    expect(plain.lines[1]!.shares).toEqual([{ id: 'tier', name: '₹1000+ 10%', amount: 150 }]);
    const stacked = resolvePromotions(lines, [sale, { ...tier, stackable: true }, { ...tier, id: 'tier2', tiers: [{ minSubtotal: 1, type: 'fixed', value: 10 }] }]);
    // 1600 + 1500 left = 3100 → 310, over both lines.
    expect(stacked.lines.map((l) => l!.shares.map((s) => s.id))).toEqual([['sale', 'tier'], ['tier']]);
    expect(stacked.applied.filter((a) => a.kind === 'bill_tier').map((a) => a.amount)).toEqual([310]);
  });

  it('is deterministic: the same cart in another order gives the same total', () => {
    const rules: PromotionRule[] = [bxgy, pct, { id: 'n', name: '3 for 1500', kind: 'n_for_price', bundleQty: 3, bundlePrice: 1500 }];
    const lines = [L('a', 900, 1), L('b', 700, 2), L('c', 450, 1)];
    const one = resolvePromotions(lines, rules).total;
    const two = resolvePromotions([...lines].reverse(), rules).total;
    expect(one).toBe(two);
  });
});

describe('validity windows', () => {
  const IST = 330;
  it('dates are inclusive, in the business zone', () => {
    const w = { startsOn: '2026-11-01', endsOn: '2026-11-07' };
    // 2026-10-31 19:00 UTC = 1 Nov 00:30 IST.
    expect(promotionActiveAt(w, '2026-10-31T19:00:00.000Z', IST)).toBe(true);
    expect(promotionActiveAt(w, '2026-10-31T18:00:00.000Z', IST)).toBe(false);
    expect(promotionActiveAt(w, '2026-11-07T18:00:00.000Z', IST)).toBe(true); // 23:30 IST on the 7th
    expect(promotionActiveAt(w, '2026-11-07T18:31:00.000Z', IST)).toBe(false);
  });
  it('happy hours and days, including past midnight', () => {
    const late = { fromTime: '22:00', toTime: '02:00', days: [5] }; // Friday night
    // Fri 30 Oct 2026 23:00 IST and Sat 01:00 IST (still Friday's window).
    expect(promotionActiveAt(late, '2026-10-30T17:30:00.000Z', IST)).toBe(true);
    expect(promotionActiveAt(late, '2026-10-30T19:30:00.000Z', IST)).toBe(true);
    expect(promotionActiveAt(late, '2026-10-30T21:00:00.000Z', IST)).toBe(false); // 02:30
    expect(promotionActiveAt({ fromTime: '10:00', toTime: '12:00' }, '2026-10-30T06:29:00.000Z', IST)).toBe(true);
    expect(promotionActiveAt({ fromTime: '10:00', toTime: '12:00' }, '2026-10-30T06:30:00.000Z', IST)).toBe(false);
  });
  it('activePromotions keeps the running ones, without their windows', () => {
    const out = activePromotions(
      [
        { id: 'a', name: 'A', kind: 'percent_off', value: 5, startsOn: '2026-01-01' },
        { id: 'b', name: 'B', kind: 'percent_off', value: 5, endsOn: '2025-12-31' },
      ],
      '2026-10-30T06:00:00.000Z',
      IST,
    );
    expect(out).toEqual([{ id: 'a', name: 'A', kind: 'percent_off', value: 5 }]);
  });
});

describe('promotionRuleProblem', () => {
  it('names the field to fix', () => {
    expect(promotionRuleProblem({ name: 'x', kind: 'percent_off', value: 120 })).toEqual({ field: 'value', reason: 'percent_range' });
    expect(promotionRuleProblem({ name: 'x', kind: 'buy_x_get_y', buyQty: 1.5, getQty: 1 })).toEqual({ field: 'buyQty', reason: 'whole_number' });
    expect(promotionRuleProblem({ name: 'x', kind: 'n_for_price', bundleQty: 1, bundlePrice: 10 })).toEqual({ field: 'bundleQty', reason: 'at_least_two' });
    expect(
      promotionRuleProblem({ name: 'x', kind: 'bill_tier', tiers: [{ minSubtotal: 500, type: 'fixed', value: 600 }] }),
    ).toEqual({ field: 'tiers', reason: 'above_threshold' });
    expect(promotionRuleProblem({ name: 'x', kind: 'amount_off', value: 10, startsOn: '2026-02-01', endsOn: '2026-01-01' })).toEqual({
      field: 'endsOn',
      reason: 'before_start',
    });
    expect(promotionRuleProblem({ name: 'ok', kind: 'buy_x_get_y', buyQty: 2, getQty: 1 })).toBeNull();
  });
});

describe('priceOrder with schemes', () => {
  const tax = { mode: 'regime' as const, regime: 'gst_india' as const, regionCode: '27' };
  const at = '2026-10-24T09:00:00.000Z';
  const blazer = { id: 'a', name: 'Blazer', menuItemId: 'm-blazer', categoryId: 'c-wear', totalPrice: 2800, quantity: 1, taxRate: 5, taxCode: '620333' };

  it('TAX-1: the slab is tested on the per-unit value after the scheme', () => {
    const full = priceOrder({ lines: toPricingLines([blazer]), supplyAt: at, tax });
    const sale = priceOrder({
      lines: toPricingLines([blazer]),
      supplyAt: at,
      tax,
      promotions: [{ id: 'p', name: '15% off', kind: 'percent_off', value: 15 }],
    });
    expect(full.taxBreakdown!.items[0]!.taxRate).toBe(18);
    expect(sale.promotionAmount).toBe(420);
    expect(sale.subtotal).toBe(2380);
    expect(sale.taxBreakdown!.items[0]!.taxRate).toBe(5);
    // GST per head, rounded one by one: 2380 × 2.5% = 59.50 each.
    expect(sale.taxBreakdown!.items[0]!.components.map((c) => c.amount)).toEqual([59.5, 59.5]);
    expect(sale.total).toBe(2499);
    expect(sale.promotionLines).toEqual({ a: { promotionId: 'p', amount: 420, shares: [{ id: 'p', name: '15% off', amount: 420 }] } });
  });

  it('a line discount is on what the scheme left; the order discount on the net subtotal', () => {
    const p = priceOrder({
      lines: toPricingLines([{ ...blazer, lineDiscount: { type: 'percentage', value: 10 } }]),
      discount: { type: 'fixed', value: 100 },
      tax,
      promotions: [{ id: 'p', name: '₹800 off', kind: 'amount_off', value: 800 }],
    });
    expect(p.promotionAmount).toBe(800);
    expect(p.lineDiscountAmount).toBe(200);
    expect(p.subtotal).toBe(1800);
    expect(p.discountAmount).toBe(100);
  });

  it('without schemes the pricing has no scheme fields (byte-identical to RX-20)', () => {
    const p = priceOrder({ lines: toPricingLines([blazer]), tax, promotions: [] });
    expect(Object.keys(p).some((k) => k.startsWith('promotion'))).toBe(false);
  });
});

describe('the STAFF cap ignores schemes', () => {
  it('judges discounts on the bill after schemes', () => {
    const lines = [
      { totalPrice: 2000, promotions: [{ id: 'p', name: 'B1G1', amount: 1000 }] },
      { totalPrice: 1000, lineDiscount: { type: 'fixed' as const, value: 100 } },
    ];
    expect(linePromotionAmount(lines[0])).toBe(1000);
    expect(netSubtotal(lines)).toBe(1900);
    const bill = billDiscountForApproval(lines, { type: 'percentage', value: 10 });
    // 100 line + 10% of 1900 = 290, on 2000 (3000 gross − 1000 scheme).
    expect(bill).toEqual({ discount: { type: 'fixed', value: 290 }, subtotal: 2000 });
    const own = billDiscountForApproval([lines[0]!], { type: 'percentage', value: 20 });
    expect(own).toEqual({ discount: { type: 'percentage', value: 20 }, subtotal: 1000 });
  });
});

describe('withLinePromotions', () => {
  it('writes and clears the line fields', () => {
    const items = [
      { id: 'a', promotionId: 'old', promotions: [{ id: 'old', name: 'Old', amount: 1 }] },
      { id: 'b' },
    ];
    const out = withLinePromotions(items, { b: { promotionId: 'p', amount: 5, shares: [{ id: 'p', name: 'P', amount: 5 }] } });
    expect(out).toEqual([{ id: 'a' }, { id: 'b', promotionId: 'p', promotions: [{ id: 'p', name: 'P', amount: 5 }] }]);
  });
});

describe('the offline reducer', () => {
  const ctx: ReducerContext = {
    menu: {
      revision: 1,
      items: [
        { id: 'shirt', name: 'Shirt', price: 1200, categoryId: 'c-wear' },
        { id: 'tee', name: 'Tee', price: 800, categoryId: 'c-wear' },
      ],
      categories: [{ id: 'c-wear', requiresKitchen: false }],
    },
    tax: { mode: 'flat' },
    taxDefaults: { regimeDefaultRate: 0, flatRate: 0 },
    promotions: [
      { id: 'bxgy', name: 'Buy 1 get 1', kind: 'buy_x_get_y', buyQty: 1, getQty: 1, startsOn: '2026-10-01' },
      { id: 'late', name: 'Not yet', kind: 'percent_off', value: 50, startsOn: '2026-12-01' },
    ],
    promotionUtcOffsetMinutes: 330,
  };
  const cmd = (kind: OfflineCommand['kind'], payload: Record<string, unknown>, id: string): OfflineCommand => ({
    v: 1,
    id,
    businessId: 'b',
    deviceId: 'd',
    seq: 1,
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
  });
  const orderId = '0192f3a1-7c00-7abc-8def-a10000000001';
  const create = cmd(
    'order.create',
    {
      orderType: 'counter',
      items: [
        { menuItemId: 'shirt', quantity: 1 },
        { menuItemId: 'tee', quantity: 1 },
      ],
      offline: { orderId, lineIds: ['l1', 'l2'] },
    },
    'c1',
  );

  it('applies the schemes running at capture and keeps them for re-prices', () => {
    const order = applyCommand({}, create, ctx)[orderId]!;
    expect(order.pricing.promotionAmount).toBe(800);
    expect(order.pricing.promotions!.map((p) => p.id)).toEqual(['bxgy']);
    expect(order.pricing.total).toBe(1200);
    expect(order.items.map((i) => i.promotions?.[0]?.amount)).toEqual([480, 320]);
    // Voiding one shirt: the set is gone, so is the saving.
    const voided = applyCommand({ [orderId]: order }, cmd('order.voidItem', { orderId, itemId: 'l2' }, 'c2'), ctx)[orderId]!;
    expect(voided.pricing.promotionAmount).toBeUndefined();
    expect(voided.pricing.total).toBe(1200);
    expect(voided.items[0]!.promotions).toBeUndefined();
    // The rules it was rung up under stay, so a shirt added back gets the set again.
    expect(voided.pricing.promotionRules!.map((p) => p.id)).toEqual(['bxgy']);
    const again = applyCommand(
      { [orderId]: voided },
      cmd('order.addItems', { orderId, items: [{ menuItemId: 'tee', quantity: 1 }], offline: { lineIds: ['l3'] } }, 'c3'),
      ctx,
    )[orderId]!;
    expect(again.pricing.promotionAmount).toBe(800);
  });

  it('a server copy keeps its schemes and line shares', () => {
    const order = applyCommand({}, create, ctx)[orderId]!;
    const back = localOrderFromServer(JSON.parse(JSON.stringify({ ...order, orderNumber: 'X' })))!;
    expect(back.pricing.promotions).toEqual(order.pricing.promotions);
    expect(back.items.map((i) => i.promotionId)).toEqual(['bxgy', 'bxgy']);
  });
});
