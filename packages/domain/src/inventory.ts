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

import { canSeeRevenue, getRoleRank, USER_ROLES } from './roles';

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
  /** Phase B switches, stored now so the screen can show them. */
  requireApprovalOutsideTolerance: boolean;
  blindCountsForStaff: boolean;
  receivingToleranceEnforced: boolean;
}

export const DEFAULT_INVENTORY_SETTINGS: InventorySettings = {
  deductFromSales: true,
  availability: { pos: 'warn', qr: 'block', online: 'block' },
  lowPortionThreshold: 5,
  foodCostTargetPct: 35,
  requireApprovalOutsideTolerance: true,
  blindCountsForStaff: true,
  receivingToleranceEnforced: true,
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
  };
}

// ── Tolerance defaults (brief §9.2; used by counts in phase B) ──────────

export interface ToleranceDefault {
  /** % of theoretical usage since the last count. */
  readonly pct: string;
  /** Absolute band in the item's base unit. */
  readonly absBase: string;
}

export const TOLERANCE_DEFAULTS_BY_CATEGORY: Readonly<Record<string, ToleranceDefault>> = {
  vegetables: { pct: '3', absBase: '50' },
  fruits: { pct: '3', absBase: '50' },
  meat: { pct: '2', absBase: '50' },
  seafood: { pct: '2', absBase: '50' },
  dairy: { pct: '2', absBase: '50' },
  raw_materials: { pct: '2', absBase: '100' },
  spices: { pct: '5', absBase: '10' },
  condiments: { pct: '5', absBase: '10' },
  beverages: { pct: '2', absBase: '50' },
  packaging: { pct: '0', absBase: '0' },
  cleaning: { pct: '0', absBase: '0' },
  equipment: { pct: '0', absBase: '0' },
  retail: { pct: '0', absBase: '0' },
  professional: { pct: '3', absBase: '50' },
  consumables: { pct: '0', absBase: '0' },
  other: { pct: '3', absBase: '50' },
};

/** Count items (`pc`) and prep items have their own defaults. */
export const TOLERANCE_DEFAULT_PC: ToleranceDefault = { pct: '0', absBase: '0' };
export const TOLERANCE_DEFAULT_PREP: ToleranceDefault = { pct: '3', absBase: '100' };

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
