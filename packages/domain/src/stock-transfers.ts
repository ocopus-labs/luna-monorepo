/**
 * Stock transfers between outlets of one business entity (RX-09,
 * retail-erp-plan §6 lane S; design in retail-plan §2.4).
 *
 * A transfer moves stock from a **source** outlet (often the brand's
 * warehouse, RX-08) to a **destination** outlet:
 *
 *   requested ─(source approves)─► approved ─(source dispatches)─► in_transit
 *     ─(destination receives some)─► partially_received ─(… or all / closes)─► received
 *
 * A source manager who creates the transfer approves it by creating it. The
 * destination may ask for stock (`requested`); only the source approves.
 * Before dispatch either side may cancel. Dispatch posts `transfer_out` at
 * the source's weighted average and issues the delivery challan (CGST Rule
 * 55, `delivery_challan` series, mark `T`); receive posts `transfer_in` at
 * the dispatched cost, so the destination's average blends it in. Short,
 * excess and damaged quantities are recorded and valued on close, never
 * written off automatically.
 *
 * Same GSTIN only (or both unregistered): two GSTINs are two persons under
 * GST, so that movement is a supply on a tax invoice (RX-11). Franchisee ↔
 * company is a sale between two businesses, never a transfer.
 *
 * Shared by the API (rules, validation) and the web screens (labels).
 */

import { getRoleRank, USER_ROLES } from './roles';

export const STOCK_TRANSFER_STATUSES = [
  'requested',
  'approved',
  'in_transit',
  'partially_received',
  'received',
  'cancelled',
] as const;
export type StockTransferStatus = (typeof STOCK_TRANSFER_STATUSES)[number];

/** Either side may still cancel (nothing has moved). */
export const STOCK_TRANSFER_CANCELLABLE: readonly StockTransferStatus[] = ['requested', 'approved'];

/** The destination may receive against it. */
export const STOCK_TRANSFER_RECEIVABLE: readonly StockTransferStatus[] = [
  'in_transit',
  'partially_received',
];

export function isStockTransferStatus(value: unknown): value is StockTransferStatus {
  return (
    typeof value === 'string' && (STOCK_TRANSFER_STATUSES as readonly string[]).includes(value)
  );
}

/** What the receiving side found against what was dispatched. */
export const TRANSFER_DISCREPANCY_KINDS = ['short', 'excess', 'damaged'] as const;
export type TransferDiscrepancyKind = (typeof TRANSFER_DISCREPANCY_KINDS)[number];

/** Lines on one transfer (one challan; the e-way bill allows 250 items). */
export const STOCK_TRANSFER_MAX_LINES = 250;

/** Characters in a transfer note or a cancel reason. */
export const STOCK_TRANSFER_NOTE_MAX = 500;

/**
 * Who works transfers at an outlet: MANAGER and above (not ACCOUNTANT, who
 * reads them). STAFF is refused: a transfer moves stock value between
 * outlets.
 */
export function canManageTransfers(role: string | null | undefined): boolean {
  return (
    !!role &&
    role !== USER_ROLES.ACCOUNTANT &&
    getRoleRank(role) >= getRoleRank(USER_ROLES.MANAGER)
  );
}

/** Who may read the transfers of an outlet: the managers, and the accountant. */
export function canViewTransfers(role: string | null | undefined): boolean {
  return canManageTransfers(role) || role === USER_ROLES.ACCOUNTANT;
}

/** The side the acting outlet is on. */
export type StockTransferSide = 'source' | 'destination';

/**
 * Why two outlets can't move stock by challan (the API's 404/409s):
 * - `not_found`: the other outlet is not one this business may see (another
 *   owner, another brand) — answered as a plain 404;
 * - `same_outlet`: source and destination are the same;
 * - `needs_sale`: franchisee ↔ company (or another legal entity): a sale;
 * - `needs_invoice`: two different GSTINs (or one registered, one not):
 *   a tax invoice (RX-11);
 * - `inactive`: the other outlet is closed, closing or suspended.
 */
export type TransferPartnerRefusal =
  | 'not_found'
  | 'same_outlet'
  | 'needs_sale'
  | 'needs_invoice'
  | 'inactive';

/** The facts the partner rule reads about one outlet. */
export interface TransferPartyFacts {
  id: string;
  ownerId: string;
  franchiseId: string | null;
  /** `company` | `franchisee` | null (not in a franchise). */
  franchiseRelation: string | null;
  status: string;
  closingRequestedAt?: Date | string | null;
  /** Its registered GSTIN (normalised), or null when not registered. */
  gstin: string | null;
}

/**
 * Whether stock may move by delivery challan between `a` and `b`, and if not,
 * why. The same entity rule as RX-23's `sameGstinBusinesses`: company
 * outlets of one brand (warehouses are company outlets), or one owner's
 * outlets on the same side of a franchise (a franchisee's own outlets
 * together; outlets outside any franchise together).
 *
 * Visibility comes first: an outlet of another owner outside this brand is
 * `not_found`, so the answer never confirms it exists.
 */
export function transferPartnerRefusal(
  a: TransferPartyFacts,
  b: TransferPartyFacts,
): TransferPartnerRefusal | null {
  if (a.id === b.id) return 'same_outlet';
  const sameBrand = !!a.franchiseId && a.franchiseId === b.franchiseId;
  const sameOwner = a.ownerId === b.ownerId;
  if (!sameBrand && !sameOwner) return 'not_found';
  if (b.status !== 'active' || b.closingRequestedAt) return 'inactive';

  const relA = a.franchiseId ? (a.franchiseRelation ?? 'company') : null;
  const relB = b.franchiseId ? (b.franchiseRelation ?? 'company') : null;
  const companyPair = sameBrand && relA === 'company' && relB === 'company';
  const ownerPair =
    sameOwner &&
    ((relA !== 'franchisee' && relB !== 'franchisee') ||
      (relA === 'franchisee' && relB === 'franchisee' && a.franchiseId === b.franchiseId));
  if (!companyPair && !ownerPair) return 'needs_sale';

  if ((a.gstin ?? null) !== (b.gstin ?? null)) return 'needs_invoice';
  return null;
}
