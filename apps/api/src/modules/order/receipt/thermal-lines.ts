// CH-10: the item lines of the thermal receipt (OrderService.
// getThermalReceiptData): each live line with its HSN and rate, line
// discount, scheme and options, in the summary's line order.
import { linePromotionAmount, taxRuleInvoiceNote } from '@ocopus/domain';
import type { ReceiptData } from 'src/lib/common';
import { roundMoney } from 'src/lib/payments';
import type { OrderItem } from '../interfaces';
import type { OrderReceiptLine } from '../order-receipt';

type ThermalLine = ReceiptData['items'][number];

/**
 * QA-F1 (RCP-1): HSN/SAC and rate (tax invoices only; the summary's lines
 * are these lines, in this order). CQ-6A: and why, when a price slab set
 * the rate ("price above ₹2,500").
 */
function lineTaxFields(line: OrderReceiptLine | undefined) {
  const note =
    line?.taxRate !== undefined ? taxRuleInvoiceNote(line.taxRule) : null;
  return {
    ...(line?.hsn && { hsn: line.hsn }),
    ...(line?.taxRate !== undefined && { taxRate: line.taxRate }),
    ...(note && { taxRateNote: note }),
  };
}

/**
 * CH-FX2: what the line was charged, as the per-order receipt prints it
 * (`buildOrderReceipt`): the gross line (`totalPrice`, item + options ×
 * quantity) and its per-unit share. `@ocopus/print` prints `lineTotal`, so
 * the lines add up to the subtotal (before line discounts and schemes, which
 * print under them) also when options cost extra.
 */
function chargedFields(item: OrderItem) {
  const lineTotal = roundMoney(Number(item.totalPrice) || 0);
  const price = roundMoney(item.quantity > 0 ? lineTotal / item.quantity : 0);
  return { price, lineTotal };
}

/** RX-20: printed under the line; the subtotal is net of it. */
function lineDiscountFields(item: OrderItem) {
  if (!item.lineDiscount?.amount) return {};
  return { lineDiscount: item.lineDiscount.amount };
}

/**
 * RX-21: the scheme on the line, printed under it (the subtotal is net of
 * it), so the lines reconcile to the bill (CGST Rule 46).
 */
function linePromotionFields(item: OrderItem) {
  const schemes = item.promotions;
  if (!schemes?.length) return {};
  const name =
    schemes.find((p) => p.id === item.promotionId)?.name ?? schemes[0].name;
  return { promotion: { name, amount: linePromotionAmount(item) } };
}

function modifiersText(item: OrderItem): string | undefined {
  const m = item.modifiers;
  if (!m) return undefined;
  const names = [
    m.size?.name,
    m.spiceLevel?.name,
    ...(m.addOns?.map((a) => a.name) || []),
  ];
  return names.filter(Boolean).join(', ') || undefined;
}

function thermalLine(
  item: OrderItem,
  line: OrderReceiptLine | undefined,
): ThermalLine {
  return {
    name: item.name,
    quantity: item.quantity,
    ...chargedFields(item),
    ...lineTaxFields(line),
    ...lineDiscountFields(item),
    ...linePromotionFields(item),
    // CQ-16: the MRP kept at the sale, when above the price charged.
    ...(line?.mrp && { mrp: line.mrp }),
    modifiers: modifiersText(item),
  };
}

/** The receipt's lines: the order's live lines, beside the summary's. */
export function thermalLines(
  items: readonly OrderItem[],
  summaryLines: readonly OrderReceiptLine[],
): ThermalLine[] {
  return items
    .filter((item) => item.status !== 'cancelled')
    .map((item, i) => thermalLine(item, summaryLines[i]));
}
