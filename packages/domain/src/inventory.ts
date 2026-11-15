/**
 * Inventory vocabulary shared by the API and the web app (PRD 09 as widened
 * by inventory-brief D1): unit families and conversion factors, ingredient
 * kinds, ledger movement kinds, reason codes, stock states, the per-business
 * `settings.inventory` shape and its defaults, and the tolerance defaults.
 *
 * Quantities are stored in a **base unit** per family (g, ml, pc) as
 * `Decimal(14,3)`. Factors here are exact decimal strings so the API can feed
 * them straight to `Prisma.Decimal` without a float round-trip.
 */

import { canSeeRevenue, getRoleRank, isOwnerRole, USER_ROLES } from './roles';
import { findIndianState, GSTIN_PATTERN } from './onboarding';
import { KITCHEN_BUSINESS_TYPES, type BusinessType } from './business-types';
import { INVENTORY_CATEGORIES, type InventoryCategory } from './statuses';
import type { Vertical } from './verticals';
import {
  TRANSFER_INVOICE_VALUATIONS,
  type TransferInvoiceValuation,
} from './stock-transfers';

// ── Units ──────────────────────────────────────────────────────────────

export const BASE_UNITS = ['g', 'ml', 'pc'] as const;
export type BaseUnit = (typeof BASE_UNITS)[number];

/** What a base unit measures, in words. */
export const UNIT_FAMILY_LABELS: Readonly<Record<BaseUnit, string>> = {
  g: 'Weight',
  ml: 'Volume',
  pc: 'Count',
};

export interface StandardUnit {
  readonly base: BaseUnit;
  /** Base units in one of this unit, as an exact decimal string. */
  readonly factor: string;
  /** Short label for display (`kg`, `L`, `pc`). */
  readonly label: string;
}

/**
 * Built-in units. The legacy pack units (box, pack, bottle, can, bag) count as
 * one piece each, which is what the old stock numbers meant; an item that
 * really holds 24 per case gets a custom unit (`inventory_item_units`).
 */
export const STANDARD_UNITS: Readonly<Record<string, StandardUnit>> = {
  kg: { base: 'g', factor: '1000', label: 'kg' },
  g: { base: 'g', factor: '1', label: 'g' },
  mg: { base: 'g', factor: '0.001', label: 'mg' },
  l: { base: 'ml', factor: '1000', label: 'L' },
  ml: { base: 'ml', factor: '1', label: 'ml' },
  pc: { base: 'pc', factor: '1', label: 'pc' },
  piece: { base: 'pc', factor: '1', label: 'pc' },
  dozen: { base: 'pc', factor: '12', label: 'dozen' },
  box: { base: 'pc', factor: '1', label: 'box' },
  pack: { base: 'pc', factor: '1', label: 'pack' },
  bottle: { base: 'pc', factor: '1', label: 'bottle' },
  can: { base: 'pc', factor: '1', label: 'can' },
  bag: { base: 'pc', factor: '1', label: 'bag' },
};

/** Display units offered per family on the item form, largest first. */
export const DISPLAY_UNITS_BY_BASE: Readonly<Record<BaseUnit, readonly string[]>> = {
  g: ['kg', 'g'],
  ml: ['l', 'ml'],
  pc: ['piece', 'dozen', 'box', 'pack', 'bottle', 'can', 'bag'],
};

/** The base unit a standard unit belongs to, or null for an unknown unit. */
export function baseUnitOf(unit: string): BaseUnit | null {
  return STANDARD_UNITS[unit.toLowerCase()]?.base ?? null;
}

/** Max length of a custom unit name ("Bag", "Case", "Cup"). */
export const CUSTOM_UNIT_NAME_MAX = 30;

// ── Kinds ──────────────────────────────────────────────────────────────

export const INVENTORY_KINDS = ['raw', 'prep', 'retail', 'supply'] as const;
export type InventoryKind = (typeof INVENTORY_KINDS)[number];

export const INVENTORY_KIND_LABELS: Readonly<
  Record<InventoryKind, { label: string; help: string }>
> = {
  raw: { label: 'Raw', help: 'Bought and used in recipes: flour, paneer, onion.' },
  prep: { label: 'Prep', help: 'Made in the kitchen and used in dishes: gravy, dough.' },
  retail: { label: 'Retail', help: 'Sold as it is: bottled water, a shampoo.' },
  supply: { label: 'Supply', help: 'Used up but never sold: napkins, gloves.' },
};

// ── Ledger ─────────────────────────────────────────────────────────────

/** `stock_transactions.kind`: every movement in the stock ledger. */
export const STOCK_MOVEMENT_KINDS = [
  'sale',
  'sale_reversal',
  'waste',
  'receive',
  'add',
  'remove',
  'adjust',
  'count_variance',
  'production_in',
  'production_out',
  'return_restock',
  // Reserved by RX-01 (retail-erp-plan §6). Lane S: a branch transfer leaves
  // the source at its WAC and arrives at the destination (RX-09). Lane A:
  // return to vendor at the bill's unit cost (RX-06).
  'transfer_out',
  'transfer_in',
  'purchase_return',
  // RX-05: a purchase bill's price differs from the receipt's cost while the
  // goods are still on hand: the stock value (and so the weighted average)
  // moves by that amount. Quantity 0; `value` = the ₹ moved.
  'revalue',
] as const;
export type StockMovementKind = (typeof STOCK_MOVEMENT_KINDS)[number];

/** The movements a person posts by hand (`POST …/inventory/:id/movements`). */
export const MANUAL_MOVEMENT_KINDS = ['add', 'waste', 'remove', 'adjust'] as const;
export type ManualMovementKind = (typeof MANUAL_MOVEMENT_KINDS)[number];

/** `stock_transactions.source_type`. */
export const STOCK_SOURCE_TYPES = [
  'order_line',
  'po_receipt_line',
  'count_line',
  'production',
  'manual',
  // Reserved by RX-01: transfer lines (lane S, RX-09), purchase return lines
  // (lane A, RX-06), opening stock from a bulk import (lane C, RX-16).
  'transfer_line',
  'purchase_return_line',
  'import',
  // RX-05: a purchase bill line's revaluation.
  'purchase_bill_line',
] as const;
export type StockSourceType = (typeof STOCK_SOURCE_TYPES)[number];

/** Why stock was thrown away. `other` needs a note. */
export const WASTE_REASONS = [
  'expired',
  'spoiled',
  'spilled',
  'burnt_remade',
  'over_produced',
  'staff_meal',
  'tasting',
  'other',
] as const;
export type WasteReason = (typeof WASTE_REASONS)[number];

/** Why stock was removed or set by hand. `other` needs a note. */
export const ADJUST_REASONS = [
  'count_correction',
  'damaged',
  'returned_to_supplier',
  'found',
  'data_error',
  'theft_suspected',
  'other',
] as const;
export type AdjustReason = (typeof ADJUST_REASONS)[number];

/** Reason codes the system writes (never offered in a picker). */
export const SYSTEM_REASONS = ['void_after_prep'] as const;

export const STOCK_REASON_LABELS: Readonly<Record<string, string>> = {
  expired: 'Expired',
  spoiled: 'Spoiled',
  spilled: 'Spilled or dropped',
  burnt_remade: 'Burnt / remade',
  over_produced: 'Over-produced',
  staff_meal: 'Staff meal',
  tasting: 'Tasting / sampling',
  count_correction: 'Count correction',
  damaged: 'Damaged',
  returned_to_supplier: 'Returned to supplier',
  found: 'Found more',
  data_error: 'Entered wrongly before',
  theft_suspected: 'Theft suspected',
  void_after_prep: 'Void after prep',
  not_logged_waste: 'Not logged as waste',
  spillage: 'Spillage',
  over_portioning: 'Over-portioning',
  recipe_wrong: 'Recipe wrong',
  receiving_error: 'Receiving error',
  wrong_unit: 'Wrong unit',
  other: 'Other',
};

/** Words for each ledger kind on the movements list. */
export const STOCK_MOVEMENT_LABELS: Readonly<Record<StockMovementKind, string>> = {
  sale: 'Sale',
  sale_reversal: 'Returned',
  waste: 'Waste',
  receive: 'Received',
  add: 'Added',
  remove: 'Removed',
  adjust: 'Adjust',
  count_variance: 'Count',
  production_in: 'Produced',
  production_out: 'Used in prep',
  return_restock: 'Refund restock',
  transfer_out: 'Sent to branch',
  transfer_in: 'Received from branch',
  purchase_return: 'Returned to supplier',
  revalue: 'Bill price adjustment',
};

// ── States ─────────────────────────────────────────────────────────────

/**
 * Stock status of an ingredient, as shown (word beside the colour):
 * `count_needed` is negative on hand (sales used more than the last count).
 */
export const STOCK_STATUSES = ['in_stock', 'low_stock', 'out_of_stock', 'count_needed'] as const;
export type StockStatus = (typeof STOCK_STATUSES)[number];

export const STOCK_STATUS_LABELS: Readonly<Record<StockStatus, string>> = {
  in_stock: 'In stock',
  low_stock: 'Low',
  out_of_stock: 'Out',
  count_needed: 'Count needed',
};

/** Availability of a dish (or option) from its recipe: `catalog_stock_state.state`. */
export const CATALOG_STOCK_STATES = ['ok', 'low', 'out'] as const;
export type CatalogStockState = (typeof CATALOG_STOCK_STATES)[number];

// ── Settings (`Restaurant.settings.inventory`) ─────────────────────────

export const POS_AVAILABILITY_MODES = ['warn', 'off'] as const;
export type PosAvailabilityMode = (typeof POS_AVAILABILITY_MODES)[number];
export const CUSTOMER_AVAILABILITY_MODES = ['block', 'warn', 'off'] as const;
export type CustomerAvailabilityMode = (typeof CUSTOMER_AVAILABILITY_MODES)[number];

/** Channels whose stock-based availability is set separately. */
export const AVAILABILITY_CHANNELS = ['pos', 'qr', 'online'] as const;
export type AvailabilityChannel = (typeof AVAILABILITY_CHANNELS)[number];

export interface InventorySettings {
  /** Sales consume their recipes (off = "stock book" mode). */
  deductFromSales: boolean;
  /** Stock-based availability per channel (D5). */
  availability: {
    pos: PosAvailabilityMode;
    qr: CustomerAvailabilityMode;
    online: CustomerAvailabilityMode;
  };
  /** A dish with this many portions left or fewer shows "low". */
  lowPortionThreshold: number;
  /** Food cost above this % of price is called out as "High". */
  foodCostTargetPct: number;
  /**
   * Out-of-band count lines need a reason and a MGR+ to post them, and a
   * manager can't approve a count where they alone entered every out-of-band
   * line (D13). Off: any MGR+ posts (a reason is still required).
   */
  requireApprovalOutsideTolerance: boolean;
  /** STAFF enter counts without seeing the expected number (D13). */
  blindCountsForStaff: boolean;
  /**
   * Receiving tolerance (D14). On: a line received within ±
   * {@link receivingTolerancePct} of what was ordered closes itself, and an
   * over-delivery above {@link receivingOverMaxPct} is refused. Off: a line
   * closes only when the full quantity arrives or someone closes it short,
   * and over-deliveries have no cap (they still need a reason).
   */
  receivingToleranceEnforced: boolean;
  /** ± % of the ordered quantity that closes a weighed line (count items: exact). */
  receivingTolerancePct: number;
  /** Most a line may be over-delivered, % of the ordered quantity (with a reason). */
  receivingOverMaxPct: number;
  /** ± % of planned yield a prep batch may land without a note (§5.8). */
  prepYieldTolerancePct: number;
  /** Variance above this % of net sales reads "Above target" (§5.5). */
  varianceTargetPct: number;
  /** Owners are told when a posted count's |Σ variance| reaches this (₹). */
  ownerNotifyValue: number;
  /**
   * RX-03: a purchase order whose total (with GST) is above this needs an
   * owner's approval before it goes to the supplier, when a non-owner sends
   * it. 0 = off.
   */
  poApprovalThreshold: number;
  /**
   * RX-04: on a purchase order an owner approved (above
   * {@link poApprovalThreshold}), a receipt may bill each line at most this %
   * above the approved price. Above it only an owner can accept the price,
   * with a note (`costOverride`). 0–100.
   */
  receiptCostTolerancePct: number;
  /**
   * RX-05 3-way match: a bill line may bill at most this % (of the receipt
   * line's quantity) more than the receipt left unbilled before the bill is
   * held. 0–20.
   */
  billQtyTolerancePct: number;
  /**
   * RX-05 3-way match: a bill line's price may differ from the PO price (or the
   * GRN price for a direct receipt), and billed charges from the receipt's, by
   * at most this % either way before the bill is held. 0–100.
   */
  billPriceTolerancePct: number;
  /**
   * RX-12: a count whose gross variance value (Σ |line value| at the
   * weighted average cost) is above this can be posted only by an owner. 0 =
   * off. Gross, so a shortage can't hide behind a surplus of something else.
   */
  countApprovalThreshold: number;
  /**
   * RX-11: the value an inter-GSTIN transfer invoice is raised at: the
   * source's weighted average cost (default), or cost + 10 %. Owner only.
   */
  transferInvoiceValuation: TransferInvoiceValuation;
  /**
   * Per-business tolerance bands by group (§9.2). A group left out uses
   * {@link TOLERANCE_DEFAULTS}; an item's own override wins over both.
   */
  tolerances: Partial<Record<ToleranceGroup, ToleranceSetting>>;
}

/** A tolerance band as stored in settings: % of usage and an absolute floor. */
export interface ToleranceSetting {
  /** % of theoretical usage since the last count, 0–50. */
  pct: number;
  /** Absolute band in the item's base unit (g, ml, pc), 0–100000. */
  absBase: number;
}

export const DEFAULT_INVENTORY_SETTINGS: InventorySettings = {
  deductFromSales: true,
  availability: { pos: 'warn', qr: 'block', online: 'block' },
  lowPortionThreshold: 5,
  foodCostTargetPct: 35,
  requireApprovalOutsideTolerance: true,
  blindCountsForStaff: true,
  receivingToleranceEnforced: true,
  receivingTolerancePct: 2,
  receivingOverMaxPct: 10,
  prepYieldTolerancePct: 5,
  varianceTargetPct: 3,
  ownerNotifyValue: 2000,
  poApprovalThreshold: 0,
  receiptCostTolerancePct: 2,
  billQtyTolerancePct: 0,
  billPriceTolerancePct: 2,
  countApprovalThreshold: 0,
  transferInvoiceValuation: 'wac',
  tolerances: {},
};

/** Merge a stored (possibly partial or malformed) blob over the defaults. */
export function inventorySettingsOf(settings: unknown): InventorySettings {
  const raw = (settings as { inventory?: unknown } | null | undefined)?.inventory;
  const s = (raw && typeof raw === 'object' ? raw : {}) as Partial<InventorySettings>;
  const a = (s.availability && typeof s.availability === 'object'
    ? s.availability
    : {}) as Partial<InventorySettings['availability']>;
  const pick = <T extends string>(v: unknown, allowed: readonly T[], d: T): T =>
    typeof v === 'string' && (allowed as readonly string[]).includes(v) ? (v as T) : d;
  const bool = (v: unknown, d: boolean) => (typeof v === 'boolean' ? v : d);
  const num = (v: unknown, d: number, min: number, max: number) =>
    typeof v === 'number' && Number.isFinite(v) && v >= min && v <= max ? v : d;
  const d = DEFAULT_INVENTORY_SETTINGS;
  return {
    deductFromSales: bool(s.deductFromSales, d.deductFromSales),
    availability: {
      pos: pick(a.pos, POS_AVAILABILITY_MODES, d.availability.pos),
      qr: pick(a.qr, CUSTOMER_AVAILABILITY_MODES, d.availability.qr),
      online: pick(a.online, CUSTOMER_AVAILABILITY_MODES, d.availability.online),
    },
    lowPortionThreshold: num(s.lowPortionThreshold, d.lowPortionThreshold, 0, 1000),
    foodCostTargetPct: num(s.foodCostTargetPct, d.foodCostTargetPct, 1, 100),
    requireApprovalOutsideTolerance: bool(
      s.requireApprovalOutsideTolerance,
      d.requireApprovalOutsideTolerance,
    ),
    blindCountsForStaff: bool(s.blindCountsForStaff, d.blindCountsForStaff),
    receivingToleranceEnforced: bool(s.receivingToleranceEnforced, d.receivingToleranceEnforced),
    receivingTolerancePct: num(s.receivingTolerancePct, d.receivingTolerancePct, 0, 20),
    receivingOverMaxPct: num(s.receivingOverMaxPct, d.receivingOverMaxPct, 0, 100),
    prepYieldTolerancePct: num(s.prepYieldTolerancePct, d.prepYieldTolerancePct, 0, 50),
    varianceTargetPct: num(s.varianceTargetPct, d.varianceTargetPct, 0.1, 100),
    ownerNotifyValue: num(s.ownerNotifyValue, d.ownerNotifyValue, 0, 10_000_000),
    poApprovalThreshold: num(s.poApprovalThreshold, d.poApprovalThreshold, 0, 1_000_000_000),
    receiptCostTolerancePct: num(s.receiptCostTolerancePct, d.receiptCostTolerancePct, 0, 100),
    billQtyTolerancePct: num(s.billQtyTolerancePct, d.billQtyTolerancePct, 0, 20),
    billPriceTolerancePct: num(s.billPriceTolerancePct, d.billPriceTolerancePct, 0, 100),
    countApprovalThreshold: num(
      s.countApprovalThreshold,
      d.countApprovalThreshold,
      0,
      1_000_000_000,
    ),
    transferInvoiceValuation: pick(
      s.transferInvoiceValuation,
      TRANSFER_INVOICE_VALUATIONS,
      d.transferInvoiceValuation,
    ),
    tolerances: tolerancesOf(s.tolerances),
  };
}

/** Keep only well-formed tolerance groups from a stored blob. */
function tolerancesOf(raw: unknown): InventorySettings['tolerances'] {
  if (!raw || typeof raw !== 'object') return {};
  const out: InventorySettings['tolerances'] = {};
  for (const g of TOLERANCE_GROUPS) {
    const v = (raw as Record<string, unknown>)[g] as Partial<ToleranceSetting> | undefined;
    if (!v || typeof v !== 'object') continue;
    const ok = (n: unknown, max: number) =>
      typeof n === 'number' && Number.isFinite(n) && n >= 0 && n <= max;
    if (ok(v.pct, TOLERANCE_PCT_MAX) && ok(v.absBase, TOLERANCE_ABS_MAX)) {
      out[g] = { pct: v.pct as number, absBase: v.absBase as number };
    }
  }
  return out;
}

// ── Tolerance (brief §9.1–9.2, D11–D12) ─────────────────────────────

export interface ToleranceDefault {
  /** % of theoretical usage since the last count. */
  readonly pct: string;
  /** Absolute band in the item's base unit. */
  readonly absBase: string;
}

/**
 * The groups a band is set for: every stock category, plus `prep` (kitchen-
 * made items) and `count_items` (anything counted in pieces), which win over
 * the category because a can of Coke is counted, not weighed.
 */
export const TOLERANCE_GROUPS = [
  'vegetables',
  'fruits',
  'meat',
  'seafood',
  'dairy',
  'raw_materials',
  'spices',
  'condiments',
  'beverages',
  'prep',
  'count_items',
  'packaging',
  'cleaning',
  'equipment',
  'retail',
  'professional',
  'consumables',
  'other',
] as const;
export type ToleranceGroup = (typeof TOLERANCE_GROUPS)[number];

export const TOLERANCE_PCT_MAX = 50;
export const TOLERANCE_ABS_MAX = 100_000;

/** The §9.2 table. */
export const TOLERANCE_DEFAULTS: Readonly<Record<ToleranceGroup, ToleranceDefault>> = {
  vegetables: { pct: '3', absBase: '50' },
  fruits: { pct: '3', absBase: '50' },
  meat: { pct: '2', absBase: '50' },
  seafood: { pct: '2', absBase: '50' },
  dairy: { pct: '2', absBase: '50' },
  raw_materials: { pct: '2', absBase: '100' },
  spices: { pct: '5', absBase: '10' },
  condiments: { pct: '5', absBase: '10' },
  beverages: { pct: '2', absBase: '50' },
  prep: { pct: '3', absBase: '100' },
  count_items: { pct: '0', absBase: '0' },
  packaging: { pct: '0', absBase: '0' },
  cleaning: { pct: '0', absBase: '0' },
  equipment: { pct: '0', absBase: '0' },
  retail: { pct: '0', absBase: '0' },
  professional: { pct: '3', absBase: '50' },
  consumables: { pct: '0', absBase: '0' },
  other: { pct: '3', absBase: '50' },
};

/** Settings-screen words for each group. */
export const TOLERANCE_GROUP_LABELS: Readonly<Record<ToleranceGroup, string>> = {
  vegetables: 'Vegetables',
  fruits: 'Fruits',
  meat: 'Meat',
  seafood: 'Seafood',
  dairy: 'Dairy',
  raw_materials: 'Raw materials',
  spices: 'Spices',
  condiments: 'Condiments',
  beverages: 'Beverages (poured)',
  prep: 'Prep items',
  count_items: 'Counted in pieces',
  packaging: 'Packaging',
  cleaning: 'Cleaning',
  equipment: 'Equipment',
  retail: 'Retail',
  professional: 'Professional use',
  consumables: 'Consumables',
  other: 'Other',
};

/**
 * CQ-17b: the stock and supplier categories a business's vertical offers,
 * in picker order. A café is never asked about garments and a clothing shop
 * never about seafood. `keep` adds back any value already saved (a supplier
 * tagged before the type changed), so a picker never drops a saved choice.
 */
const CATEGORIES_BY_VERTICAL: Readonly<Record<Vertical, readonly InventoryCategory[]>> = {
  restaurant: [
    'raw_materials',
    'vegetables',
    'fruits',
    'dairy',
    'meat',
    'seafood',
    'spices',
    'condiments',
    'beverages',
    'packaging',
    'cleaning',
    'equipment',
    'other',
  ],
  services: ['retail', 'professional', 'consumables', 'packaging', 'cleaning', 'equipment', 'other'],
  retail: ['retail', 'garments', 'fabric', 'accessories', 'packaging', 'cleaning', 'equipment', 'other'],
  default: INVENTORY_CATEGORIES,
};

export function inventoryCategoriesFor(
  vertical: Vertical,
  keep: readonly string[] = [],
): InventoryCategory[] {
  const own = CATEGORIES_BY_VERTICAL[vertical] ?? INVENTORY_CATEGORIES;
  const kept = new Set<string>([...own, ...keep]);
  return INVENTORY_CATEGORIES.filter((c) => kept.has(c)).sort(
    (a, b) => rank(own, a) - rank(own, b),
  );
}

/** Position in the vertical's list; kept extras go after it, `other` last. */
function rank(own: readonly InventoryCategory[], c: InventoryCategory): number {
  if (c === 'other') return Number.MAX_SAFE_INTEGER;
  const i = own.indexOf(c);
  return i === -1 ? own.length + INVENTORY_CATEGORIES.indexOf(c) : i;
}

/** The category a new stock item starts in for the vertical. */
export function defaultInventoryCategory(vertical: Vertical): InventoryCategory {
  return inventoryCategoriesFor(vertical)[0] ?? 'other';
}

/** Which group an item's band comes from: pieces, then prep, then category. */
export function toleranceGroupOf(item: {
  category: string;
  baseUnit: string;
  kind?: string | null;
}): ToleranceGroup {
  if (item.baseUnit === 'pc') return 'count_items';
  if (item.kind === 'prep') return 'prep';
  return (TOLERANCE_GROUPS as readonly string[]).includes(item.category)
    ? (item.category as ToleranceGroup)
    : 'other';
}

export interface ResolvedTolerance {
  /** Decimal strings. */
  pct: string;
  absBase: string;
  /** Where it came from, for the review screen. */
  source: 'item' | 'business' | 'default';
  group: ToleranceGroup;
}

/**
 * The band an item is held to: its own override (each field on its own),
 * else the business setting for its group, else the §9.2 default.
 */
export function resolveTolerance(
  item: {
    category: string;
    baseUnit: string;
    kind?: string | null;
    tolerancePct?: string | null;
    toleranceAbsBase?: string | null;
  },
  settings: Pick<InventorySettings, 'tolerances'> | null | undefined,
): ResolvedTolerance {
  const group = toleranceGroupOf(item);
  const biz = settings?.tolerances?.[group];
  const fallback = biz
    ? { pct: String(biz.pct), absBase: String(biz.absBase) }
    : TOLERANCE_DEFAULTS[group];
  const hasPct = item.tolerancePct != null && item.tolerancePct !== '';
  const hasAbs = item.toleranceAbsBase != null && item.toleranceAbsBase !== '';
  return {
    pct: hasPct ? String(item.tolerancePct) : fallback.pct,
    absBase: hasAbs ? String(item.toleranceAbsBase) : fallback.absBase,
    source: hasPct || hasAbs ? 'item' : biz ? 'business' : 'default',
    group,
  };
}

// ── Counts (brief §5.4, §6.5) ──────────────────────────────────────────

export const STOCK_COUNT_TYPES = ['full', 'cycle', 'spot'] as const;
export type StockCountType = (typeof STOCK_COUNT_TYPES)[number];

export const STOCK_COUNT_TYPE_LABELS: Readonly<
  Record<StockCountType, { label: string; help: string }>
> = {
  full: { label: 'Full', help: 'Every stock item.' },
  cycle: { label: 'Cycle', help: 'Some categories, or items not counted lately.' },
  spot: { label: 'Spot', help: 'A few items you pick.' },
};

export const STOCK_COUNT_STATUSES = ['counting', 'submitted', 'posted', 'cancelled'] as const;
export type StockCountStatus = (typeof STOCK_COUNT_STATUSES)[number];

export const STOCK_COUNT_STATUS_LABELS: Readonly<Record<StockCountStatus, string>> = {
  counting: 'Counting',
  submitted: 'Submitted',
  posted: 'Posted',
  cancelled: 'Cancelled',
};

/** Why a counted line is outside its band. `other` needs a note. */
export const COUNT_VARIANCE_REASONS = [
  'not_logged_waste',
  'spillage',
  'over_portioning',
  'recipe_wrong',
  'receiving_error',
  'wrong_unit',
  'theft_suspected',
  // RX-12: the manual adjustment and waste reasons a shop audit needs.
  'damaged',
  'expired',
  'found',
  'data_error',
  'other',
] as const;
export type CountVarianceReason = (typeof COUNT_VARIANCE_REASONS)[number];

export const COUNT_VARIANCE_REASON_LABELS: Readonly<Record<CountVarianceReason, string>> = {
  not_logged_waste: 'Not logged as waste',
  spillage: 'Spillage',
  over_portioning: 'Over-portioning',
  recipe_wrong: 'Recipe wrong',
  receiving_error: 'Receiving error',
  wrong_unit: 'Wrong unit',
  theft_suspected: 'Theft suspected',
  damaged: 'Damaged',
  expired: 'Expired',
  found: 'Found more',
  data_error: 'Entered wrongly before',
  other: 'Other',
};

/** Lines one count may hold. */
export const MAX_COUNT_LINES = 2000;
/** Unit entries one counted line may hold (`2 case + 3.4 kg`). */
export const MAX_COUNT_ENTRY_PARTS = 4;

// ── Scan stock audit (RX-12) ───────────────────────────────────────────

/** A zone label ("Rack A", "Store room"): what part of the shop a scan was in. */
export const STOCK_COUNT_ZONE_MAX = 40;
/** Most units one scan may add or take back (a typed quantity, not a typo). */
export const STOCK_COUNT_SCAN_MAX_QTY = 9999;
/** Catalog styles (products) a cycle count may be scoped to. */
export const MAX_COUNT_STYLES = 200;

/**
 * Tidy a zone label: trimmed, inner whitespace collapsed, capped. Empty =
 * no zone. Zones are labels, not records: two devices typing "Rack A" add up
 * into the same zone.
 */
export function normalizeCountZone(zone: string | null | undefined): string {
  return (zone ?? '').replace(/\s+/g, ' ').trim().slice(0, STOCK_COUNT_ZONE_MAX);
}

// ── Who may do what (inventory-brief §3) ───────────────────────────────

/**
 * Costs, values and food cost (D19): OWN/FO/MGR/ACCT (and SA). STAFF see
 * quantities only; the API leaves cost fields out of their responses.
 */
export function canSeeStockCost(role: string | null | undefined): boolean {
  return canSeeRevenue(role);
}

/** Which manual movements a role may post. ACCOUNTANT posts none. */
export function allowedManualMovements(
  role: string | null | undefined,
): readonly ManualMovementKind[] {
  if (!role || role === USER_ROLES.ACCOUNTANT) return [];
  if (getRoleRank(role) >= getRoleRank(USER_ROLES.MANAGER)) {
    return MANUAL_MOVEMENT_KINDS;
  }
  if (role === USER_ROLES.STAFF) return ['add', 'waste'];
  return [];
}

/** Create/edit items and recipes: MANAGER and above. */
export function canManageInventory(role: string | null | undefined): boolean {
  return !!role && role !== USER_ROLES.ACCOUNTANT && getRoleRank(role) >= getRoleRank(USER_ROLES.MANAGER);
}

// ── Recipes ────────────────────────────────────────────────────────────

/** How an option's recipe combines with the item's base recipe (D7). */
export const RECIPE_MODES = ['base', 'scale', 'add', 'replace'] as const;
export type RecipeMode = (typeof RECIPE_MODES)[number];

/** Nested combo/prep depth the consumption walk follows. */
export const MAX_RECIPE_DEPTH = 3;

/** Lines per recipe the editor accepts. */
export const MAX_RECIPE_LINES = 60;

// ── Counts and variance: who may do what (§3, D13, D19) ────────────────

/** Start or cancel a count: MANAGER and above. */
export function canStartCount(role: string | null | undefined): boolean {
  return canManageInventory(role);
}

/** Enter count lines and submit: STAFF and above (not ACCOUNTANT). */
export function canEnterCount(role: string | null | undefined): boolean {
  return canStartCount(role) || role === USER_ROLES.STAFF;
}

/** Post a count (approve its variances): MANAGER and above. */
export function canPostCount(role: string | null | undefined): boolean {
  return canManageInventory(role);
}

/**
 * RX-12: post a count above `countApprovalThreshold` (gross variance value):
 * an owner (or franchise owner / super admin). A manager posts below it.
 */
export function canPostCountAboveThreshold(role: string | null | undefined): boolean {
  return !!role && isOwnerRole(role);
}

/** The variance report and wastage ₹: OWN/FO/MGR/ACCT. */
export function canReadVariance(role: string | null | undefined): boolean {
  return canSeeStockCost(role);
}

// ── Purchasing (inventory-brief §5.7, PRD 09 §5.2–5.3, BE-21) ──────────

export const SUPPLIER_STATUSES = ['active', 'inactive'] as const;
export type SupplierStatus = (typeof SUPPLIER_STATUSES)[number];

export const SUPPLIER_LIMITS = {
  name: 100,
  contactPerson: 100,
  phone: 30,
  email: 254,
  address: 500,
  paymentTerms: 100,
  notes: 1000,
  categories: 20,
  // Supplier v2 (RX-02, retail-ERP plan §6 lane A).
  code: 20,
  city: 60,
  bankAccountHolder: 100,
  /** Days of credit the supplier gives (bills fall due this many days after the bill date, RX-05). */
  creditDaysMax: 365,
  /** Largest opening payable, either way (rupees). */
  openingBalanceMax: 1_000_000_000,
} as const;

/** PAN: 5 letters, 4 digits, 1 letter (the 3rd–12th characters of a GSTIN). */
export const PAN_PATTERN = /^[A-Z]{5}[0-9]{4}[A-Z]$/;
/** IFSC: 4 letters (bank), a 0, 6 letters or digits (branch). */
export const IFSC_PATTERN = /^[A-Z]{4}0[A-Z0-9]{6}$/;
/** Indian PIN code: 6 digits, never starting with 0. */
export const PINCODE_PATTERN = /^[1-9][0-9]{5}$/;
/** An Indian bank account number: 9 to 18 digits. */
export const BANK_ACCOUNT_NUMBER_PATTERN = /^[0-9]{9,18}$/;
/** Supplier code: letters, digits, `-`, `_`, `/`, `.` (stored uppercased). */
export const SUPPLIER_CODE_PATTERN = /^[A-Z0-9][A-Z0-9\-_/.]*$/;

/**
 * The state code and PAN a GSTIN carries (RX-02): characters 1–2 are the GST
 * state code, 3–12 the holder's PAN. Null for anything not shaped like a
 * GSTIN; the checksum is the API's regime validator's job.
 */
export function gstinParts(
  gstin: string | null | undefined,
): { stateCode: string; pan: string } | null {
  const v = gstin?.trim().toUpperCase() ?? '';
  if (!GSTIN_PATTERN.test(v)) return null;
  return { stateCode: v.slice(0, 2), pan: v.slice(2, 12) };
}

/** A GST state code we know (`27` → Maharashtra), else false. */
export function isGstStateCode(code: string | null | undefined): boolean {
  return !!code && /^[0-9]{2}$/.test(code) && !!findIndianState(code);
}

/** Normalised supplier code: trimmed, uppercased; empty → null. */
export function supplierCodeKey(code: string | null | undefined): string | null {
  const v = code?.trim().toUpperCase() ?? '';
  return v === '' ? null : v;
}

/** `PurchaseOrder.source`: an auto-reorder draft is a source, not a supplier (Q22). */
export const PURCHASE_ORDER_SOURCES = ['manual', 'auto_reorder'] as const;
export type PurchaseOrderSource = (typeof PURCHASE_ORDER_SOURCES)[number];

export const PURCHASE_ORDER_STATUS_LABELS: Readonly<Record<string, string>> = {
  draft: 'Draft',
  pending_approval: 'Waiting for approval',
  sent: 'Sent',
  partially_received: 'Partly received',
  received: 'Received',
  cancelled: 'Cancelled',
};

/** Lines one purchase order may hold. */
export const MAX_PURCHASE_ORDER_LINES = 200;
/** Notes on a purchase order. */
export const PURCHASE_ORDER_NOTES_MAX = 1000;

/**
 * GST rates a purchase-order line may carry (RX-03), percent: every rate in
 * the GST schedules after 22 Sep 2025 (0, 0.1 % merchant exports, 0.25 %
 * rough stones, 1.5 % / 3 % jewellery and gold, 5, 18, 40) plus the older
 * 12 % and 28 % a supplier may still bill on goods not yet moved, and 6 / 7.5
 * for the concessional entries. The server refuses anything else.
 */
export const PURCHASE_GST_RATES = [0, 0.1, 0.25, 1, 1.5, 3, 5, 6, 7.5, 12, 18, 28, 40] as const;

export function isPurchaseGstRate(rate: number): boolean {
  return (PURCHASE_GST_RATES as readonly number[]).includes(rate);
}

/** An HSN code on a purchase-order line: 4, 6 or 8 digits (Notification 78/2020-CT). */
export const PURCHASE_HSN_PATTERN = /^(\d{4}|\d{6}|\d{8})$/;

/**
 * Approve or reject a purchase order waiting for approval (RX-03): owners
 * only. A MANAGER who sends one above the threshold waits for an owner.
 */
export function canApprovePurchaseOrder(role: string | null | undefined): boolean {
  return !!role && isOwnerRole(role);
}

/**
 * Whether sending a PO of `total` needs an owner's approval (RX-03):
 * the threshold is on (> 0), the total is above it, and the sender is not an
 * owner. No role (an assistant agent) is not an owner: it waits too.
 */
export function purchaseOrderNeedsApproval(
  total: number,
  threshold: number,
  role: string | null | undefined,
): boolean {
  if (!(threshold > 0) || !(total > threshold)) return false;
  return !(role && isOwnerRole(role));
}

/** `PO-0001`: the number a business sees (per-business counter, BE-INV-31). */
export function formatPurchaseOrderNumber(n: number): string {
  return `PO-${String(n).padStart(4, '0')}`;
}

// ── Goods received (RX-04) ─────────────────────────────────────────────

/** `GRN-0001`: a goods receipt's number (per-business counter). */
export function formatGoodsReceiptNumber(n: number): string {
  return `GRN-${String(n).padStart(4, '0')}`;
}

/** A goods receipt against a purchase order, or a direct one without. */
export const GOODS_RECEIPT_KINDS = ['po', 'direct'] as const;
export type GoodsReceiptKind = (typeof GOODS_RECEIPT_KINDS)[number];

/**
 * How freight and other charges on a receipt are spread over its lines
 * before the weighted average learns the cost: by each line's value (the
 * default) or by its quantity in the unit it was received in.
 */
export const LANDED_COST_BASES = ['value', 'qty'] as const;
export type LandedCostBasis = (typeof LANDED_COST_BASES)[number];

/** Freight or other charges on one receipt, ₹ (the column is 14,2). */
export const GOODS_RECEIPT_CHARGE_MAX = 100_000_000;

/** A supplier's invoice number as printed (GST Rule 46: up to 16 characters; some print more). */
export const SUPPLIER_INVOICE_NO_MAX = 40;

/**
 * Accept a receipt price above the owner-approved PO price (RX-04): owners
 * only, with a note. The approval capped the document; this caps the spend.
 */
export function canOverrideReceiptCost(role: string | null | undefined): boolean {
  return !!role && isOwnerRole(role);
}

/**
 * The most a receipt may bill per unit on a line of an owner-approved PO
 * without an owner's override: the approved price plus `tolerancePct`, to
 * 4 dp (the price scale). Numbers for the client preview; the API judges
 * again in Decimal.
 */
export function receiptCostCeiling(poPrice: number, tolerancePct: number): number {
  return Math.round(poPrice * (1 + tolerancePct / 100) * 10_000) / 10_000;
}

// ── Purchase bills (RX-05) ─────────────────────────────────────────────

/** `PB-0001`: a purchase bill's own number (per-business counter). */
export function formatPurchaseBillNumber(n: number): string {
  return `PB-${String(n).padStart(4, '0')}`;
}

/**
 * A purchase bill's state. `held`: the 3-way match found a line outside
 * tolerance; nothing is posted (no stock revaluation, no accounting row) until
 * an owner releases it. `posted`: matched (or released); the price variance
 * and the accounting outbox row are written. `cancelled`: a held bill
 * withdrawn; its receipt quantities are billable again. A posted bill is
 * corrected by a debit note (RX-06), never edited.
 */
export const PURCHASE_BILL_STATUSES = ['held', 'posted', 'cancelled'] as const;
export type PurchaseBillStatus = (typeof PURCHASE_BILL_STATUSES)[number];

/** One bill line's 3-way match verdict (PO ↔ GRN ↔ bill). */
export const PURCHASE_BILL_MATCH_STATUSES = [
  'matched',
  'qty_over',
  'price_over',
  'price_under',
  'qty_and_price',
] as const;
export type PurchaseBillMatchStatus = (typeof PURCHASE_BILL_MATCH_STATUSES)[number];

/** A bill line: goods against a receipt line, or one receipt's freight and other charges. */
export const PURCHASE_BILL_LINE_KINDS = ['goods', 'charges'] as const;
export type PurchaseBillLineKind = (typeof PURCHASE_BILL_LINE_KINDS)[number];

/**
 * Why a line's input tax is not claimed (ITC). The `s17_5_*` codes are the
 * blocked credits of CGST Act s.17(5) as amended to 2025:
 * (a)/(aa)/(ab) motor vehicles, vessels, aircraft and their repair/insurance;
 * (b) food and beverages, outdoor catering, beauty, health, cosmetic and
 * plastic surgery, renting of vehicles, life and health insurance (health),
 * club or fitness memberships and staff travel benefits (club_travel);
 * (c)/(d) works contracts and goods/services for constructing immovable
 * property (other than plant and machinery) on the business's own account;
 * (e) tax paid under the composition scheme (s.10);
 * (fa) CSR spending (s.135 Companies Act);
 * (g) goods or services for personal consumption;
 * (h) goods lost, stolen, destroyed, written off or given as gifts or free
 * samples;
 * (i) tax paid on a demand under s.74/129/130.
 * The last three are s.16 conditions the server applies by itself:
 * `no_supplier_gstin` (s.16(2)(a): no tax invoice from a registered person),
 * `time_barred` (s.16(4): entered after 30 November following the end of the
 * invoice's financial year), `not_on_gst` (the business is not registered),
 * and `no_itc_scheme`: the business pays its own GST on terms that allow no
 * input tax credit (the composition scheme, s.10(4); restaurant service at
 * 5 %, Notification 11/2017-CT(R) item 7(ii), the default for food types:
 * {@link claimsInputTaxCredit}).
 */
export const ITC_BLOCK_REASONS = [
  's17_5_motor_vehicle',
  's17_5_food_beverage',
  's17_5_health_beauty',
  's17_5_club_travel',
  's17_5_works_contract',
  's17_5_construction',
  's17_5_composition',
  's17_5_csr',
  's17_5_personal_use',
  's17_5_lost_gift_sample',
  's17_5_tax_on_demand',
  'other',
  'no_supplier_gstin',
  'time_barred',
  'not_on_gst',
  'no_itc_scheme',
] as const;
export type ItcBlockReason = (typeof ITC_BLOCK_REASONS)[number];

/** The reasons a person picks; the server sets the s.16 ones itself. */
export const ITC_USER_BLOCK_REASONS = [
  's17_5_motor_vehicle',
  's17_5_food_beverage',
  's17_5_health_beauty',
  's17_5_club_travel',
  's17_5_works_contract',
  's17_5_construction',
  's17_5_composition',
  's17_5_csr',
  's17_5_personal_use',
  's17_5_lost_gift_sample',
  's17_5_tax_on_demand',
  'other',
] as const satisfies readonly ItcBlockReason[];
export type ItcUserBlockReason = (typeof ITC_USER_BLOCK_REASONS)[number];

/**
 * Whether the business may claim input tax credit on what it buys, from
 * `settings.tax` and its type. Never on the composition scheme (CGST Act
 * s.10(4)). A food business (`KITCHEN_BUSINESS_TYPES`) charges restaurant
 * service at 5 % on the condition that no ITC is taken (Notification
 * 11/2017-CT(R) item 7(ii)), so it claims none unless the owner says it may
 * (`gstConfig.claimInputTax: true`: a restaurant in specified premises,
 * charging 18 % with ITC). Every other type claims unless told otherwise.
 * Only meaningful on GST; the caller checks registration first.
 */
export function claimsInputTaxCredit(
  tax: unknown,
  businessType: string | null | undefined,
): boolean {
  const t = tax && typeof tax === 'object' ? (tax as Record<string, unknown>) : {};
  const gst =
    t.gstConfig && typeof t.gstConfig === 'object'
      ? (t.gstConfig as Record<string, unknown>)
      : {};
  if (gst.compositionScheme === true) return false;
  if (typeof gst.claimInputTax === 'boolean') return gst.claimInputTax;
  return !KITCHEN_BUSINESS_TYPES.has((businessType ?? '') as BusinessType);
}

/**
 * The last day input tax on an invoice dated `invoiceDate` (`YYYY-MM-DD`) may
 * be claimed (CGST Act s.16(4), as amended by the Finance Act 2022): 30
 * November after the end of its April–March financial year.
 */
export function itcClaimDeadline(invoiceDate: string): string {
  const [y, m] = invoiceDate.split('-').map(Number);
  return `${m >= 4 ? y + 1 : y}-11-30`;
}

/** The April–March financial year an invoice date falls in: `2026-27`. */
export function indianFinancialYearOf(invoiceDate: string): string {
  const [y, m] = invoiceDate.split('-').map(Number);
  const first = m >= 4 ? y : y - 1;
  return `${first}-${String((first + 1) % 100).padStart(2, '0')}`;
}

/**
 * A supplier invoice number as compared for duplicates: trimmed, upper-cased,
 * whitespace dropped. `inv/118` and `INV / 118` are the same invoice.
 */
export function supplierInvoiceKey(invoiceNo: string): string {
  return invoiceNo.trim().toUpperCase().replace(/\s+/g, '');
}

/** Release a held purchase bill (accept the mismatch): owners only, with a note. */
export function canReleasePurchaseBill(role: string | null | undefined): boolean {
  return !!role && isOwnerRole(role);
}

/** Enter or cancel a purchase bill: MANAGER and above (ACCOUNTANT reads). */
export function canEnterPurchaseBill(role: string | null | undefined): boolean {
  return canManageInventory(role);
}

/** A bill's round-off to the supplier's printed total, ₹ either way. */
export const PURCHASE_BILL_ROUND_OFF_MAX = 1;

/** Rows one purchase register export holds (more is a 413, never a cut). */
export const PURCHASE_REGISTER_MAX_ROWS = 20_000;

/** Days one purchase register export may span. */
export const PURCHASE_REGISTER_MAX_DAYS = 400;

/**
 * Whether a billed price is outside the tolerance around the reference price
 * (the PO price, else the GRN price): `over` above `ref × (1 + pct/100)`,
 * `under` below `ref × (1 − pct/100)`. Numbers for the client preview; the API
 * judges again in Decimal.
 */
export function billPriceVerdict(
  price: number,
  ref: number,
  tolerancePct: number,
): 'within' | 'over' | 'under' {
  const band = (ref * tolerancePct) / 100;
  if (price > ref + band + 1e-9) return 'over';
  if (price < ref - band - 1e-9) return 'under';
  return 'within';
}

// ── Purchase returns / debit notes (RX-06) ─────────────────────────────

/**
 * Where a purchase return comes from. `bill`: lines of one posted purchase
 * bill (the debit note quotes its supplier invoice; tax heads and ITC are
 * reversed in proportion). `stock`: goods on hand returned without a bill
 * (no tax invoice was billed, so the debit note carries no GST), valued at
 * the moving average; a reason is required.
 */
export const PURCHASE_RETURN_KINDS = ['bill', 'stock'] as const;
export type PurchaseReturnKind = (typeof PURCHASE_RETURN_KINDS)[number];

/**
 * What a bill line returns. `stock`: good goods on hand (they leave stock).
 * `damaged`: pieces the receipt recorded as damaged (never stocked) that the
 * bill still charged for; nothing leaves stock.
 */
export const PURCHASE_RETURN_SOURCES = ['stock', 'damaged'] as const;
export type PurchaseReturnSource = (typeof PURCHASE_RETURN_SOURCES)[number];

/** Why goods go back to the supplier (printed on the debit note). */
export const PURCHASE_RETURN_REASONS = [
  'damaged',
  'defective',
  'wrong_item',
  'excess',
  'quality',
  'expired',
  'other',
] as const;
export type PurchaseReturnReason = (typeof PURCHASE_RETURN_REASONS)[number];

/** Enter a purchase return (debit note): MANAGER and above (ACCOUNTANT reads). */
export function canEnterPurchaseReturn(role: string | null | undefined): boolean {
  return canManageInventory(role);
}

// ── Vendor payments and payables (RX-07) ───────────────────────────────

/**
 * How a supplier was paid. `cheque` needs its number as the reference; the
 * others take a UTR or a note optionally.
 */
export const VENDOR_PAYMENT_METHODS = ['cash', 'bank_transfer', 'upi', 'cheque'] as const;
export type VendorPaymentMethod = (typeof VENDOR_PAYMENT_METHODS)[number];

/**
 * Which money account paid (the books' credit side, RX-29). `cash_drawer`:
 * the till's open drawer session (a `payout` that lowers its expected cash,
 * so it must be open and the payment dated today). `cash_in_hand`: office
 * cash or a safe, not the till; no drawer moves. `bank`: the business's bank
 * account (bank transfer, UPI, cheque).
 */
export const VENDOR_PAYMENT_SOURCES = ['cash_drawer', 'cash_in_hand', 'bank'] as const;
export type VendorPaymentSource = (typeof VENDOR_PAYMENT_SOURCES)[number];

/** Cash comes from the drawer or cash in hand; the rest from the bank. */
export function vendorPaymentSourceAllowed(method: VendorPaymentMethod, source: VendorPaymentSource): boolean {
  return method === 'cash' ? source !== 'bank' : source === 'bank';
}

/** The money account a method uses when none is named. */
export function defaultVendorPaymentSource(method: VendorPaymentMethod): VendorPaymentSource {
  return method === 'cash' ? 'cash_in_hand' : 'bank';
}

/** What a payment pays: a posted bill or the supplier's opening payable. */
export const VENDOR_PAYMENT_TARGETS = ['bill', 'opening'] as const;
export type VendorPaymentTarget = (typeof VENDOR_PAYMENT_TARGETS)[number];

/** The largest single payment (fits `Decimal(14,2)` with room for sums). */
export const VENDOR_PAYMENT_MAX_AMOUNT = 9_999_999_999.99;

/** A supplier statement covers at most this many days (about three years). */
export const SUPPLIER_STATEMENT_MAX_DAYS = 1100;

/** `VP-0001`: the business's payment number. */
export function formatVendorPaymentNumber(n: number): string {
  return `VP-${String(n).padStart(4, '0')}`;
}

/**
 * Ageing buckets of what is still owed, by days past the due date in the
 * business's calendar: `not_due` (due later), then 0–30 (due today up to 30
 * days late), 31–60, 61–90 and over 90.
 */
export const PAYABLE_AGEING_BUCKETS = ['not_due', 'd0_30', 'd31_60', 'd61_90', 'd90_plus'] as const;
export type PayableAgeingBucket = (typeof PAYABLE_AGEING_BUCKETS)[number];

/** The bucket for a whole number of days past due (negative = not due yet). */
export function payableAgeingBucket(daysPastDue: number): PayableAgeingBucket {
  if (daysPastDue < 0) return 'not_due';
  if (daysPastDue <= 30) return 'd0_30';
  if (daysPastDue <= 60) return 'd31_60';
  if (daysPastDue <= 90) return 'd61_90';
  return 'd90_plus';
}

/** Record a vendor payment or apply an advance: MANAGER and above (ACCOUNTANT reads). */
export function canRecordVendorPayment(role: string | null | undefined): boolean {
  return canManageInventory(role);
}

/** The longest reason a voided vendor payment keeps (RX-07b). */
export const VENDOR_PAYMENT_VOID_REASON_MAX = 500;

/** Void a vendor payment entered by mistake: whoever may record one (MANAGER+). */
export function canVoidVendorPayment(role: string | null | undefined): boolean {
  return canRecordVendorPayment(role);
}

/**
 * A receive line's verdict (D14, §9.3 C): `within` closes the line, `short_open`
 * leaves it open for the rest, `short_closed` closes it short with a reason,
 * `over` accepts an over-delivery with a reason.
 */
export const RECEIVE_VERDICTS = ['within', 'short_open', 'short_closed', 'over'] as const;
export type ReceiveVerdict = (typeof RECEIVE_VERDICTS)[number];

/** Why a line is closed with less than was ordered. `other` needs a note. */
export const RECEIVE_SHORT_REASONS = [
  'supplier_short',
  'damaged',
  'rejected_quality',
  'not_needed',
  'other',
] as const;
export type ReceiveShortReason = (typeof RECEIVE_SHORT_REASONS)[number];

/** Why more arrived than was ordered. `other` needs a note. */
export const RECEIVE_OVER_REASONS = ['pack_size', 'weighed_heavier', 'supplier_extra', 'other'] as const;
export type ReceiveOverReason = (typeof RECEIVE_OVER_REASONS)[number];

export const RECEIVE_REASON_LABELS: Readonly<Record<string, string>> = {
  supplier_short: 'Supplier short',
  damaged: 'Damaged on arrival',
  rejected_quality: 'Rejected (quality)',
  not_needed: 'No longer needed',
  pack_size: 'Pack size',
  weighed_heavier: 'Weighed heavier',
  supplier_extra: 'Supplier sent extra',
  other: 'Other',
};

/** Create, send and cancel POs, write suppliers and reorder rules: MANAGER and above. */
export function canManagePurchasing(role: string | null | undefined): boolean {
  return canManageInventory(role);
}

/** Receive a sent PO: MANAGER and above, and STAFF (they're at the back door, D14). */
export function canReceivePurchaseOrder(role: string | null | undefined): boolean {
  return canManageInventory(role) || role === USER_ROLES.STAFF;
}

/** Close a PO line short (a decision about the order): MANAGER and above. */
export function canCloseLineShort(role: string | null | undefined): boolean {
  return canManageInventory(role);
}

/** Produce a prep batch: STAFF and above (not ACCOUNTANT). */
export function canProducePrep(role: string | null | undefined): boolean {
  return canEnterCount(role);
}

/** Batches one production may make at once, and the most yield one may record. */
export const MAX_PRODUCTION_BATCHES = 100;

// ── Days of cover (CQ-27, CE-8) ─────────────────────────────────────────

/** The usage window stock cover looks back over. */
export const COVER_WINDOW_DAYS = 14;
/** Fewer days of sales than this and a cover figure would be a guess. */
export const COVER_MIN_HISTORY_DAYS = 3;

export const STOCK_COVER_STATES = ['none', 'short_history', 'days'] as const;
/**
 * `none`: no recipe usage in the window. `short_history`: some, but over too
 * few days to say ("Not enough sales yet"). `days`: a figure to show.
 */
export type StockCoverState = (typeof STOCK_COVER_STATES)[number];

export type StockCover =
  | { readonly state: 'none' }
  | { readonly state: 'short_history'; readonly observedDays: number }
  | {
      readonly state: 'days';
      /** Average daily usage, in base units. */
      readonly dailyUsage: number;
      /** On hand ÷ daily usage, rounded down: 1 dp under 10 days, whole days above. */
      readonly days: number;
    };

const COVER_DAY_MS = 86_400_000;

/**
 * Days of usage actually seen: from the first sale in the window to now,
 * in whole days (a part day counts), at least 1 and at most the window.
 * Dividing by a fixed 14 days instead made one sale today read as a
 * fortnight's usage ("1852.6 days" of milk, CE-8).
 */
export function observedUsageDays(
  firstUsedAt: Date | string | null | undefined,
  now: Date = new Date(),
  windowDays: number = COVER_WINDOW_DAYS,
): number {
  if (!firstUsedAt) return 0;
  const start = typeof firstUsedAt === 'string' ? Date.parse(firstUsedAt) : firstUsedAt.getTime();
  if (!Number.isFinite(start)) return 0;
  const elapsed = Math.ceil((now.getTime() - start) / COVER_DAY_MS);
  return Math.min(windowDays, Math.max(1, elapsed));
}

/** Cover rounded so it reads sensibly: 4.7 days, but 132 days, never 1852.6. */
export function roundCoverDays(days: number): number {
  if (!(days > 0)) return 0;
  return days < 10 ? Math.floor(days * 10) / 10 : Math.floor(days);
}

/**
 * How long the stock on hand lasts at the observed rate of use (CE-8).
 * `used` is the net recipe usage over `observedDays` (sales less
 * reversals), in base units. Out of stock (or below zero) is 0 days.
 */
export function daysOfCover(input: {
  stock: number;
  used: number;
  observedDays: number;
  minHistoryDays?: number;
}): StockCover {
  const { stock, used, observedDays } = input;
  const min = input.minHistoryDays ?? COVER_MIN_HISTORY_DAYS;
  if (!(used > 0) || !(observedDays > 0)) return { state: 'none' };
  if (observedDays < min) return { state: 'short_history', observedDays };
  const dailyUsage = used / observedDays;
  return {
    state: 'days',
    dailyUsage,
    days: stock <= 0 ? 0 : roundCoverDays(stock / dailyUsage),
  };
}
