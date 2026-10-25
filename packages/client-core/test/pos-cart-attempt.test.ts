import { describe, expect, it } from 'vitest';
import {
  emptyCart,
  isLocked,
  isPlaced,
  isUnresolved,
  removeLine,
  setContext,
  setLineQuantity,
  type CartLine,
  type PosCart,
} from '../src';

/**
 * #310 follow-up: a cart whose order was created but not yet paid
 * remembers the order (`attempt.orderId`). It is locked like an unresolved
 * attempt, so it can't turn into a different sale under a new key.
 */
const line: CartLine = {
  lineId: 'l1',
  menuItemId: 'm1',
  name: 'Tea',
  quantity: 1,
  variantId: null,
  sizeId: null,
  spiceLevelId: null,
  addOnIds: [],
  removals: [],
  notes: '',
  groups: {},
  resolvedAt: 1,
  issue: null,
} as unknown as CartLine;
const base: PosCart = { ...emptyCart('takeaway'), lines: [line] };

describe('cart attempt states', () => {
  it('no attempt: editable', () => {
    expect([isUnresolved(base), isPlaced(base), isLocked(base)]).toEqual([false, false, false]);
  });

  it('unresolved: locked, not placed', () => {
    const c = { ...base, attempt: { key: 'k', hash: 'h', unresolved: true } };
    expect([isUnresolved(c), isPlaced(c), isLocked(c)]).toEqual([true, false, true]);
  });

  it('resolved without an order id (an older stored cart): editable, edits drop the attempt', () => {
    const c = { ...base, attempt: { key: 'k', hash: 'h', unresolved: false } };
    expect(isLocked(c)).toBe(false);
    expect(setLineQuantity(c, 'l1', 3).attempt).toBeNull();
  });

  it('placed: locked, every edit refused, the order id kept', () => {
    const c: PosCart = {
      ...base,
      attempt: { key: 'k', hash: 'h', unresolved: false, orderId: 'o-1', orderNumber: '7' },
    };
    expect([isUnresolved(c), isPlaced(c), isLocked(c)]).toEqual([false, true, true]);
    expect(setLineQuantity(c, 'l1', 3)).toBe(c);
    expect(removeLine(c, 'l1')).toBe(c);
    expect(setContext(c, { orderType: 'dine_in' })).toBe(c);
  });
});
