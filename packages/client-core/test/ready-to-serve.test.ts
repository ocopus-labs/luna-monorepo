import { describe, expect, it } from 'vitest';
import {
  createItemBody,
  emptyItemDraft,
  hasKitchenLines,
  itemDraft,
  parseCatalogItem,
  parseOpenOrders,
  parseOrder,
  parsePosOrder,
  updateItemPatch,
} from '../src';

// Ready to serve (no kitchen): the item's tri-state override round-trips
// through the editor, and order lines carry the server's flag.

const apiItem = (requiresKitchen?: boolean | null) => ({
  id: 'item-1',
  name: 'Water bottle',
  price: 20,
  categoryId: 'cat-1',
  isAvailable: true,
  ...(requiresKitchen !== undefined && { requiresKitchen }),
});

describe('item override (inherit / ready / prep)', () => {
  it('reads the override into the draft', () => {
    expect(itemDraft(parseCatalogItem(apiItem())).kitchen).toBe('inherit');
    expect(itemDraft(parseCatalogItem(apiItem(null))).kitchen).toBe('inherit');
    expect(itemDraft(parseCatalogItem(apiItem(false))).kitchen).toBe('ready');
    expect(itemDraft(parseCatalogItem(apiItem(true))).kitchen).toBe('prep');
  });

  it('create sends the override, or nothing to inherit', () => {
    const base = { ...emptyItemDraft('cat-1'), name: 'Water', price: '20' };
    expect(createItemBody({ ...base, kitchen: 'ready' }).requiresKitchen).toBe(false);
    expect(createItemBody({ ...base, kitchen: 'prep' }).requiresKitchen).toBe(true);
    expect('requiresKitchen' in createItemBody(base)).toBe(false);
  });

  it('an edit back to inherit clears the override with null', () => {
    const original = itemDraft(parseCatalogItem(apiItem(false)));
    expect(updateItemPatch(original, { ...original, kitchen: 'inherit' })).toEqual({
      requiresKitchen: null,
    });
    expect(updateItemPatch(original, { ...original, kitchen: 'prep' })).toEqual({
      requiresKitchen: true,
    });
    expect(updateItemPatch(original, original)).toEqual({});
  });
});

const water = { id: 'l-1', name: 'Water', quantity: 1, totalPrice: 20, status: 'ready', readyToServe: true };
const tikka = { id: 'l-2', name: 'Tikka', quantity: 1, totalPrice: 299, status: 'pending' };

describe('order lines', () => {
  it('the order page and KDS models carry the flag', () => {
    const o = parseOrder({ id: 'o-1', status: 'active', items: [water, tikka] });
    expect(o.lines.map((l) => l.readyToServe)).toEqual([true, false]);
  });

  it('the POS knows when an order has nothing for the kitchen (no KOT)', () => {
    expect(hasKitchenLines(parsePosOrder({ id: 'o-1', items: [water] }))).toBe(false);
    expect(hasKitchenLines(parsePosOrder({ id: 'o-2', items: [water, tikka] }))).toBe(true);
    expect(
      hasKitchenLines(parsePosOrder({ id: 'o-3', items: [water, { ...tikka, status: 'cancelled' }] })),
    ).toBe(false);
  });

  it('open orders take another round whatever the kitchen is doing (QA P1-10)', () => {
    const [a, b, c] = parseOpenOrders({
      orders: [
        { id: 'a', status: 'ready', items: [water], balanceDue: 10 },
        { id: 'b', status: 'ready', items: [water, { ...tikka, status: 'ready' }], balanceDue: 10 },
        { id: 'c', status: 'preparing', items: [{ ...tikka, status: 'preparing' }], balanceDue: 10 },
      ],
    });
    expect([a?.canAddRound, b?.canAddRound, c?.canAddRound]).toEqual([true, true, true]);
  });

  it('the unpaid list is by money due, not kitchen status (QA P0-1, P1-11)', () => {
    const list = parseOpenOrders({
      orders: [
        // Kitchen done, nothing paid: still on the till.
        { id: 'served', status: 'serving', paymentStatus: 'pending', balanceDue: 450, items: [tikka] },
        // Part paid.
        { id: 'part', status: 'preparing', paymentStatus: 'partial', balanceDue: 50, items: [tikka] },
        // Part refunded after paying in full: nothing due, never a ₹0.00 row.
        { id: 'refunded', status: 'serving', paymentStatus: 'partially_refunded', balanceDue: 0, items: [tikka] },
        // Paid, still cooking.
        { id: 'paid', status: 'preparing', paymentStatus: 'paid', balanceDue: 0, items: [tikka] },
      ],
    });
    expect(list.map((o) => o.id).sort()).toEqual(['part', 'served']);
  });
});
