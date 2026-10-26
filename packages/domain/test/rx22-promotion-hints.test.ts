// RX-22 (retail-erp-plan §6 lane T): the till's "add N more to get …" hints.
// Server quote = offline till = hub parity is in pricing-parity.test.ts
// (`scheme:hint-*` cases and the hints check over every scheme case); this
// file covers the rules themselves.
import { describe, expect, it } from 'vitest';
import {
  orderPromotionHints,
  promotionHints,
  type PromotionLine,
  type PromotionRule,
} from '../src';

const L = (id: string, unit: number, quantity: number, extra: Partial<PromotionLine> = {}): PromotionLine => ({
  id,
  amount: Math.round(unit * quantity * 100) / 100,
  quantity,
  menuItemId: `m-${id}`,
  categoryId: 'c-wear',
  ...extra,
});

const B1G1: PromotionRule = { id: 'b1g1', name: 'Buy 1 get 1', kind: 'buy_x_get_y', buyQty: 1, getQty: 1 };

describe('promotionHints: set schemes', () => {
  it('buy 1 get 1 with one unit asks for one more, free', () => {
    expect(promotionHints([L('a', 999, 1)], [B1G1])).toEqual([
      { promotionId: 'b1g1', name: 'Buy 1 get 1', kind: 'buy_x_get_y', addQty: 1, getQty: 1, getPercent: 100 },
    ]);
  });

  it('a complete set asks for nothing; a third unit asks for one more', () => {
    expect(promotionHints([L('a', 999, 2)], [B1G1])).toEqual([]);
    expect(promotionHints([L('a', 999, 3)], [B1G1]).map((h) => h.addQty)).toEqual([1]);
  });

  it('buy 2 get 1 at 50 %: one unit asks for two more, two units for one', () => {
    const rule: PromotionRule = { id: 'b2g1', name: 'B2G1 half', kind: 'buy_x_get_y', buyQty: 2, getQty: 1, getPercent: 50 };
    expect(promotionHints([L('a', 500, 1)], [rule])).toEqual([
      { promotionId: 'b2g1', name: 'B2G1 half', kind: 'buy_x_get_y', addQty: 2, getQty: 1, getPercent: 50 },
    ]);
    expect(promotionHints([L('a', 500, 1), L('b', 700, 1)], [rule]).map((h) => h.addQty)).toEqual([1]);
  });

  it('counts only the lines the scheme targets', () => {
    const rule = { ...B1G1, target: { menuItemIds: ['m-tee'] } };
    expect(promotionHints([L('jeans', 1999, 1)], [rule])).toEqual([]);
    expect(promotionHints([L('tee', 599, 1), L('jeans', 1999, 1)], [rule]).map((h) => h.addQty)).toEqual([1]);
  });

  it('never counts units another exclusive scheme took (a stackable one counts them)', () => {
    const big: PromotionRule = { id: 'big', name: '50% off', kind: 'percent_off', value: 50 };
    expect(promotionHints([L('a', 1000, 1)], [big, B1G1])).toEqual([]);
    expect(promotionHints([L('a', 1000, 1)], [big, { ...B1G1, stackable: true }]).map((h) => h.promotionId)).toEqual(['b1g1']);
  });

  it('N for ₹X asks for the rest of the set only when the set would save', () => {
    const rule: PromotionRule = { id: 'three', name: '3 for ₹999', kind: 'n_for_price', bundleQty: 3, bundlePrice: 999 };
    expect(promotionHints([L('a', 499, 2)], [rule])).toEqual([
      { promotionId: 'three', name: '3 for ₹999', kind: 'n_for_price', addQty: 1, bundleQty: 3, bundlePrice: 999 },
    ]);
    // ₹300 a unit: three cost ₹900, the "offer" would cost more.
    expect(promotionHints([L('a', 300, 2)], [rule])).toEqual([]);
  });

  it('fractional quantities (weighed goods) never count', () => {
    expect(promotionHints([L('a', 100, 1.5)], [B1G1])).toEqual([]);
  });
});

describe('promotionHints: bill tiers', () => {
  const TIER: PromotionRule = {
    id: 'tier',
    name: 'Spend more',
    kind: 'bill_tier',
    tiers: [
      { minSubtotal: 5000, type: 'percentage', value: 5 },
      { minSubtotal: 10000, type: 'fixed', value: 1000 },
    ],
  };

  it('asks for what is left to the first tier', () => {
    expect(promotionHints([L('a', 4200, 1)], [TIER])).toEqual([
      {
        promotionId: 'tier',
        name: 'Spend more',
        kind: 'bill_tier',
        addAmount: 800,
        tier: { minSubtotal: 5000, type: 'percentage', value: 5 },
      },
    ]);
  });

  it('on a tier already, asks for the next one; past the last, nothing', () => {
    expect(promotionHints([L('a', 6000, 1)], [TIER]).map((h) => [h.addAmount, h.tier?.minSubtotal])).toEqual([[4000, 10000]]);
    expect(promotionHints([L('a', 12000, 1)], [TIER])).toEqual([]);
  });

  it('a non-stackable tier counts only lines without an item scheme, after them for a stackable one', () => {
    const pct: PromotionRule = { id: 'pct', name: '10%', kind: 'percent_off', value: 10, target: { menuItemIds: ['m-a'] } };
    // a: 3000 under 10 % (2700 left), b: 1500 plain.
    const lines = [L('a', 3000, 1), L('b', 1500, 1)];
    expect(promotionHints(lines, [pct, TIER]).map((h) => h.addAmount)).toEqual([3500]);
    expect(promotionHints(lines, [pct, { ...TIER, stackable: true }]).map((h) => h.addAmount)).toEqual([800]);
  });

  it('skips a next tier that saves no more than the tier the bill already has', () => {
    const other: PromotionRule = { id: 'flat', name: 'Flat', kind: 'bill_tier', tiers: [{ minSubtotal: 1000, type: 'fixed', value: 900 }] };
    // The bill gets ₹900 off already; 5 % of ₹5,000 = ₹250 is no better.
    expect(promotionHints([L('a', 4200, 1)], [TIER, other])).toEqual([]);
  });

  it('set hints come first, then tiers; the same input always gives the same hints', () => {
    const lines = [L('a', 999, 1), L('b', 2000, 1)];
    const rules = [TIER, { ...B1G1, target: { menuItemIds: ['m-a'] } }];
    const first = promotionHints(lines, rules);
    expect(first.map((h) => h.kind)).toEqual(['buy_x_get_y', 'bill_tier']);
    expect(promotionHints(lines, [...rules].reverse())).toEqual(first);
  });

  it('no rules, no lines: nothing', () => {
    expect(promotionHints([L('a', 100, 1)], [])).toEqual([]);
    expect(promotionHints([], [B1G1])).toEqual([]);
  });
});

describe('orderPromotionHints', () => {
  it('reads order lines as itemsWithPromotions does: cancelled lines never count', () => {
    const items = [
      { id: 'l1', name: 'Tee', menuItemId: 'm-tee', quantity: 1, totalPrice: 599, taxRate: 5 },
      { id: 'l2', name: 'Tee', menuItemId: 'm-tee', quantity: 1, totalPrice: 599, taxRate: 5, status: 'cancelled' },
    ];
    expect(orderPromotionHints(items, [B1G1]).map((h) => h.addQty)).toEqual([1]);
    expect(orderPromotionHints(items.map((i) => ({ ...i, status: 'pending' })), [B1G1])).toEqual([]);
    expect(orderPromotionHints(items, null)).toEqual([]);
  });
});
