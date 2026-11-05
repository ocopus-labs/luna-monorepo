/**
 * RX-71: "needs a price". An item added from the starter library without a
 * price is created at ₹0 and hidden (`isAvailable: false`), so it can never
 * be sold for nothing. That pair is the state; it needs no column:
 *
 * - the till and the guest menus leave such an item out entirely (not
 *   "sold out": there is nothing to sell yet), and order pricing refuses it
 *   anyway because it is unavailable;
 * - Products tags it "Needs a price";
 * - giving it a price above zero (item edit or bulk price) without saying
 *   anything about availability shows it on the till (`pricedLeavesNeedsPrice`);
 * - nothing may put it on the till while it is still ₹0: the API refuses
 *   showing it (toggle, edit, bulk availability) with `ITEM_NEEDS_PRICE`
 *   (`showsUnpriced`).
 *
 * An item someone hid on purpose keeps its price, so it never looks like this.
 * (A hidden ₹0 item from before RX-71 reads the same: it, too, leaves the till.)
 */
export function catalogItemNeedsPrice(item: {
  readonly price?: unknown;
  readonly isAvailable?: unknown;
}): boolean {
  if (item.isAvailable !== false) return false;
  const price = typeof item.price === 'string' ? Number(item.price) : item.price;
  return typeof price === 'number' && Number.isFinite(price) && price <= 0;
}

/**
 * Whether a price change takes an item out of "needs a price": it needed one,
 * the new price is above zero and the same change doesn't set availability.
 */
export function pricedLeavesNeedsPrice(
  previous: { readonly price?: unknown; readonly isAvailable?: unknown },
  change: { readonly price?: number | null; readonly isAvailable?: boolean | null },
): boolean {
  return (
    catalogItemNeedsPrice(previous) &&
    typeof change.price === 'number' &&
    change.price > 0 &&
    (change.isAvailable === undefined || change.isAvailable === null)
  );
}

/**
 * Whether a change would put an item that needs a price on the till still
 * unpriced: it needs one, the change shows it and gives no price above zero.
 */
export function showsUnpriced(
  previous: { readonly price?: unknown; readonly isAvailable?: unknown },
  change: { readonly price?: number | null; readonly isAvailable?: boolean | null },
): boolean {
  return (
    catalogItemNeedsPrice(previous) &&
    change.isAvailable === true &&
    !(typeof change.price === 'number' && change.price > 0)
  );
}
