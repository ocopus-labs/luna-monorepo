import {
  STORAGE_KEYS,
  businessScoped,
  readStored,
  removeStored,
  writeStored,
  type StorageAreas,
} from '../storage/registry';
import { cartQuantity, type PosCart } from './cart';

/**
 * The open sale and parked sales, persisted per user + business through the
 * storage registry (PRD 00 §11, PRD 03 POS-FR-14). Parking is device-local:
 * there is no server-side "held order" (PRD 03 §3 keeps held orders out of
 * the launch API), so a parked sale is a cart on this till, re-resolved
 * against the current menu when it is resumed.
 */

export const MAX_HELD_SALES = 12;

export interface HeldSale {
  readonly id: string;
  /** What the cashier will recognise: "Table 4", "Takeaway · 3 items", or a typed name. */
  readonly label: string;
  readonly heldAt: number;
  readonly cart: PosCart;
}

/** A stored cart is only trusted when it has the expected shape. */
function isCart(v: unknown): v is PosCart {
  if (!v || typeof v !== 'object') return false;
  const c = v as Record<string, unknown>;
  return Array.isArray(c.lines) && typeof c.orderType === 'string';
}

export function readOpenCart(areas: StorageAreas, userId: string, businessId: string): PosCart | null {
  const v = readStored<unknown>(areas, businessScoped(STORAGE_KEYS.posCart, businessId), userId);
  return isCart(v) ? v : null;
}

export function writeOpenCart(
  areas: StorageAreas,
  userId: string,
  businessId: string,
  cart: PosCart,
): void {
  const def = businessScoped(STORAGE_KEYS.posCart, businessId);
  // An empty cart with no context left to keep is simply not stored.
  if (cart.lines.length === 0 && !cart.attempt && !cart.customerId && !cart.tableId && !cart.discount) {
    removeStored(areas, def, userId);
  } else {
    writeStored(areas, def, cart, userId);
  }
}

export function readHeldSales(areas: StorageAreas, userId: string, businessId: string): HeldSale[] {
  const v = readStored<unknown>(areas, businessScoped(STORAGE_KEYS.posHeld, businessId), userId);
  if (!Array.isArray(v)) return [];
  return v.filter(
    (h): h is HeldSale =>
      !!h && typeof h === 'object' && typeof (h as HeldSale).id === 'string' && isCart((h as HeldSale).cart),
  );
}

function writeHeld(areas: StorageAreas, userId: string, businessId: string, list: HeldSale[]) {
  const def = businessScoped(STORAGE_KEYS.posHeld, businessId);
  if (list.length === 0) removeStored(areas, def, userId);
  else writeStored(areas, def, list, userId);
}

export type HoldResult =
  | { readonly ok: true; readonly sale: HeldSale; readonly held: HeldSale[] }
  | { readonly ok: false; readonly reason: 'empty' | 'full' | 'locked' };

/** The label a parked sale gets when the cashier doesn't type one. */
export function defaultHoldLabel(cart: PosCart, tableName: string | null, orderTypeLabel: string): string {
  const n = cartQuantity(cart);
  const what = `${n} ${n === 1 ? 'item' : 'items'}`;
  return tableName ? `${tableName} · ${what}` : `${orderTypeLabel} · ${what}`;
}

/** Park the open sale (newest first). A sale mid-create can't be parked. */
export function holdSale(
  areas: StorageAreas,
  userId: string,
  businessId: string,
  cart: PosCart,
  label: string,
  newId: () => string,
  now: number = Date.now(),
): HoldResult {
  if (cart.lines.length === 0) return { ok: false, reason: 'empty' };
  if (cart.attempt?.unresolved) return { ok: false, reason: 'locked' };
  const held = readHeldSales(areas, userId, businessId);
  if (held.length >= MAX_HELD_SALES) return { ok: false, reason: 'full' };
  const sale: HeldSale = { id: newId(), label: label.trim().slice(0, 60), heldAt: now, cart: { ...cart, attempt: null } };
  const next = [sale, ...held];
  writeHeld(areas, userId, businessId, next);
  return { ok: true, sale, held: next };
}

/** Take a parked sale off the list (resume or discard) and return it. */
export function takeHeldSale(
  areas: StorageAreas,
  userId: string,
  businessId: string,
  id: string,
): { sale: HeldSale | null; held: HeldSale[] } {
  const held = readHeldSales(areas, userId, businessId);
  const sale = held.find((h) => h.id === id) ?? null;
  const next = held.filter((h) => h.id !== id);
  writeHeld(areas, userId, businessId, next);
  return { sale, held: next };
}
