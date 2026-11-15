import type { PosVariant } from '@ocopus/client-core';
import { m } from '@ocopus/i18n/messages';
import { countText } from '@ocopus/ui';

/**
 * CQ-20 (V-29): what the till's size / colour picker says under a variant,
 * so the salesman sees "2 left in S" before promising it: "Not today",
 * "Out · ₹1,299", "2 left · ₹1,299", or the price when the count isn't
 * known (no stock link, offline). `out` still sells (the till confirms, D5).
 */
export function variantPickDetail(
  v: Pick<PosVariant, 'isAvailable'>,
  price: string,
  stock: { out: boolean; left: number | null },
): { detail: string; out: boolean } {
  if (!v.isAvailable) return { detail: m.pos_mod_not_today(), out: false };
  if (stock.out || stock.left === 0) return { detail: m.pos_mod_out_price({ price }), out: true };
  if (stock.left === null) return { detail: price, out: false };
  return { detail: m.pos_variant_left_price({ count: countText(stock.left), price }), out: false };
}
