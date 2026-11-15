/**
 * CQ-20 (R-24): the dish's veg / non-veg mark, stamped on an order line
 * when it is sold (like its name and translations), so the KDS and the KOT
 * show the FSSAI mark without reading the menu again, and a later menu edit
 * doesn't change a ticket already in the kitchen. Display only: never
 * priced. `{}` when the item isn't marked, so the line is as before.
 */
export function lineFoodMark(menuItem: object | null | undefined): { isVegetarian?: boolean } {
  const veg = (menuItem as { isVegetarian?: unknown } | null | undefined)?.isVegetarian;
  return typeof veg === 'boolean' ? { isVegetarian: veg } : {};
}

/** The mark a stored line carries (`true` veg, `false` non-veg), else null. */
export function lineVeg(line: object | null | undefined): boolean | null {
  const veg = (line as { isVegetarian?: unknown } | null | undefined)?.isVegetarian;
  return typeof veg === 'boolean' ? veg : null;
}
