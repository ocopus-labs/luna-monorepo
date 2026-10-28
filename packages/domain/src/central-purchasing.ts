/**
 * Central buying at the warehouse (RX-51, retail-erp-plan §6 M2 lane A,
 * §8 Q4 "one warehouse business buys and transfers to branches").
 *
 * The brand's warehouse raises a purchase order and splits each line among
 * branches (an **allocation**: quantity per outlet, in the line's base unit).
 * Goods are received at the warehouse (GRN, weighted average kept there);
 * then "Create transfers" turns what is received and still allocated into
 * one RX-09/RX-11 transfer per branch (a delivery challan on one GSTIN, a
 * transfer invoice at WAC between two GSTINs, decided by the transfer at
 * dispatch).
 *
 * Per line and branch:
 * - `allocated` = what the branch should get from this order;
 * - `onTransfer` = what live transfers from this order already carry for it
 *   (requested quantity before dispatch, sent quantity after; cancelled = 0);
 * - `want` = allocated − onTransfer (never below 0).
 *
 * **Short receipt** (decided for RX-51): when a line's received quantity not
 * yet on a transfer (`available`) is less than the branches' total `want`,
 * the available quantity is split **pro rata to want**, by the largest
 * remainder method in whole units (whole pieces when every quantity is
 * whole, else thousandths), ties to the branch listed first. What a branch
 * doesn't get stays wanted for the next receipt; once the line is closed
 * (fully received or closed short) and nothing is left to send, the unmet
 * part is taken off the allocation and recorded as `short`.
 *
 * Allocations can be edited until dispatch: never below what already left
 * the warehouse for a branch; quantity on a transfer not yet dispatched is
 * released by cancelling that transfer.
 *
 * Quantities here are integers in thousandths of a base unit ("milli"), so
 * the split is exact. Shared by the API (the plan it executes) and the web
 * (the preview).
 */

/** Branches one order line may be split across. */
export const CENTRAL_PO_MAX_BRANCHES = 100;

/** How long one "create transfers" run holds the order (ms). */
export const CENTRAL_PO_RUN_LEASE_MS = 120_000;

/** Where an order's allocation stands, for lists and HQ. */
export const CENTRAL_PO_ALLOCATION_STATES = [
  /** Nothing allocated. */
  'none',
  /** Allocated, nothing on a transfer yet. */
  'allocated',
  /** Some allocated quantity is on transfers, some still to send. */
  'partly_sent',
  /** Every allocated quantity is on a transfer. */
  'sent',
] as const;
export type CentralPoAllocationState = (typeof CENTRAL_PO_ALLOCATION_STATES)[number];

const MILLI = 1000;

/** A decimal quantity (3 dp) as integer thousandths; half-up beyond 3 dp. */
export function qtyToMilli(value: string | number | null | undefined): number {
  if (value == null || value === '') return 0;
  const n = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(n)) return 0;
  return Math.round(n * MILLI);
}

/** Integer thousandths back to a 3-dp decimal string. */
export function milliToQty(milli: number): string {
  const sign = milli < 0 ? '-' : '';
  const abs = Math.abs(Math.trunc(milli));
  const whole = Math.floor(abs / MILLI);
  const frac = String(abs % MILLI).padStart(3, '0');
  return `${sign}${whole}.${frac}`;
}

/** One branch's claim on a line in a split. */
export interface AllocationWant {
  key: string;
  /** Still wanted, in thousandths (≥ 0). */
  want: number;
  /** Listing order: earlier wins a tie. */
  order: number;
}

/**
 * The split step: whole units when the available quantity and every want
 * are whole, else thousandths.
 */
export function allocationStep(available: number, wants: readonly AllocationWant[]): number {
  const whole = (v: number) => v % MILLI === 0;
  return whole(available) && wants.every((w) => whole(w.want)) ? MILLI : 1;
}

/**
 * How much of `available` (thousandths) each branch gets now. Enough for
 * everyone: each gets its want. Short: pro rata to want, largest remainder
 * in `allocationStep` units, ties to the lower `order` (then the key). Never
 * more than a branch wants; the shares add up to `min(available, Σ want)`
 * rounded down to the step.
 */
export function splitAvailable(
  available: number,
  wants: readonly AllocationWant[],
): Map<string, number> {
  const out = new Map<string, number>();
  const live = wants.filter((w) => w.want > 0);
  for (const w of wants) out.set(w.key, 0);
  const total = live.reduce((s, w) => s + w.want, 0);
  if (available <= 0 || total === 0) return out;
  if (available >= total) {
    for (const w of live) out.set(w.key, w.want);
    return out;
  }
  const step = allocationStep(available, live);
  for (const r of proRataShares(available, live, step)) {
    out.set(r.w.key, Number(r.base) * step);
  }
  return out;
}

/** One live want's pro-rata share, in step units. */
interface ShareRow {
  w: AllocationWant;
  wantU: bigint;
  base: bigint;
  rem: bigint;
}

/** Pro-rata shares of a short `available`, the remainder already placed. */
function proRataShares(
  available: number,
  live: readonly AllocationWant[],
  step: number,
): ShareRow[] {
  const avU = BigInt(Math.floor(available / step));
  const totU = BigInt(live.reduce((s, w) => s + Math.floor(w.want / step), 0));
  if (totU === 0n) return [];
  const rows = live.map((w) => {
    const wantU = BigInt(Math.floor(w.want / step));
    const num = avU * wantU;
    return { w, wantU, base: num / totU, rem: num % totU };
  });
  placeRemainder(rows, avU - rows.reduce((s, r) => s + r.base, 0n));
  return rows;
}

/** Largest remainder first; ties to the lower order, then the key. */
function compareShares(a: ShareRow, b: ShareRow): number {
  if (a.rem !== b.rem) return a.rem > b.rem ? -1 : 1;
  return a.w.order - b.w.order || compareKeys(a.w.key, b.w.key);
}

function compareKeys(a: string, b: string): number {
  if (a === b) return 0;
  return a < b ? -1 : 1;
}

/** Hands `left` units out one each in rank order, never past a want. */
function placeRemainder(rows: ShareRow[], left: bigint): void {
  for (const r of [...rows].sort(compareShares)) {
    if (left <= 0n) break;
    if (r.base >= r.wantU) continue;
    r.base += 1n;
    left -= 1n;
  }
}

/** One branch's figures on one line (thousandths). */
export interface AllocationFigures {
  allocated: number;
  onTransfer: number;
}

/** Where an order's allocation stands, from every line × branch figure. */
export function centralPoAllocationState(
  cells: readonly AllocationFigures[],
): CentralPoAllocationState {
  const allocated = cells.reduce((s, c) => s + c.allocated, 0);
  if (allocated <= 0) return 'none';
  const on = cells.reduce((s, c) => s + Math.min(c.onTransfer, c.allocated), 0);
  if (on <= 0) return 'allocated';
  return on >= allocated ? 'sent' : 'partly_sent';
}

/** Transfer states whose quantity has left the warehouse. */
export const CENTRAL_PO_DISPATCHED_TRANSFER_STATES = [
  'in_transit',
  'partially_received',
  'received',
] as const;

/**
 * What a transfer line carries for its branch from the order: the requested
 * quantity before dispatch, the sent one after; nothing once cancelled.
 */
export function transferLineCarries(
  status: string,
  requested: number,
  sent: number | null,
): number {
  if (status === 'cancelled') return 0;
  if ((CENTRAL_PO_DISPATCHED_TRANSFER_STATES as readonly string[]).includes(status)) {
    return sent ?? 0;
  }
  return requested;
}

// ── Brand supplier master (RX-51) ─────────────────────────────────────

/**
 * The brand keeps one supplier master (HQ › Suppliers); linking it into an
 * outlet makes (or adopts) that outlet's own supplier, which keeps its own
 * payables, bills, payments and opening balance (a template + link, not a
 * shared ledger). These fields are the brand's: every HQ edit is copied to
 * each linked outlet supplier, and the outlet can't change them while
 * linked. Notes, status and the opening balance stay the outlet's.
 */
export const BRAND_SUPPLIER_MANAGED_FIELDS = [
  'name',
  'code',
  'contactPerson',
  'phone',
  'email',
  'address',
  'city',
  'pincode',
  'stateCode',
  'pan',
  'taxId',
  'categories',
  'paymentTerms',
  'creditDays',
  'bank',
] as const;
export type BrandSupplierManagedField = (typeof BRAND_SUPPLIER_MANAGED_FIELDS)[number];

/** Brand suppliers one franchise may keep. */
export const BRAND_SUPPLIER_MAX = 2000;

/** How a linked outlet supplier stands against its brand master. */
export const BRAND_SUPPLIER_LINK_STATES = [
  /** Has the brand's latest version. */
  'in_sync',
  /** An edit couldn't be copied (a name or code clash there): fix and push again. */
  'out_of_date',
] as const;
export type BrandSupplierLinkState = (typeof BRAND_SUPPLIER_LINK_STATES)[number];

/** Why an outlet was left out of a link or a push. */
export const BRAND_SUPPLIER_SKIP_REASONS = [
  /** Not on Enterprise (or read-only in grace). */
  'not_covered',
  /** A franchisee that shares only the HQ console: its buying is its own. */
  'console_access',
  /** Paused or closing. */
  'inactive',
  /** Another of its suppliers already has this name or code. */
  'name_taken',
  'code_taken',
  /** Its supplier with this name has another GSTIN (or the GSTIN matches another name). */
  'conflict',
] as const;
export type BrandSupplierSkipReason = (typeof BRAND_SUPPLIER_SKIP_REASONS)[number];
