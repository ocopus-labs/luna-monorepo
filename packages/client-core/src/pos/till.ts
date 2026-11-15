import { orderCallNumber, type OrderType } from '@ocopus/domain/browser';
import {
  STORAGE_KEYS,
  businessScoped,
  readStored,
  removeStored,
  writeStored,
  type StorageAreas,
} from '../storage/registry';
import type { PosCart } from './cart';
import type { PosItem, PosMenu, PosOption } from './model';

/**
 * Till helpers that aren't money (pos-redesign-brief §3–§5, §8): the open
 * sale's persistence, tile density, which items can expand in place, the
 * readable part of an order number, and keypad entry in minor units.
 */

// ── The open sale (POS-FR-14) ───────────────────────────────────────────

/** A stored cart is only trusted when it has the expected shape. */
function isCart(v: unknown): v is PosCart {
  if (!v || typeof v !== 'object') return false;
  const c = v as Record<string, unknown>;
  return Array.isArray(c.lines) && typeof c.orderType === 'string';
}

export function readOpenCart(
  areas: StorageAreas,
  userId: string,
  businessId: string,
): PosCart | null {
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
  if (
    cart.lines.length === 0 &&
    !cart.attempt &&
    !cart.customerId &&
    !cart.tableId &&
    !cart.discount &&
    !cart.couponCode
  ) {
    removeStored(areas, def, userId);
  } else {
    writeStored(areas, def, cart, userId);
  }
}

// ── The till's order type on this device (QA P1-8) ─────────────────────

/**
 * The order type a new sale starts as on this till: what was last picked on
 * this device, else the business default, else the first type on offer. A
 * type the till can't take (tables switched off) is skipped.
 */
export function startingOrderType(
  offered: readonly OrderType[],
  deviceChoice: OrderType | null,
  businessDefault: OrderType | null | undefined,
): OrderType {
  if (deviceChoice && offered.includes(deviceChoice)) return deviceChoice;
  if (businessDefault && offered.includes(businessDefault)) return businessDefault;
  return offered[0] ?? 'takeaway';
}

export function readDeviceOrderType(areas: StorageAreas, businessId: string): OrderType | null {
  const v = readStored<unknown>(areas, businessScoped(STORAGE_KEYS.posOrderType, businessId));
  return v === 'dine_in' || v === 'takeaway' ? v : null;
}

export function writeDeviceOrderType(
  areas: StorageAreas,
  businessId: string,
  orderType: OrderType,
): void {
  if (orderType !== 'dine_in' && orderType !== 'takeaway') return;
  writeStored(areas, businessScoped(STORAGE_KEYS.posOrderType, businessId), orderType);
}

// ── Held sales (QA P2-2) ────────────────────────────────────────────────

/** A sale parked on this till: the cart as it was, a label, when. */
export interface ParkedSale {
  readonly id: string;
  /** What the cashier typed ("Blue shirt"), else empty. */
  readonly label: string;
  readonly heldAt: number;
  readonly cart: PosCart;
}

/** At most this many held sales per till and business. */
export const MAX_PARKED_SALES = 20;

function isParked(v: unknown): v is ParkedSale {
  if (!v || typeof v !== 'object') return false;
  const p = v as Record<string, unknown>;
  return typeof p.id === 'string' && typeof p.heldAt === 'number' && isCart(p.cart);
}

export function readParkedSales(
  areas: StorageAreas,
  userId: string,
  businessId: string,
): ParkedSale[] {
  const v = readStored<unknown>(areas, businessScoped(STORAGE_KEYS.posParked, businessId), userId);
  return Array.isArray(v) ? v.filter(isParked) : [];
}

function writeParkedSales(
  areas: StorageAreas,
  userId: string,
  businessId: string,
  list: readonly ParkedSale[],
): void {
  const def = businessScoped(STORAGE_KEYS.posParked, businessId);
  if (list.length === 0) removeStored(areas, def, userId);
  else writeStored(areas, def, list, userId);
}

/**
 * Hold the open sale: only a cart with lines, no create attempt in flight
 * and not a later round of an open order (that order is already on the
 * server; it is in Open orders). Newest first; refused past the cap.
 */
export function parkSale(
  areas: StorageAreas,
  userId: string,
  businessId: string,
  cart: PosCart,
  opts: { id: string; label?: string; now?: number },
): { ok: true; list: ParkedSale[] } | { ok: false; reason: 'empty' | 'locked' | 'round' | 'full' } {
  if (cart.lines.length === 0) return { ok: false, reason: 'empty' };
  if (cart.attempt) return { ok: false, reason: 'locked' };
  if (cart.appendTo) return { ok: false, reason: 'round' };
  const list = readParkedSales(areas, userId, businessId);
  if (list.length >= MAX_PARKED_SALES) return { ok: false, reason: 'full' };
  const next: ParkedSale[] = [
    {
      id: opts.id,
      label: (opts.label ?? '').trim().slice(0, 40),
      heldAt: opts.now ?? Date.now(),
      cart: { ...cart, attempt: null },
    },
    ...list,
  ];
  writeParkedSales(areas, userId, businessId, next);
  return { ok: true, list: next };
}

/** Take a held sale off the list (to recall it, or to discard it). */
export function unparkSale(
  areas: StorageAreas,
  userId: string,
  businessId: string,
  id: string,
): { sale: ParkedSale | null; list: ParkedSale[] } {
  const list = readParkedSales(areas, userId, businessId);
  const sale = list.find((p) => p.id === id) ?? null;
  const rest = list.filter((p) => p.id !== id);
  if (sale) writeParkedSales(areas, userId, businessId, rest);
  return { sale, list: rest };
}

// ── Tile density (brief §5.2) ───────────────────────────────────────────

export type TileDensity = 'photo' | 'compact';
export type TileDensitySetting = 'auto' | TileDensity;

/** Share of active, available items that have a photo (0–1). */
export function photoShare(menu: PosMenu): number {
  const active = new Set(menu.categories.filter((c) => c.isActive).map((c) => c.id));
  const items = menu.items.filter((i) => i.isAvailable && active.has(i.categoryId));
  if (items.length === 0) return 0;
  return items.filter((i) => !!i.image).length / items.length;
}

/** Photo tiles when at least half the menu has photos, unless this device says otherwise. */
export function tileDensity(menu: PosMenu, setting: TileDensitySetting): TileDensity {
  if (setting !== 'auto') return setting;
  return photoShare(menu) >= 0.5 ? 'photo' : 'compact';
}

export function readTileDensity(areas: StorageAreas): TileDensitySetting {
  const v = readStored<unknown>(areas, STORAGE_KEYS.posTileDensity);
  return v === 'photo' || v === 'compact' ? v : 'auto';
}

export function writeTileDensity(areas: StorageAreas, setting: TileDensitySetting): void {
  if (setting === 'auto') removeStored(areas, STORAGE_KEYS.posTileDensity);
  else writeStored(areas, STORAGE_KEYS.posTileDensity, setting);
}

export function readPrintKotOnCreate(areas: StorageAreas): boolean {
  return readStored<unknown>(areas, STORAGE_KEYS.posPrintKotOnCreate) === true;
}

export function writePrintKotOnCreate(areas: StorageAreas, on: boolean): void {
  if (on) writeStored(areas, STORAGE_KEYS.posPrintKotOnCreate, true);
  else removeStored(areas, STORAGE_KEYS.posPrintKotOnCreate);
}

// ── Expanding tiles (brief §5.3) ────────────────────────────────────────

/** One single-pick choice shown on an expanding tile. */
export interface InlineGroup {
  /** `size`, `spice`, or `group:<id>`. */
  readonly key: string;
  readonly label: string;
  readonly options: readonly PosOption[];
  readonly required: boolean;
}

const short = (o: PosOption) => o.name.trim().length <= 4;

/**
 * The single-pick groups of an item that can be chosen on the tile itself:
 * at most 3 groups, each single-pick with at most 4 options whose labels
 * are at most 4 characters (S / M / L, Hot / Iced). Add-ons, removals and
 * multi-pick groups need the full panel. `null` when the item isn't simple.
 */
export function inlineGroups(item: PosItem): InlineGroup[] | null {
  if (item.addOns.length > 0 || item.removals.length > 0) return null;
  const groups: InlineGroup[] = [];
  if (item.sizes.length > 0) {
    groups.push({ key: 'size', label: 'Size', options: item.sizes, required: true });
  }
  if (item.spiceLevels.length > 0) {
    groups.push({ key: 'spice', label: 'Spice', options: item.spiceLevels, required: false });
  }
  for (const g of item.groups) {
    if (g.max !== 1) return null;
    groups.push({ key: `group:${g.id}`, label: g.name, options: g.options, required: g.min > 0 });
  }
  if (groups.length === 0 || groups.length > 3) return null;
  for (const g of groups) {
    if (g.options.length > 4 || !g.options.every(short)) return null;
  }
  return groups;
}

// ── Order numbers (brief §9) ────────────────────────────────────────────

/**
 * The part of an order number someone can read out ("ORD-MUX6YM3N-C2D4" →
 * "C2D4"). The fallback for orders created before the daily number.
 */
export function shortOrderNumber(orderNumber: string): string {
  const parts = orderNumber.split('-').filter(Boolean);
  return parts.at(-1) ?? orderNumber;
}

/** A positive integer `dailyNumber` from the API, else null. */
export function dailyOf(v: unknown): number | null {
  const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() ? Number(v) : NaN;
  return Number.isInteger(n) && n > 0 ? n : null;
}

/**
 * The number staff and customers call out (BE-ORD-11 / BE-POS-09): the day's
 * short number ("27"), or for older orders the last part of the order number.
 */
export function callNumber(o: { orderNumber: string; dailyNumber?: number | null }): string {
  return orderCallNumber(o.orderNumber, o.dailyNumber);
}

// ── Keypad entry (brief §8) ─────────────────────────────────────────────

export type KeypadKey =
  '0' | '1' | '2' | '3' | '4' | '5' | '6' | '7' | '8' | '9' | '00' | 'back' | 'clear';

/**
 * Cash-register entry in minor units: each digit shifts in from the right
 * (5, 0, 0 → ₹5.00), `00` appends two zeros (so 5, 00, 00 → ₹500.00), back
 * drops the last digit. Never above `max` minor units.
 */
export function keypadEntry(current: bigint, key: KeypadKey, max: bigint): bigint {
  if (key === 'clear') return 0n;
  if (key === 'back') return current / 10n;
  const next = key === '00' ? current * 100n : current * 10n + BigInt(key);
  return next > max ? current : next;
}

// ── Category glyphs (brief §2, until the API has a tab icon field) ──────

/**
 * CQ-20 (CE-15): the one name → glyph table for a category, shared by the
 * till's tabs and the guest menu's chips (the guest page had its own, which
 * drew "Hot drinks" as a bottle). First match wins.
 */
const GLYPHS: readonly [RegExp, string][] = [
  [/chai|tea\b/i, 'tea'],
  [
    /drink|beverage|coffee|espresso|latte|cappuccino|juice|soda|shake|lassi|mocktail|cold|hot/i,
    'cup',
  ],
  [/dessert|sweet|cake|ice ?cream|bakery|mithai/i, 'dessert'],
  [/water|bottle|bar|beer|wine|cocktail/i, 'bottle'],
  [/salad|greens?\b/i, 'leaf'],
];

/** A default Solar glyph name for a menu category (till tab, guest chip), from its name. */
export function categoryGlyph(name: string): string {
  return GLYPHS.find(([re]) => re.test(name))?.[1] ?? 'dish';
}
