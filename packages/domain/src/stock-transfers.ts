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
 * Same GSTIN (or both unregistered): a delivery challan. Two GSTINs are two
 * "distinct persons" (CGST s.25(4)), so a movement between them is a supply
 * even without consideration (Schedule I para 2): RX-11 issues a tax
 * invoice from the source GSTIN's transfer-invoice series instead, and the
 * destination books the input tax credit. Franchisee ↔ company is a sale
 * between two businesses, never a transfer.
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
 * - `needs_gstin`: only one of the two is GST registered. Same entity, but
 *   neither a challan (two registrations) nor a transfer invoice (an
 *   unregistered side can't issue or claim one) fits: register the other
 *   outlet's GSTIN first;
 * - `inactive`: the other outlet is closed, closing or suspended.
 */
export type TransferPartnerRefusal =
  | 'not_found'
  | 'same_outlet'
  | 'needs_sale'
  | 'needs_gstin'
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
 * outlets of one brand with one owner (warehouses are company outlets;
 * pricing v4 M1: a co-owner's outlet is another entity), or one owner's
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
  // Pricing v4 M1: company outlets are one entity only when one person (the
  // founder, ML-1) owns both; a co-owner's "company" outlet is a sale.
  const companyPair =
    sameBrand && sameOwner && relA === 'company' && relB === 'company';
  const ownerPair =
    sameOwner &&
    ((relA !== 'franchisee' && relB !== 'franchisee') ||
      (relA === 'franchisee' && relB === 'franchisee' && a.franchiseId === b.franchiseId));
  if (!companyPair && !ownerPair) return 'needs_sale';

  if (!a.gstin !== !b.gstin) return 'needs_gstin';
  return null;
}

/**
 * RX-11: the paper a transfer between two partner outlets travels on.
 * - `challan`: one GSTIN (or both unregistered), a Rule 55 delivery challan,
 *   no tax (not a supply between two persons);
 * - `invoice`: two GSTINs of one entity, a tax invoice (Schedule I para 2,
 *   distinct persons), IGST across states, CGST + SGST within one.
 * Call after `transferPartnerRefusal` returned null.
 */
export type TransferDocumentKind = 'challan' | 'invoice';
export const TRANSFER_DOCUMENT_KINDS = ['challan', 'invoice'] as const;

export function transferDocumentKind(
  a: Pick<TransferPartyFacts, 'gstin'>,
  b: Pick<TransferPartyFacts, 'gstin'>,
): TransferDocumentKind {
  return a.gstin && b.gstin && a.gstin !== b.gstin ? 'invoice' : 'challan';
}

/**
 * RX-11 (retail-erp-plan §8 Q7): the value a transfer invoice is raised at.
 * - `wac`: the source's weighted average cost (the value its ledger moved).
 *   CGST Rule 28 second proviso: where the recipient is eligible for full
 *   input tax credit, the value declared on the invoice is deemed the open
 *   market value. Default.
 * - `cost_plus_10`: cost + 10 % (Rule 30), for a recipient that can't take
 *   full credit or when the CA prefers it.
 * CA to confirm. An owner setting (Settings › Inventory).
 */
export const TRANSFER_INVOICE_VALUATIONS = ['wac', 'cost_plus_10'] as const;
export type TransferInvoiceValuation = (typeof TRANSFER_INVOICE_VALUATIONS)[number];

/** The markup over cost, in percent, of each valuation. */
export const TRANSFER_INVOICE_MARKUP_PCT: Readonly<Record<TransferInvoiceValuation, number>> = {
  wac: 0,
  cost_plus_10: 10,
};

export function isTransferInvoiceValuation(value: unknown): value is TransferInvoiceValuation {
  return (
    typeof value === 'string' &&
    (TRANSFER_INVOICE_VALUATIONS as readonly string[]).includes(value)
  );
}

/**
 * RX-11: intra- or inter-state for a transfer invoice, from the two GSTINs'
 * state codes. Goods moved are supplied where the movement ends (IGST Act
 * s.10(1)(a)), the destination; a supplier in another state is inter-state
 * (IGST Act s.7(1)), the same state intra-state (CGST + SGST, s.8(1)), even
 * between two registrations of one PAN in that state (a separate business
 * vertical, s.25(2)). SEZ units are out of scope (s.7(5)(b) makes them
 * inter-state).
 */
export function transferSupplyType(
  sourceGstin: string,
  destinationGstin: string,
): 'intra' | 'inter' {
  return sourceGstin.slice(0, 2) === destinationGstin.slice(0, 2) ? 'intra' : 'inter';
}

// ── Placement at the destination (RX-09) and readiness (CQ-24) ────────

/**
 * A catalog item's stock link (CAT-9): `Recipe{ ownerType: 'catalog_option',
 * menuItemId, optionId: variant }`, or the item's base recipe
 * (`catalog_item`, no option) when it has no variants.
 */
export interface StockLinkRecipe {
  ownerType: string;
  menuItemId: string | null;
  optionId: string | null;
  lines: Array<{ inventoryItemId: string }>;
}

/** The single stock item a recipe links to, or null when it isn't exactly one. */
export function stockLinkOf(
  recipe: StockLinkRecipe | undefined,
): string | null {
  if (!recipe) return null;
  const ids = [...new Set(recipe.lines.map((l) => l.inventoryItemId))];
  const [only] = ids;
  return ids.length === 1 && only ? only : null;
}

/** The recipe that links (item, variant) to stock, if any. */
export function findStockRecipe(
  recipes: readonly StockLinkRecipe[],
  itemId: string,
  variantId: string | null,
): StockLinkRecipe | undefined {
  return variantId
    ? recipes.find(
        (r) =>
          r.ownerType === 'catalog_option' &&
          r.menuItemId === itemId &&
          r.optionId === variantId,
      )
    : recipes.find(
        (r) =>
          r.ownerType === 'catalog_item' &&
          r.menuItemId === itemId &&
          r.optionId === null,
      );
}

/** What the destination knows, to place one line. */
export interface DestinationLineRef {
  lineId: string;
  sku: string;
  name: string;
  catalogItemId: string | null;
  variantId: string | null;
  /** Set by an earlier receive: kept, never re-resolved. */
  toItemId: string | null;
}

export interface DestinationStockItem {
  id: string;
  sku: string;
  baseUnit: string;
  isActive: boolean;
  trackStock: boolean;
}

/**
 * The destination's stock item for each line: an earlier receive's choice;
 * else the variant's stock link there; else the active stock item with the
 * same SKU (case-insensitive). Null when none.
 */
export function placeAtDestination(
  lines: readonly DestinationLineRef[],
  recipes: readonly StockLinkRecipe[],
  items: readonly DestinationStockItem[],
): Map<string, string | null> {
  const byId = new Map(items.map((i) => [i.id, i]));
  const bySku = activeBySku(items);
  const out = new Map<string, string | null>();
  for (const l of lines) {
    out.set(
      l.lineId,
      l.toItemId ||
        linkedActiveItem(l, recipes, byId) ||
        (bySku.get(skuKey(l.sku))?.id ?? null),
    );
  }
  return out;
}

const skuKey = (sku: string) => sku.trim().toLowerCase();

/** The first active stock item per SKU (case-insensitive). */
function activeBySku(
  items: readonly DestinationStockItem[],
): Map<string, DestinationStockItem> {
  const out = new Map<string, DestinationStockItem>();
  for (const i of items.filter((x) => x.isActive)) {
    const key = skuKey(i.sku);
    if (key && !out.has(key)) out.set(key, i);
  }
  return out;
}

/** The line's own variant link there, when it points at an active item. */
function linkedActiveItem(
  l: DestinationLineRef,
  recipes: readonly StockLinkRecipe[],
  byId: ReadonlyMap<string, DestinationStockItem>,
): string | null {
  if (!l.catalogItemId) return null;
  const linked = stockLinkOf(findStockRecipe(recipes, l.catalogItemId, l.variantId));
  return linked && byId.get(linked)?.isActive ? linked : null;
}

/** One transfer line, as readiness reads it. */
export interface TransferReadinessLine extends DestinationLineRef {
  baseUnit: string;
}

/** The destination's side of readiness (its own rows, read by the caller). */
export interface TransferDestinationFacts {
  recipes: readonly StockLinkRecipe[];
  items: readonly DestinationStockItem[];
  /**
   * RX-39: `(catalogItemId, variantId)` pairs the destination links on its
   * first stock touch (a brand variant at a retail outlet), keyed
   * `transferVariantKey`.
   */
  autoLinked: ReadonlySet<string>;
}

export const transferVariantKey = (
  catalogItemId: string,
  variantId: string,
): string => `${catalogItemId}\u0000${variantId}`;

/**
 * Why a line can't land at the destination as things stand:
 * - `missing`: no stock item there (no link, no SKU match): the receiver
 *   would be refused, so the goods would wait in transit;
 * - `unit_mismatch`: the item there is counted in another base unit;
 * - `not_tracked`: the item there doesn't track stock.
 */
export type TransferLineUnreadyReason =
  'missing' | 'unit_mismatch' | 'not_tracked';

export interface TransferLineReadiness {
  lineId: string;
  name: string;
  sku: string;
  /** `placed`: an item is there; `auto_link`: a brand variant linked on receive. */
  state: 'placed' | 'auto_link' | TransferLineUnreadyReason;
}

export interface TransferReadiness {
  /** Every line lands somewhere at the destination. */
  ready: boolean;
  lines: TransferLineReadiness[];
  /** The lines that don't (what the API reports and refuses). */
  unready: TransferLineReadiness[];
}

/**
 * CQ-24: whether each line of a transfer can be received at its
 * destination, decided the way a receive places it (`placeAtDestination`:
 * an earlier receive's item, the variant's own link there, else the same
 * SKU), before anything moves. A brand variant without a link there is
 * ready too: RX-39 gives it a stock item on receive. Pure; the API reads
 * the destination's rows.
 */
export function transferReadiness(
  lines: readonly TransferReadinessLine[],
  destination: TransferDestinationFacts,
): TransferReadiness {
  const placed = placeAtDestination(
    lines,
    destination.recipes,
    destination.items,
  );
  const byId = new Map(destination.items.map((i) => [i.id, i]));
  const out: TransferLineReadiness[] = lines.map((l) => ({
    lineId: l.lineId,
    name: l.name,
    sku: l.sku,
    state: lineState(l, byId.get(placed.get(l.lineId) ?? ''), destination.autoLinked),
  }));
  const unready = unreadyOf(out);
  return { ready: unready.length === 0, lines: out, unready };
}

/** The lines that would be refused on receive as things stand. */
function unreadyOf(lines: readonly TransferLineReadiness[]): TransferLineReadiness[] {
  return lines.filter((l) => !landsThere(l.state));
}

/** The line has somewhere to land: an item there, or one RX-39 makes on receive. */
function landsThere(state: TransferLineReadiness['state']): boolean {
  return state === 'placed' || state === 'auto_link';
}

/** Where one line stands at the destination (`transferReadiness`). */
function lineState(
  l: TransferReadinessLine,
  item: DestinationStockItem | undefined,
  autoLinked: ReadonlySet<string>,
): TransferLineReadiness['state'] {
  if (item?.isActive) return placedState(item, l.baseUnit);
  return autoLinked.has(variantKeyOf(l)) ? 'auto_link' : 'missing';
}

function placedState(
  item: DestinationStockItem,
  baseUnit: string,
): TransferLineReadiness['state'] {
  if (!item.trackStock) return 'not_tracked';
  return item.baseUnit === baseUnit ? 'placed' : 'unit_mismatch';
}

/** The RX-39 key of a line's variant ('' when it names none: never auto-linked). */
const variantKeyOf = (l: TransferReadinessLine) =>
  l.catalogItemId && l.variantId ? transferVariantKey(l.catalogItemId, l.variantId) : '';

/**
 * CQ-24: why an outlet of the same business is not offered as a transfer
 * partner (`GET …/transfers/partners` `blocked`), each with its fix:
 * - `needs_gstin`: only one of the two has a GSTIN (Settings › Tax);
 * - `needs_sale`: another legal entity of the owner (sell on an invoice);
 * - `inactive`: closed, closing or suspended;
 * - `uncovered`: not on Enterprise franchise coverage (Billing);
 * - `feature_off`: Stock transfers is switched off there (Settings › Features).
 */
export const TRANSFER_PARTNER_BLOCKS = [
  'needs_gstin',
  'needs_sale',
  'inactive',
  'uncovered',
  'feature_off',
] as const;
export type TransferPartnerBlock = (typeof TRANSFER_PARTNER_BLOCKS)[number];
