import { describe, expect, it } from 'vitest';
import { localOrderHints, offerPeriodFrom, parseQuote, promotionHintText } from '../src/index';

// RX-22: the till's "add N more to get …" hints: the quote's answer online,
// the shared domain rule over the till's own order offline, and the words.

describe('scheme hints', () => {
  it('parseQuote carries the server’s hints (none = empty)', () => {
    const base = { currency: 'INR', lines: [], pricing: { subtotal: 999, total: 999 } } as never;
    expect(parseQuote(base).promotionHints).toEqual([]);
    const q = parseQuote({
      ...(base as object),
      promotionHints: [
        {
          promotionId: 'p',
          name: 'B1G1',
          kind: 'buy_x_get_y',
          addQty: 1,
          getQty: 1,
          getPercent: 100,
        },
      ],
    } as never);
    expect(q.promotionHints).toEqual([
      {
        promotionId: 'p',
        name: 'B1G1',
        kind: 'buy_x_get_y',
        addQty: 1,
        getQty: 1,
        getPercent: 100,
      },
    ]);
  });

  it('localOrderHints: the order’s live lines under the rules it was rung up with', () => {
    const order = {
      items: [
        { id: 'l1', name: 'Tee', menuItemId: 'tee', quantity: 1, totalPrice: 999, taxRate: 5 },
      ],
      pricing: {
        promotionRules: [{ id: 'p', name: 'B1G1', kind: 'buy_x_get_y', buyQty: 1, getQty: 1 }],
      },
    };
    expect(localOrderHints(order).map((h) => [h.promotionId, h.addQty])).toEqual([['p', 1]]);
    expect(localOrderHints({ items: order.items, pricing: {} })).toEqual([]);
    expect(localOrderHints(null)).toEqual([]);
  });

  it('promotionHintText words each kind, money in the business currency', () => {
    expect(
      promotionHintText(
        { promotionId: 'p', name: 'x', kind: 'buy_x_get_y', addQty: 1, getQty: 1, getPercent: 100 },
        'INR',
      ),
    ).toBe('Add 1 more to get 1 free');
    expect(
      promotionHintText(
        { promotionId: 'p', name: 'x', kind: 'buy_x_get_y', addQty: 2, getQty: 1, getPercent: 50 },
        'INR',
      ),
    ).toBe('Add 2 more to get 1 at 50% off');
    expect(
      promotionHintText(
        {
          promotionId: 'p',
          name: 'x',
          kind: 'n_for_price',
          addQty: 1,
          bundleQty: 3,
          bundlePrice: 999,
        },
        'INR',
      ),
    ).toBe('Add 1 more: 3 for ₹999.00');
    expect(
      promotionHintText(
        {
          promotionId: 'p',
          name: 'x',
          kind: 'bill_tier',
          addAmount: 800,
          tier: { minSubtotal: 5000, type: 'percentage', value: 5 },
        },
        'INR',
      ),
    ).toBe('Add ₹800.00 more to get 5% off the bill');
    expect(
      promotionHintText(
        {
          promotionId: 'p',
          name: 'x',
          kind: 'bill_tier',
          addAmount: 1,
          tier: { minSubtotal: 10000, type: 'fixed', value: 1000 },
        },
        'INR',
      ),
    ).toBe('Add ₹1.00 more to get ₹1,000.00 off the bill');
  });

  it('offerPeriodFrom defaults to the week', () => {
    expect(offerPeriodFrom('month')).toBe('month');
    expect(offerPeriodFrom('year')).toBe('week');
    expect(offerPeriodFrom(null)).toBe('week');
  });
});
