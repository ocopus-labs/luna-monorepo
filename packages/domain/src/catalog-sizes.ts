/**
 * CQ-1: an item's sizes are priced as an extra on top of the item's price
 * (the base), and extras are never below 0. So one size must cost exactly
 * the base, an extra of 0: otherwise no size costs what the tile's
 * "from ₹X" says, and a cheaper size (Half below Full) can't be expressed
 * at all. The API refuses such a list with `MENU_SIZE_BASE_MISSING`; the
 * editor checks the same rule before it saves.
 *
 * Several sizes may share the base price (Regular and Thin crust both at
 * the item's price), so the rule is "at least one", not "exactly one".
 */
export function sizesMissingBase(
  sizes: readonly { readonly price?: unknown }[] | null | undefined,
): boolean {
  if (!sizes || sizes.length === 0) return false;
  return !sizes.some((size) => isZeroPrice(size.price));
}

function isZeroPrice(price: unknown): boolean {
  const value = typeof price === 'string' ? Number(price.trim() || NaN) : price;
  return value === 0;
}
