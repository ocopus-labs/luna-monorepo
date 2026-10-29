// CH-10: the item lines of the thermal receipt (OrderService.
// getThermalReceiptData, unchanged): each live line with its HSN and rate,
// line discount, scheme and options, in the summary's line order.
import { linePromotionAmount } from '@ocopus/domain';
import type { ReceiptData } from 'src/lib/common';
import type { OrderItem } from '../interfaces';
import type { OrderReceiptLine } from '../order-receipt';

type ThermalLine = ReceiptData['items'][number];

/**
 * QA-F1 (RCP-1): HSN/SAC and rate (tax invoices only; the summary's lines
 * are these lines, in this order).
 */
function lineTaxFields(line: OrderReceiptLine | undefined) {
  return {
    ...(line?.hsn && { hsn: line.hsn }),
    ...(line?.taxRate !== undefined && { taxRate: line.taxRate }),
  };
}

/** RX-20: printed under the line; the subtotal is net of it. */
function lineDiscountFields(item: OrderItem) {
  if (!item.lineDiscount?.amount) return {};
  return { lineTotal: item.totalPrice, lineDiscount: item.lineDiscount.amount };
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
  return {
    lineTotal: item.totalPrice,
    promotion: { name, amount: linePromotionAmount(item) },
  };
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
    price: item.basePrice,
    ...lineTaxFields(line),
    ...lineDiscountFields(item),
    ...linePromotionFields(item),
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
