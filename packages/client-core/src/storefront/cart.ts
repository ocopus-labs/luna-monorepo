import { m } from '@ocopus/i18n/messages';
import type { Schema } from '@ocopus/contract';
import {
  readStored,
  removeStored,
  writeStored,
  STORAGE_KEYS,
  type StorageAreas,
  type StorageKeyDef,
} from '../storage/registry';
import type { MenuItem, MenuOptionGroup, OnlineOrderType, StoreMenu } from './model';

/**
 * One cart model for the online storefront and the QR table (PRD 06
 * ONL-FR-02), with two persistence adapters: `localStorage` per slug for
 * online (it survives the Google sign-in round trip) and `sessionStorage` per
 * slug + table for QR (gone when the tab closes). Lines hold only
 * order-item-contract fields (ONL-FR-03): ids and the option objects copied
 * from the menu, never generated ids, never contact details. Any price on a
 * line is for display; the order is priced by the server quote.
 */

export interface CartChoice {
  readonly id: string;
  readonly name: string;
  readonly price: number;
}

export interface StoreCartLine {
  /** Same item + same options = same line (quantities merge). */
  readonly key: string;
  readonly menuItemId: string;
  readonly name: string;
  readonly image: string | null;
  readonly veg: boolean | null;
  readonly basePrice: number;
  readonly size?: CartChoice;
  readonly spiceLevel?: CartChoice;
  readonly addOns: readonly CartChoice[];
  readonly removals: readonly string[];
  readonly specialInstructions?: string;
  readonly quantity: number;
}

export interface Cart {
  readonly lines: readonly StoreCartLine[];
  readonly orderType?: OnlineOrderType;
  readonly couponCode?: string;
}

export const EMPTY_CART: Cart = { lines: [] };

export const STORE_MAX_LINE_QUANTITY = 50;

export function lineKey(line: Omit<StoreCartLine, 'key' | 'quantity'>): string {
  return [
    line.menuItemId,
    line.size?.id ?? '',
    line.spiceLevel?.id ?? '',
    line.addOns
      .map((a) => a.id)
      .sort()
      .join('+'),
    [...line.removals].sort().join('+'),
    (line.specialInstructions ?? '').trim(),
  ].join('|');
}

export function addLine(cart: Cart, line: Omit<StoreCartLine, 'key'>): Cart {
  const key = lineKey(line);
  const existing = cart.lines.find((l) => l.key === key);
  if (existing) {
    return setQuantity(cart, key, existing.quantity + line.quantity);
  }
  return {
    ...cart,
    lines: [
      ...cart.lines,
      { ...line, key, quantity: clampQuantity(line.quantity) },
    ],
  };
}

function clampQuantity(q: number): number {
  return Math.max(1, Math.min(STORE_MAX_LINE_QUANTITY, Math.floor(q)));
}

export function setQuantity(cart: Cart, key: string, quantity: number): Cart {
  if (quantity <= 0) return removeStoreLine(cart, key);
  return {
    ...cart,
    lines: cart.lines.map((l) => (l.key === key ? { ...l, quantity: clampQuantity(quantity) } : l)),
  };
}

export function removeStoreLine(cart: Cart, key: string): Cart {
  return { ...cart, lines: cart.lines.filter((l) => l.key !== key) };
}

export function cartCount(cart: Cart): number {
  return cart.lines.reduce((n, l) => n + l.quantity, 0);
}

/** How many of an item are in the cart, across its option variants. */
export function itemCount(cart: Cart, menuItemId: string): number {
  return cart.lines.filter((l) => l.menuItemId === menuItemId).reduce((n, l) => n + l.quantity, 0);
}

/** Display only: base plus the options' menu prices, per unit. */
export function displayUnitPrice(line: Pick<StoreCartLine, 'basePrice' | 'size' | 'spiceLevel' | 'addOns'>): number {
  const opts =
    (line.size?.price ?? 0) +
    (line.spiceLevel?.price ?? 0) +
    line.addOns.reduce((s, a) => s + a.price, 0);
  return Math.round((line.basePrice + opts) * 100) / 100;
}

/** Display only (the cart bar before the first quote lands). */
export function displaySubtotal(cart: Cart): number {
  return Math.round(cart.lines.reduce((s, l) => s + displayUnitPrice(l) * l.quantity, 0) * 100) / 100;
}

/** "Large · Cheese · no onion". */
export function lineOptionsText(line: StoreCartLine): string {
  return [
    line.size?.name,
    line.spiceLevel?.name,
    ...line.addOns.map((a) => a.name),
    ...line.removals.map((r) => `no ${r}`),
  ]
    .filter(Boolean)
    .join(' · ');
}

/** The request lines for the quote, checkout and place (order-item contract). */
export function toOrderItems(cart: Cart): Schema<'OnlineOrderItemDto'>[] {
  return cart.lines.map((l) => {
    const modifiers: NonNullable<Schema<'OnlineOrderItemDto'>['modifiers']> = {};
    if (l.size) modifiers.size = { ...l.size };
    if (l.spiceLevel) modifiers.spiceLevel = { ...l.spiceLevel };
    if (l.addOns.length) modifiers.addOns = l.addOns.map((a) => ({ ...a }));
    if (l.removals.length) modifiers.removals = [...l.removals];
    if (l.specialInstructions?.trim()) {
      modifiers.specialInstructions = l.specialInstructions.trim();
    }
    return {
      menuItemId: l.menuItemId,
      name: l.name,
      quantity: l.quantity,
      basePrice: l.basePrice,
      ...(Object.keys(modifiers).length > 0 && { modifiers }),
    };
  });
}

// ─────────────────────────────── Item sheet selection ───────────────────────────────

/** Picked option ids per group (`MenuOptionGroup.id`). */
export type Selection = Readonly<Record<string, readonly string[]>>;

/** The default selection: each pick-one required group's default option. */
export function defaultSelection(item: MenuItem): Selection {
  const out: Record<string, string[]> = {};
  for (const g of item.groups) {
    const def = g.options.find((o) => o.isDefault && o.isAvailable);
    if (def && g.max === 1) out[g.id] = [def.id];
  }
  return out;
}

export function toggleChoice(group: MenuOptionGroup, selection: Selection, optionId: string): Selection {
  const current = selection[group.id] ?? [];
  let next: string[];
  if (group.max === 1) {
    next = current.includes(optionId) && group.min === 0 ? [] : [optionId];
  } else if (current.includes(optionId)) {
    next = current.filter((id) => id !== optionId);
  } else if (current.length < group.max) {
    next = [...current, optionId];
  } else {
    next = [...current];
  }
  return { ...selection, [group.id]: next };
}

/** Groups whose rules the selection doesn't meet yet, with the reason. */
export function selectionProblems(item: MenuItem, selection: Selection): Record<string, string> {
  const out: Record<string, string> = {};
  for (const g of item.groups) {
    const n = (selection[g.id] ?? []).length;
    if (n < g.min) out[g.id] = g.min === 1 ? m.store_rule_choose_one() : m.store_rule_choose_min({ count: g.min });
    else if (n > g.max) out[g.id] = m.store_rule_choose_max({ count: g.max });
  }
  return out;
}

/** "Required · pick 1", "Optional · up to 3". */
export function groupRule(g: MenuOptionGroup): string {
  if (g.min > 0) {
    if (g.min === g.max) return m.store_rule_required_exact({ count: g.min });
    return m.store_rule_required_range({ min: g.min, max: g.max });
  }
  return g.max === 1 ? m.store_rule_optional_one() : m.store_rule_optional_max({ count: g.max });
}

/** The cart line a completed item sheet adds. */
export function lineFromSelection(
  item: MenuItem,
  selection: Selection,
  extras: { quantity: number; removals?: readonly string[]; note?: string },
): Omit<StoreCartLine, 'key'> {
  let size: CartChoice | undefined;
  let spiceLevel: CartChoice | undefined;
  const addOns: CartChoice[] = [];
  for (const g of item.groups) {
    for (const id of selection[g.id] ?? []) {
      const o = g.options.find((x) => x.id === id);
      if (!o) continue;
      const choice = { id: o.id, name: o.name, price: o.price };
      if (g.slot === 'size') size = choice;
      else if (g.slot === 'spiceLevel') spiceLevel = choice;
      else addOns.push(choice);
    }
  }
  return {
    menuItemId: item.id,
    name: item.name,
    image: item.image,
    veg: item.veg,
    basePrice: item.price,
    ...(size && { size }),
    ...(spiceLevel && { spiceLevel }),
    addOns,
    removals: [...(extras.removals ?? [])],
    ...(extras.note?.trim() && { specialInstructions: extras.note.trim() }),
    quantity: extras.quantity,
  };
}

// ─────────────────────────────── Re-resolve against the menu ───────────────────────────────

export type LineIssue =
  | { readonly kind: 'removed' }
  | { readonly kind: 'sold-out' }
  | { readonly kind: 'options-changed' }
  | { readonly kind: 'price-changed'; readonly price: number };

/**
 * Re-resolve a saved cart against today's menu (ONL-FR-04): a line whose
 * item is gone or sold out, an option that's gone or sold out, or a changed
 * price is flagged. A changed price is fixed in place (with the new base and
 * option prices) and flagged so the customer sees it before placing.
 */
export function reconcileCart(cart: Cart, menu: StoreMenu): { cart: Cart; issues: Record<string, LineIssue> } {
  const items = new Map<string, MenuItem>();
  for (const c of menu.categories) for (const i of c.items) items.set(i.id, i);
  const issues: Record<string, LineIssue> = {};
  const lines = cart.lines.map((line) => {
    const item = items.get(line.menuItemId);
    if (!item) {
      issues[line.key] = { kind: 'removed' };
      return line;
    }
    if (!item.isAvailable) {
      issues[line.key] = { kind: 'sold-out' };
      return line;
    }
    const options = new Map<string, { price: number; available: boolean }>();
    for (const g of item.groups) for (const o of g.options) options.set(o.id, { price: o.price, available: o.isAvailable });
    const chosen = [line.size, line.spiceLevel, ...line.addOns].filter((c): c is CartChoice => !!c);
    if (chosen.some((c) => !options.get(c.id)?.available)) {
      issues[line.key] = { kind: 'options-changed' };
      return line;
    }
    const reprice = (c?: CartChoice) => (c ? { ...c, price: options.get(c.id)!.price } : undefined);
    const next: StoreCartLine = {
      ...line,
      basePrice: item.price,
      ...(line.size && { size: reprice(line.size) }),
      ...(line.spiceLevel && { spiceLevel: reprice(line.spiceLevel) }),
      addOns: line.addOns.map((a) => reprice(a)!),
    };
    if (displayUnitPrice(next) !== displayUnitPrice(line)) {
      issues[line.key] = { kind: 'price-changed', price: displayUnitPrice(next) };
    }
    return next;
  });
  return { cart: { ...cart, lines }, issues };
}

// ─────────────────────────────── Persistence ───────────────────────────────

const scoped = (def: StorageKeyDef, suffix: string): StorageKeyDef => ({
  ...def,
  name: `${def.name}:${suffix}`,
});

export interface CartStore {
  read(): Cart;
  write(cart: Cart): void;
  clear(): void;
}

function store(areas: StorageAreas, def: StorageKeyDef): CartStore {
  return {
    read: () => {
      const v = readStored<Cart>(areas, def);
      return v && Array.isArray(v.lines) ? v : EMPTY_CART;
    },
    write: (cart) => {
      if (cart.lines.length === 0 && !cart.couponCode) removeStored(areas, def);
      else writeStored(areas, def, cart);
    },
    clear: () => removeStored(areas, def),
  };
}

/** Online storefront cart: `localStorage`, one per slug. */
export function onlineCartStore(areas: StorageAreas, slug: string): CartStore {
  return store(areas, scoped(STORAGE_KEYS.storeCart, slug));
}

/** QR table cart: `sessionStorage`, one per slug + table. */
export function tableCartStore(areas: StorageAreas, slug: string, table: string): CartStore {
  return store(areas, scoped(STORAGE_KEYS.tableCart, `${slug}:${table}`));
}

// ─────────────────────────────── Checkout attempt ───────────────────────────────

/**
 * One checkout attempt (ONL-FR-26..28): the idempotency key minted when Place
 * is pressed for a payload, then the order it created and the gateway step.
 * No PII. Kept per slug (and table for QR) so any tab can recover it.
 */
export interface CheckoutAttempt {
  readonly key: string;
  /** The payload the key belongs to; a different payload is a new attempt. */
  readonly payload: string;
  readonly orderId?: string;
  readonly trackingToken?: string;
  readonly orderNumber?: string;
  readonly gateway?: 'razorpay' | 'stripe' | 'dodo' | 'cash' | 'upi' | 'counter';
  /** Razorpay's handler response, stored before verify (ONL-FR-34). */
  readonly razorpay?: {
    readonly razorpayOrderId: string;
    readonly paymentId: string;
    readonly signature: string;
  };
}

export interface AttemptStore {
  read(): CheckoutAttempt | null;
  write(a: CheckoutAttempt): void;
  clear(): void;
}

export function attemptStore(areas: StorageAreas, scope: string): AttemptStore {
  const def = scoped(STORAGE_KEYS.storeAttempt, scope);
  return {
    read: () => readStored<CheckoutAttempt>(areas, def),
    write: (a) => writeStored(areas, def, a),
    clear: () => removeStored(areas, def),
  };
}

/** Customer sign-out (ONL-FR-59): every pending attempt on this device goes (carts: `forgetCarts`). */
export function clearCustomerAttempts(areas: StorageAreas): void {
  const prefix = `device:${STORAGE_KEYS.storeAttempt.name}:`;
  const local = areas.local;
  if (!local) return;
  try {
    const doomed: string[] = [];
    for (let i = 0; i < local.length; i++) {
      const key = local.key(i);
      if (key?.startsWith(prefix)) doomed.push(key);
    }
    for (const key of doomed) local.removeItem(key);
  } catch {
    /* blocked storage: nothing stored either */
  }
}

/**
 * Customer sign-out on a shared phone (QA-8 P3-4): every saved cart on this
 * device goes too, online (`device:store-cart:<slug>`, local) and QR table
 * (`session:table-cart:<slug>:<table>`, session), so the next person doesn't
 * open the menu with someone else's basket.
 */
export function forgetCarts(areas: StorageAreas): void {
  const sweep = (area: Storage | null | undefined, prefix: string) => {
    if (!area) return;
    try {
      const doomed: string[] = [];
      for (let i = 0; i < area.length; i++) {
        const key = area.key(i);
        if (key?.startsWith(prefix)) doomed.push(key);
      }
      for (const key of doomed) area.removeItem(key);
    } catch {
      /* blocked storage: nothing stored either */
    }
  };
  sweep(areas.local, `device:${STORAGE_KEYS.storeCart.name}:`);
  sweep(areas.session, `session:${STORAGE_KEYS.tableCart.name}:`);
}

/** The attempt for this payload: the stored one when the payload matches, else a fresh key. */
export function attemptFor(
  existing: CheckoutAttempt | null,
  payload: string,
  mint: () => string = () => globalThis.crypto.randomUUID(),
): CheckoutAttempt {
  if (existing && existing.payload === payload && !existing.orderId) return existing;
  return { key: mint(), payload };
}

/** This browser's device id for QR ordering (BE-OO-27), minted once. */
export function storeDeviceId(
  areas: StorageAreas,
  mint: () => string = () => globalThis.crypto.randomUUID(),
): string {
  const existing = readStored<string>(areas, STORAGE_KEYS.storeDevice);
  if (existing) return existing;
  const id = mint();
  writeStored(areas, STORAGE_KEYS.storeDevice, id);
  return id;
}
