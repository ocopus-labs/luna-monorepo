import { findByCode, type PosCodeHit, type PosMenu } from '@ocopus/client-core';
import { newItemHref } from '$lib/catalog/scan-to-add';

/**
 * Scan to add on the till: a code that matches nothing can become a new
 * product, for whoever may add products (`catalog.items.create`, MANAGER+;
 * the API refuses everyone else). The new-item page then comes back here
 * with `?scan=<code>&item=<id>` and the product goes in the cart.
 */

/** The product the new-item page sent the till back with. */
export interface PendingTillScan {
  readonly code: string;
  readonly itemId: string | null;
}

/** `?scan=&item=` on the till's address, or null. */
export function pendingTillScanOf(params: URLSearchParams): PendingTillScan | null {
  const code = params.get('scan')?.trim() ?? '';
  const itemId = params.get('item')?.trim() || null;
  return code || itemId ? { code, itemId } : null;
}

/** What the pending scan names on this menu: its code first, else the item itself. */
export function resolveTillScan(menu: PosMenu, pending: PendingTillScan): PosCodeHit | null {
  const byCode = pending.code ? findByCode(menu, pending.code) : null;
  if (byCode) return byCode;
  const item = pending.itemId ? menu.byId.get(pending.itemId) : undefined;
  return item ? { item, variantId: null } : null;
}

/**
 * Whether the till offers "Add a product with this barcode" for an unknown
 * code: the caller may add products and the till is online (the new-item
 * page needs the API). STAFF only see "not found".
 */
export function offersAddProduct(
  access: { readonly addProducts?: boolean },
  online: boolean,
): boolean {
  return access.addProducts === true && online;
}

/** The new-item page for an unknown code, coming back to this till. */
export function addProductHref(tenant: string, code: string): string {
  return newItemHref(`${tenant}/menu`, code.trim(), 'pos');
}

/** A typed search that is one code (no spaces, 4–64 characters), not a name. */
export function looksLikeCode(query: string): boolean {
  return /^[A-Za-z0-9._/-]{4,64}$/.test(query.trim()) && /\d/.test(query);
}
