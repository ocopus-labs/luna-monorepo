// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
// client-core's root pulls the ESC/POS encoder, which wants a canvas global.
vi.hoisted(() => {
  const g = globalThis as { ImageData?: unknown };
  g.ImageData ??= class {};
});
import { cartHash, type CartLine, type PosCart, type PosMenu } from '@ocopus/client-core';
import type { PosPage } from './access';
import { Register } from './register.svelte';
import { createPlan, roundKey } from './round-attempt';

/**
 * The till's open sale is stored per user + business so a reload keeps it.
 * A PAID sale must not be: if the cashier leaves the Paid screen without
 * pressing New order (reload, route change, closed tab), the paid cart used
 * to come back and could be rung up a second time. An unresolved attempt
 * (outcome unknown) and an open table's ticket must still survive a reload.
 */

const page = {
  businessId: 'biz-1',
  businessName: 'Cafe',
  businessType: 'restaurant',
  userId: 'user-1',
  staffName: 'Asha',
  tenant: '/restaurant/cafe',
  currency: 'INR',
  timezone: 'Asia/Kolkata',
  access: { orderTypes: ['takeaway', 'dine_in', 'counter'] },
} as unknown as PosPage;

const line = (id: string): CartLine =>
  ({
    lineId: id,
    menuItemId: `item-${id}`,
    name: `Item ${id}`,
    quantity: 2,
    variantId: null,
    sizeId: null,
    spiceLevelId: null,
    addOnIds: [],
    removals: [],
    notes: '',
    groups: {},
    resolvedAt: 1,
    issue: null,
  }) as unknown as CartLine;

const cart = (over: Partial<PosCart> = {}): PosCart => ({
  lines: [line('a'), line('b')],
  orderType: 'counter',
  tableId: null,
  customerId: null,
  discount: null,
  attempt: null,
  ...over,
});

/** A fresh Register reads what this device stored: the till after a reload. */
const reload = () => new Register(page);

afterEach(() => {
  localStorage.clear();
  sessionStorage.clear();
});

describe('Register persistence across a reload', () => {
  it('a paid sale is gone after a reload, though the Paid screen still shows it', () => {
    const register = new Register(page);
    register.replace(cart({ attempt: { key: 'k-1', hash: 'h-1', unresolved: true } }));
    // The server confirmed the sale.
    register.replace({ ...register.cart, attempt: { key: 'k-1', hash: 'h-1', unresolved: false } });
    register.consume();

    // Still on screen for the receipt, print and change…
    expect(register.cart.lines).toHaveLength(2);
    expect(register.consumed).toBe(true);
    // …but a reload opens an empty till.
    const after = reload();
    expect(after.cart.lines).toHaveLength(0);
    expect(after.cart.attempt).toBeNull();
  });

  it('a paid sale is not stored again by later bookkeeping on the Paid screen', () => {
    const register = new Register(page);
    register.replace(cart());
    register.consume();
    register.replace({ ...register.cart, attempt: { key: 'k-2', hash: 'h-2', unresolved: false } });
    register.setPriority('high');
    expect(reload().cart.lines).toHaveLength(0);
  });

  it('a paid sale cannot be held (recalling it would ring it up again)', () => {
    const register = new Register(page);
    register.replace(cart());
    register.consume();
    expect(register.hold('table 4')).toBe('empty');
    expect(register.parked).toHaveLength(0);
    expect(reload().parked).toHaveLength(0);
  });

  it('New order starts storing again', () => {
    const register = new Register(page);
    register.replace(cart());
    register.consume();
    register.reset();
    expect(register.consumed).toBe(false);
    register.replace(cart({ lines: [line('c')] }));
    expect(reload().cart.lines.map((l) => l.lineId)).toEqual(['c']);
  });

  it('an unresolved counter attempt survives a reload with the same key, still locked', () => {
    const register = new Register(page);
    register.replace(cart({ attempt: { key: 'k-unknown', hash: 'h-3', unresolved: true } }));
    // No answer came back; the tab is closed.
    const after = reload();
    expect(after.cart.lines).toHaveLength(2);
    expect(after.cart.attempt).toEqual({ key: 'k-unknown', hash: 'h-3', unresolved: true });
    expect(after.locked).toBe(true);
  });

  it('an unresolved attempt is never consumed: its key must be resent after a reload', () => {
    const register = new Register(page);
    register.replace(cart({ attempt: { key: 'k-open', hash: 'h-4', unresolved: true } }));
    register.consume();
    expect(register.consumed).toBe(false);
    expect(reload().cart.attempt).toEqual({ key: 'k-open', hash: 'h-4', unresolved: true });
  });

  it("an open table's ticket survives a reload", () => {
    const register = new Register(page);
    register.replace(cart({ orderType: 'dine_in', tableId: 'table-7' }));
    const after = reload();
    expect(after.cart.tableId).toBe('table-7');
    expect(after.cart.orderType).toBe('dine_in');
    expect(after.cart.lines).toHaveLength(2);
  });

  it('a held sale survives a reload and the open sale is not consumed by holding', () => {
    const register = new Register(page);
    register.replace(cart({ orderType: 'takeaway' }));
    expect(register.hold('Ravi')).toBe('ok');
    const after = reload();
    expect(after.parked).toHaveLength(1);
    expect(after.parked[0]!.cart.lines).toHaveLength(2);
    expect(after.cart.lines).toHaveLength(0);
  });
});

/** A menu holding the test lines' items, at `version`. */
const menuAt = (version: number): PosMenu => {
  const item = (id: string) => ({
    id: `item-${id}`,
    name: `Item ${id}`,
    isAvailable: true,
    priceMinor: 10000n,
    sizes: [],
    spiceLevels: [],
    addOns: [],
    groups: [],
    removals: [],
    variants: [],
  });
  const items = [item('a'), item('b')];
  return {
    version,
    currency: 'INR',
    byId: new Map(items.map((i) => [i.id, i])),
  } as unknown as PosMenu;
};

const neverMint = () => {
  throw new Error('a new key was minted');
};

describe('#310 follow-up: an order created but not yet paid, after a reload', () => {
  const placedCart = (menu: PosMenu) => {
    const register = new Register(page);
    register.replace(cart({ orderType: 'takeaway' }));
    const hash = cartHash(register.cart, menu.version);
    // Charge: the create is sent, then answered with the order.
    register.replace({ ...register.cart, attempt: { key: 'k-create', hash, unresolved: true } });
    register.replace({
      ...register.cart,
      attempt: { key: 'k-create', hash, unresolved: false, orderId: 'o-1', orderNumber: '12' },
    });
    return register;
  };

  it('the cart keeps its order across a reload, locked, and Charge resumes it even after the menu changed', () => {
    placedCart(menuAt(1));
    // The tab reloads on the payment screen; the menu was republished meanwhile.
    const after = reload();
    const menu2 = menuAt(2);
    after.resolveAgainst(menu2);
    expect(after.placed).toBe(true);
    expect(after.locked).toBe(true);
    expect(after.cart.attempt).toMatchObject({ orderId: 'o-1', orderNumber: '12' });
    // The hash moved with the menu version: before, that minted a second create key.
    const hash2 = cartHash(after.cart, menu2.version);
    expect(hash2).not.toBe(after.cart.attempt!.hash);
    expect(createPlan(after.cart, hash2, neverMint)).toEqual({
      kind: 'resume',
      orderId: 'o-1',
      orderNumber: '12',
    });
  });

  it('a placed cart cannot be edited, held or retyped into a different sale', () => {
    placedCart(menuAt(1));
    const after = reload();
    after.setQuantity('a', 5);
    after.remove('b');
    after.setOrderType('dine_in');
    expect(after.cart.lines.map((l) => [l.lineId, l.quantity])).toEqual([
      ['a', 2],
      ['b', 2],
    ]);
    expect(after.cart.attempt?.orderId).toBe('o-1');
    expect(after.hold('later')).toBe('locked');
    expect(after.add(menuAt(1).byId.get('item-a')!, {} as never, menuAt(1)).ok).toBe(false);
  });

  it('once paid it is consumed (gone after a reload); Clear starts a fresh sale', () => {
    const paid = placedCart(menuAt(1));
    paid.consume();
    expect(reload().cart.lines).toHaveLength(0);

    const cleared = placedCart(menuAt(1));
    cleared.reset();
    const after = reload();
    expect(after.placed).toBe(false);
    expect(after.cart.attempt).toBeNull();
  });

  it('an unresolved create resends its key after a reload, whatever the menu version', () => {
    const register = new Register(page);
    register.replace(cart({ attempt: { key: 'k-unknown', hash: 'h-old', unresolved: true } }));
    const after = reload();
    expect(createPlan(after.cart, 'h-new-menu', neverMint)).toEqual({
      kind: 'create',
      key: 'k-unknown',
      retrying: true,
    });
  });
});

describe('round idempotency key across a reload', () => {
  const round = { id: 'o-9', orderNumber: 'ORD-9', tableNumber: '4' };

  it('a round whose answer was lost keeps its key and its lock through a reload', () => {
    const register = new Register(page);
    register.startRound(round);
    register.replace({ ...register.cart, lines: [line('a')] });
    const first = roundKey(register.cart, () => 'k-round-1');
    expect(first).toEqual({ key: 'k-round-1', retrying: false });
    register.replace({
      ...register.cart,
      attempt: { key: first.key, hash: 'h', unresolved: true },
    });
    // Never consumed while unresolved: the KOT never printed, the tab reloads.
    register.consume();
    const after = reload();
    expect(after.cart.appendTo).toEqual({ orderId: 'o-9', orderNumber: 'ORD-9', tableNumber: '4' });
    expect(after.locked).toBe(true);
    expect(roundKey(after.cart, neverMint)).toEqual({ key: 'k-round-1', retrying: true });
  });

  it('a round on the bill is consumed: a reload opens an empty till', () => {
    const register = new Register(page);
    register.startRound(round);
    register.replace({
      ...register.cart,
      lines: [line('a')],
      attempt: { key: 'k-round-2', hash: 'h', unresolved: true },
    });
    register.replace({
      ...register.cart,
      attempt: { key: 'k-round-2', hash: 'h', unresolved: false },
    });
    register.consume();
    const after = reload();
    expect(after.cart.lines).toHaveLength(0);
    expect(after.cart.appendTo ?? null).toBeNull();
  });

  it('the next round gets a new key', () => {
    const register = new Register(page);
    register.startRound(round);
    let n = 0;
    expect(roundKey(register.cart, () => `k-${++n}`).key).toBe('k-1');
    expect(roundKey(register.cart, () => `k-${++n}`).key).toBe('k-2');
  });
});

describe('the over-the-limit notice (QA-F2 POS-3)', () => {
  it('Remove takes every manual discount off, bill and lines, and stores the cart once', () => {
    const register = new Register(page);
    register.replace(
      cart({
        discount: { type: 'percentage', value: '10' },
        lines: [
          { ...line('a'), discount: { type: 'percentage', value: '30' } } as CartLine,
          line('b'),
          { ...line('c'), discount: { type: 'fixed', value: '50' } } as CartLine,
        ],
      }),
    );
    const writes = vi.spyOn(Storage.prototype, 'setItem');
    register.clearDiscounts();
    expect(register.cart.discount).toBeNull();
    expect(register.cart.lines.map((l) => l.discount ?? null)).toEqual([null, null, null]);
    expect(register.cart.lines.map((l) => l.lineId)).toEqual(['a', 'b', 'c']);
    expect(writes).toHaveBeenCalledTimes(1);
    writes.mockRestore();
    expect(reload().cart.lines.some((l) => l.discount)).toBe(false);
  });
});
