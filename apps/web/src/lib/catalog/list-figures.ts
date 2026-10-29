import type { CatalogItem, ItemStockSummary } from '@ocopus/client-core';
import { m } from '@ocopus/i18n/messages';
import { cellMoneyText, countText, currencySymbol, toNumber } from '@ocopus/ui';

/**
 * Products list and product page figures (UI-4b), one value per cell:
 * the price as one figure or a range across sizes ("₹1,799–1,999"), stock
 * as "81 pcs" with "3 of 20 sold out" under it, and "Sold out" when nothing
 * is left. Whole rupees (tables never compact), the outlet's currency.
 */

/** Lowest–highest selling price over the item's variants (or its own price). */
export function priceRange(item: Pick<CatalogItem, 'price' | 'variants'>): {
  low: number;
  high: number;
} | null {
  const prices = (
    item.variants.length ? item.variants.map((v) => v.price ?? item.price) : [item.price]
  )
    .map((p) => toNumber(p))
    .filter((p): p is number => p !== null);
  if (!prices.length) return null;
  return { low: Math.min(...prices), high: Math.max(...prices) };
}

export function priceRangeText(
  item: Pick<CatalogItem, 'price' | 'variants'>,
  currency: string,
): string {
  const r = priceRange(item);
  if (!r) return '—';
  const low = cellMoneyText(r.low, currency)?.short ?? '';
  if (r.low === r.high) return low;
  const high = cellMoneyText(r.high, currency)?.short ?? '';
  const symbol = currencySymbol(currency);
  return `${low}–${symbol && high.startsWith(symbol) ? high.slice(symbol.length).trim() : high}`;
}

const PIECES = new Set(['piece', 'pc', 'pcs']);

/** A quantity with its unit: pieces as "81 pcs", other units as stored. */
export function quantityText(value: string | number, unit: string | null): string {
  const n = toNumber(value) ?? 0;
  const shown = Number.isInteger(n)
    ? countText(n)
    : n.toLocaleString('en-IN', { maximumFractionDigits: 3 });
  if (unit === null) return shown; // links in different units: no one unit
  return PIECES.has(unit) ? m.catalog_list_pcs({ count: shown }) : `${shown} ${unit}`;
}

/** The list's stock cell. */
export function stockText(
  s: ItemStockSummary,
  /** `piece` in a shop; null elsewhere (a kitchen's portions show as a plain count). */
  unit: string | null,
): {
  value: string;
  sub: string | null;
  out: boolean;
} {
  const onHand = toNumber(s.onHand) ?? 0;
  if (onHand <= 0 && s.soldOut >= s.linked) {
    return { value: m.catalog_sold_out(), sub: null, out: true };
  }
  const total = s.variants || s.linked;
  return {
    value: quantityText(onHand, unit),
    sub:
      s.soldOut > 0 && total > 1 ? m.catalog_list_sold_out_of({ count: s.soldOut, total }) : null,
    out: false,
  };
}
