import { lineMrpSaving } from '@ocopus/domain';

/** The order line fields the MRP saving reads. */
interface MrpLine {
  quantity: number;
  totalPrice: number | string;
  mrp?: number;
  taxInclusive?: boolean;
}

/**
 * CQ-16 (retail): a line's MRP to print and what it saved against it
 * (`lineMrpSaving`: tax-inclusive lines with an MRP kept at the sale).
 */
export function mrpOf(
  i: MrpLine,
  pricesIncludeTax: boolean,
): { mrp?: number; saved: number } {
  const saved = lineMrpSaving({
    mrp: i.mrp,
    quantity: i.quantity,
    totalPrice: Number(i.totalPrice) || 0,
    taxInclusive: i.taxInclusive ?? pricesIncludeTax,
  });
  return saved > 0 ? { mrp: i.mrp, saved } : { saved: 0 };
}

/** CQ-16: the line's `mrp` key, only when it saved something. */
export function mrpField(x: { mrp?: number } | undefined): { mrp?: number } {
  return x?.mrp ? { mrp: x.mrp } : {};
}
