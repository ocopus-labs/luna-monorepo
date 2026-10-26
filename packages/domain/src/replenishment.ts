/**
 * Replenishment (RX-47, retail-erp-plan §6 M2 lane S): reorder levels per
 * stock item (= per catalog variant per outlet, through its stock link) and
 * the suggestions they produce.
 *
 * A rule (`auto_reorder_rules`, one per outlet and stock item) says when an
 * item needs more and where it comes from:
 *
 * - **fixed**: reorder at or below `reorderPoint`; order `reorderQuantity`,
 *   or up to `maxLevel` when one is set.
 * - **velocity**: the levels come from what the item sold (and sent to other
 *   branches) over the last `velocityDays` complete days in the outlet's
 *   time zone: min = safety stock (`reorderPoint`) + daily demand × lead
 *   time; max = min + daily demand × cover days.
 *
 * The **position** compared with min is on hand + on open POs + inbound
 * transfers − stock already promised to other branches (requested or
 * approved transfers out). Below or at min, the suggestion is max − position
 * (at least `reorderQuantity`, the minimum order), or `reorderQuantity` with
 * no max.
 *
 * The source is a supplier (→ a draft PO per supplier) or one of the
 * outlet's warehouses (→ a transfer request per warehouse, which the
 * warehouse approves). Suggestions never send anything: a manager confirms
 * them into drafts.
 *
 * Shared by the API (validation, rules) and the web (labels, limits).
 */

export const REPLENISH_SOURCES = ['supplier', 'warehouse'] as const;
export type ReplenishSource = (typeof REPLENISH_SOURCES)[number];

export const REPLENISH_MODES = ['fixed', 'velocity'] as const;
export type ReplenishMode = (typeof REPLENISH_MODES)[number];

/**
 * The demand windows a velocity rule may use, in complete days. A fixed set
 * so one read sums every window at once.
 */
export const REPLENISH_VELOCITY_WINDOWS = [7, 14, 28, 56, 90] as const;
export type ReplenishVelocityWindow = (typeof REPLENISH_VELOCITY_WINDOWS)[number];
export const REPLENISH_VELOCITY_DEFAULT: ReplenishVelocityWindow = 28;

/** Supplier or warehouse lead time, days. */
export const REPLENISH_LEAD_TIME_MAX = 90;
export const REPLENISH_LEAD_TIME_DEFAULT = 7;

/** How many days of demand a velocity max holds above min. */
export const REPLENISH_COVER_MIN = 1;
export const REPLENISH_COVER_MAX = 120;
export const REPLENISH_COVER_DEFAULT = 14;

/** Stock items one rules write may set at once. */
export const REPLENISH_RULES_BULK_MAX = 500;

/** Lines one "create drafts" call may carry. */
export const REPLENISH_DRAFT_MAX_LINES = 500;

/** Rules one outlet's suggestions read (more are reported as truncated). */
export const REPLENISH_RULES_READ_MAX = 5000;

/** Suggestion lines per outlet in the HQ view (the outlet's own screen has all). */
export const REPLENISH_HQ_LINES_MAX = 50;

/**
 * Ledger kinds that count as demand: what left by sale or to another branch,
 * less sales reversed or returned to stock.
 */
export const REPLENISH_DEMAND_KINDS = [
  'sale',
  'sale_reversal',
  'return_restock',
  'transfer_out',
] as const;

/**
 * Why a suggestion can't become a draft as it stands:
 * - `no_supplier`: a supplier rule without an active supplier (the draft PO
 *   is made without one; pick it on the PO);
 * - `warehouse_unavailable`: the warehouse is no longer one this outlet can
 *   move stock with by challan (or transfers aren't on);
 * - `warehouse_not_stocked`: the warehouse has no stock item for it;
 * - `unknown_unit`: the item's display unit can't be converted.
 */
export const REPLENISH_PROBLEMS = [
  'no_supplier',
  'warehouse_unavailable',
  'warehouse_not_stocked',
  'unknown_unit',
] as const;
export type ReplenishProblem = (typeof REPLENISH_PROBLEMS)[number];

export function isReplenishSource(value: unknown): value is ReplenishSource {
  return typeof value === 'string' && (REPLENISH_SOURCES as readonly string[]).includes(value);
}

export function isReplenishMode(value: unknown): value is ReplenishMode {
  return typeof value === 'string' && (REPLENISH_MODES as readonly string[]).includes(value);
}
