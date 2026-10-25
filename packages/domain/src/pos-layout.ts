import { BUSINESS_TYPES } from './business-types';
import type { OrderType } from './orders';

/**
 * RX-19 (retail-plan §2.2): how the till is laid out for a business type.
 *
 * - `kitchen`: the food till. Order types come from the enabled features
 *   (dine-in with `tables`, takeaway, counter paid now), KOTs print, app
 *   orders can be keyed in. Every type but retail keeps it: nothing about a
 *   salon's or a gym's till changes here.
 * - `counter`: the shop till. Every sale is a counter sale (the order type is
 *   fixed, no picker), nothing goes to a kitchen (no KOT, no "print KOT on
 *   create", no Swiggy/Zomato), the search box takes a SKU or a style code
 *   as well as a name or barcode, each cart line shows its SKU, the tax
 *   invoice prints its number as a Code128 barcode for the return lookup,
 *   and the till offers Return.
 *
 * Data only: the API never reads it to refuse anything (a counter order is
 * already kitchen-free, `ORDER_TYPE_FULFILMENT`); the web till and the
 * receipt printers read it to decide what to offer.
 */
export type PosLayoutKind = 'kitchen' | 'counter';

export interface PosLayout {
  readonly kind: PosLayoutKind;
  /** The only order type the till offers; `null` = from the enabled features. */
  readonly fixedOrderType: OrderType | null;
  /** KOT printing, "print KOT on create" and app (aggregator) orders on the till. */
  readonly kitchen: boolean;
  /** The search box also matches a SKU (exact) or a style code (prefix). */
  readonly codeSearch: boolean;
  /** Each cart line shows its SKU (the variant's, else the item's). */
  readonly cartShowsSku: boolean;
  /** The tax invoice prints its number as a Code128 barcode (return lookup). */
  readonly invoiceBarcode: boolean;
  /** The till's rail offers Return (the return sheet, bill found by scan). */
  readonly returnsOnTill: boolean;
  /** RX-20: each cart line can take its own discount (before the bill's). */
  readonly lineDiscounts: boolean;
  /** RX-20: the sale (and each line) can name its salesperson; commission follows. */
  readonly salesperson: boolean;
}

const KITCHEN_LAYOUT: PosLayout = {
  kind: 'kitchen',
  fixedOrderType: null,
  kitchen: true,
  codeSearch: false,
  cartShowsSku: false,
  invoiceBarcode: false,
  returnsOnTill: false,
  lineDiscounts: false,
  salesperson: false,
};

const COUNTER_LAYOUT: PosLayout = {
  kind: 'counter',
  fixedOrderType: 'counter',
  kitchen: false,
  codeSearch: true,
  cartShowsSku: true,
  invoiceBarcode: true,
  returnsOnTill: true,
  lineDiscounts: true,
  salesperson: true,
};

/** Business types whose till is the shop counter. */
export const COUNTER_LAYOUT_BUSINESS_TYPES: readonly string[] = [BUSINESS_TYPES.RETAIL];

/** The till layout for a business type; an unknown or missing type keeps the food till. */
export function posLayoutFor(businessType: string | null | undefined): PosLayout {
  const t = (businessType ?? '').toLowerCase();
  return COUNTER_LAYOUT_BUSINESS_TYPES.includes(t) ? COUNTER_LAYOUT : KITCHEN_LAYOUT;
}
