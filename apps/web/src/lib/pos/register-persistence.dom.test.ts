// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
// client-core's root pulls the ESC/POS encoder, which wants a canvas global.
vi.hoisted(() => {
  const g = globalThis as { ImageData?: unknown };
  g.ImageData ??= class {};
});
import type { CartLine, PosCart } from '@ocopus/client-core';
import type { PosPage } from './access';
import { Register } from './register.svelte';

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
