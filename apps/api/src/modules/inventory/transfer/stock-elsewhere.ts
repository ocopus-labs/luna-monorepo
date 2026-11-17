import {
  transferDocumentKind,
  transferPartnerRefusal,
  type TransferPartyFacts,
} from '@ocopus/domain';
import {
  placeAtDestination,
  type DestinationStockItem,
  type StockLinkRecipe,
} from './transfer-lines';

/**
 * "Other branches" (RX-10, retail-plan §2.4 "Stock elsewhere"): which of a
 * business's sibling outlets may show their on-hand to it, and how much of
 * one product each holds. Pure; `TransferService.stockElsewhere` loads the
 * rows.
 *
 * The outlet set is decided here, never by the caller (the hqScope rule):
 * the same entity as the transfer partner rule (company outlets of one
 * brand, warehouses included, or one owner's outlets on the same side of a
 * franchise), active and not closing, and covered for HQ (Growth+ for one owner, Enterprise for a
 * franchisee) or in its
 * grace (what HQ reads report). A sibling on another GSTIN moves stock on
 * a transfer invoice (RX-11, `byInvoice`); one unregistered beside a
 * registered outlet is listed but not transferable. Quantities only: no
 * cost, no value.
 */

/** Same entity: every refusal but these leaves the outlet out. */
const LISTED_REFUSALS: ReadonlySet<string> = new Set(['needs_gstin']);

export interface ElsewhereCandidate extends TransferPartyFacts {
  name: string;
  kind: string;
}

export interface ElsewhereOutlet {
  id: string;
  name: string;
  kind: string;
  transferable: boolean;
  byInvoice: boolean;
}

/** The siblings `acting` may read on-hand of, in the order given. */
export function elsewhereOutlets(
  acting: TransferPartyFacts,
  candidates: readonly ElsewhereCandidate[],
  reportable: (id: string) => boolean,
): ElsewhereOutlet[] {
  const out: ElsewhereOutlet[] = [];
  for (const c of candidates) {
    if (c.id === acting.id || !reportable(c.id)) continue;
    const refusal = transferPartnerRefusal(acting, c);
    if (refusal && !LISTED_REFUSALS.has(refusal)) continue;
    out.push({
      id: c.id,
      name: c.name,
      kind: c.kind,
      transferable: !refusal,
      byInvoice: !refusal && transferDocumentKind(acting, c) === 'invoice',
    });
  }
  return out;
}

/** What identifies the product, as resolved at the acting outlet. */
export interface ElsewhereProduct {
  catalogItemId: string | null;
  variantId: string | null;
  sku: string | null;
}

export interface ElsewhereStockItem extends DestinationStockItem {
  businessId: string;
  stockBase: string;
}

/**
 * Each outlet's stock item for the product (its own variant link, else the
 * same SKU, as a transfer receive places it) and its on-hand; null when it
 * has none or doesn't track it.
 */
export function onHandElsewhere(
  outletIds: readonly string[],
  product: ElsewhereProduct,
  recipes: ReadonlyArray<StockLinkRecipe & { businessId: string }>,
  items: readonly ElsewhereStockItem[],
): Map<string, { onHand: string; baseUnit: string } | null> {
  const out = new Map<string, { onHand: string; baseUnit: string } | null>();
  for (const id of outletIds) {
    const own = items.filter((i) => i.businessId === id);
    const placed = placeAtDestination(
      [
        {
          lineId: 'x',
          sku: product.sku ?? '',
          name: '',
          catalogItemId: product.catalogItemId,
          variantId: product.variantId,
          toItemId: null,
        },
      ],
      recipes.filter((r) => r.businessId === id),
      own,
    ).get('x');
    const item = placed ? own.find((i) => i.id === placed) : undefined;
    out.set(
      id,
      item && item.isActive && item.trackStock
        ? { onHand: item.stockBase, baseUnit: item.baseUnit }
        : null,
    );
  }
  return out;
}
