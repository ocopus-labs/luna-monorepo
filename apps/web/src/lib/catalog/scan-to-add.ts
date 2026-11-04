import { lookupCode, type CatalogItem, type PolicyClient } from '@ocopus/client-core';

/**
 * Scan to add (products): a scanned or typed code either opens what already
 * carries it in this business (any item or variant barcode, or a SKU, through
 * the till's own tenant-scoped `GET …/catalog/lookup`) or starts a new item
 * with the code on it. No outside product database is asked: privacy, and
 * a shop's own tags aren't in one.
 */

/** Where the new-item page goes once the product is saved. */
export type AfterCreate = 'scan' | 'pos';

export interface CodeOwner {
  readonly item: CatalogItem;
  /** The variant whose barcode or SKU it is; null = the item's own code. */
  readonly variantId: string | null;
}

export type ScanDestination =
  | { readonly kind: 'open'; readonly href: string; readonly owner: CodeOwner }
  | { readonly kind: 'new'; readonly href: string };

/** The item page, the variant picked out when the code is a variant's. */
export function itemHref(base: string, owner: CodeOwner): string {
  const path = `${base}/items/${encodeURIComponent(owner.item.id)}`;
  return owner.variantId ? `${path}?variant=${encodeURIComponent(owner.variantId)}` : path;
}

/** The new-item page with the code on it (and where to go after saving). */
export function newItemHref(base: string, code: string, then: AfterCreate | null = null): string {
  const query = new URLSearchParams({ barcode: code });
  if (then) query.set('then', then);
  return `${base}/items/new?${query.toString()}`;
}

/** Where a scanned code leads on the Products page. */
export function scanDestination(
  base: string,
  code: string,
  owner: CodeOwner | null,
  keepScanning: boolean,
): ScanDestination {
  if (owner) return { kind: 'open', href: itemHref(base, owner), owner };
  return { kind: 'new', href: newItemHref(base, code, keepScanning ? 'scan' : null) };
}

/** What carries `code` in this business, or null (404). */
export async function findCodeOwner(
  client: PolicyClient,
  businessId: string,
  code: string,
): Promise<CodeOwner | null> {
  const trimmed = code.trim();
  if (!trimmed) return null;
  return lookupCode(client, businessId, trimmed);
}

/**
 * The owner of a code typed into a barcode field, when it is *another*
 * item (or another item's variant). The item's own variants share codes
 * only through the grid, which checks its own set; a code on this item
 * itself is never a clash.
 */
export function otherOwner(owner: CodeOwner | null, selfItemId: string | null): CodeOwner | null {
  if (!owner) return null;
  return selfItemId && owner.item.id === selfItemId ? null : owner;
}

/** The `then` query value, if it is one we know. */
export function afterCreateOf(value: string | null): AfterCreate | null {
  return value === 'scan' || value === 'pos' ? value : null;
}

/**
 * Which item field a 409 `CATALOG_CODE_TAKEN` is about: the API names it on
 * an item save (`details.field`); a write that only knows the codes is a
 * barcode clash unless the code is the item's SKU. Null = another error.
 */
export function codeTakenField(
  error: { status: number; code?: string; details?: unknown },
  sku: string | null = null,
): 'barcode' | 'sku' | null {
  if (error.status !== 409 || error.code !== 'CATALOG_CODE_TAKEN') return null;
  const details = (error.details ?? {}) as { field?: unknown; codes?: unknown };
  if (details.field === 'sku' || details.field === 'barcode') return details.field;
  const codes = Array.isArray(details.codes) ? details.codes : [];
  return sku && codes.includes(sku.trim()) ? 'sku' : 'barcode';
}
