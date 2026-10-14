import {
  DocumentBuilder,
  columnsFor,
  encodeEscPos,
  type PaperWidth,
  type PrintDocument,
  type PrintProfile,
} from './escpos';

/**
 * The customer receipt (bill). Pure: the caller passes the server's figures
 * (the API from the order row, a client from `GET …/orders/:id/receipt`) and
 * nothing here adds money up except a line's `quantity × price` when the
 * caller gives no `lineTotal` (the API's thermal receipt, unchanged).
 *
 * Amounts are major units (rupees), printed with `fractionDigits` decimals
 * and no currency sign, as the API's thermal receipt always printed them.
 */
export interface ReceiptData {
  businessName: string;
  businessAddress?: string;
  businessPhone?: string;
  gstin?: string;
  receiptNumber: string;
  /** BE-ORD-11 daily call number (printed as "Order: 27"). */
  callNumber?: number;
  /** AG-03: "SWIGGY #4521" for an app order, under the bill number. */
  appOrder?: string;
  tableName?: string;
  captainName?: string;
  guestCount?: number;
  items: Array<{
    name: string;
    quantity: number;
    price: number;
    modifiers?: string;
    /** The server's line total. Without it the line prints `quantity × price`. */
    lineTotal?: number;
  }>;
  subtotal: number;
  /** Service charge, delivery fee: after the subtotal, before the tax lines. */
  charges?: Array<{ label: string; amount: number }>;
  taxBreakdown?: Array<{ name: string; amount: number }>;
  /** AG-03: the s.9(5) line printed in place of GST on an app order. */
  taxNote?: string;
  discount?: { label: string; amount: number };
  /** Several discount lines (coupon, manual, points); used instead of `discount`. */
  discounts?: Array<{ label: string; amount: number }>;
  total: number;
  paymentMethod: string;
  amountPaid: number;
  change?: number;
  /** Tips on top of the bill (card/UPI). */
  tips?: number;
  /** Still owed (a part-paid bill). */
  balanceDue?: number;
  timestamp: Date | string;
  /** Default 2 (INR). */
  fractionDigits?: number;
}

export interface LayoutOptions {
  /** Default 80. */
  paperWidth?: PaperWidth;
  /**
   * The date/time text. Default: the host's `toLocaleDateString()` +
   * `toLocaleTimeString()`, which is what the API has always printed; clients
   * pass the business's timezone.
   */
  formatTimestamp?: (at: Date) => string;
}

export const defaultTimestamp = (at: Date): string =>
  `${at.toLocaleDateString()} ${at.toLocaleTimeString()}`;

export function receiptDocument(data: ReceiptData, options: LayoutOptions = {}): PrintDocument {
  const cols = columnsFor(options.paperWidth);
  const fmt = options.formatTimestamp ?? defaultTimestamp;
  const digits = data.fractionDigits ?? 2;
  const money = (n: number) => n.toFixed(digits);
  const at = data.timestamp instanceof Date ? data.timestamp : new Date(data.timestamp);
  const doc = new DocumentBuilder(cols);

  doc.align('center').bold(true).line(data.businessName).bold(false);
  if (data.businessAddress) doc.line(data.businessAddress);
  if (data.businessPhone) doc.line(`Ph: ${data.businessPhone}`);
  if (data.gstin) doc.line(`GSTIN: ${data.gstin}`);

  doc.rule('═').align('left').line(`Bill #: ${data.receiptNumber}`);
  // BE-ORD-11: the number the counter calls out.
  if (data.callNumber) doc.line(`Order: ${data.callNumber}`);
  if (data.appOrder) doc.bold(true).line(data.appOrder).bold(false);
  if (data.tableName) doc.line(`Table: ${data.tableName}`);
  if (data.captainName) doc.line(`Captain: ${data.captainName}`);
  if (data.guestCount) doc.line(`Guests: ${data.guestCount}`);
  doc.line(`Date: ${fmt(at)}`).rule();

  for (const item of data.items) {
    const total = money(item.lineTotal ?? item.quantity * item.price);
    doc.pair(`${item.quantity}x ${item.name}`, total);
    if (item.modifiers) doc.line(`   ${item.modifiers}`);
  }
  doc.rule();

  doc.pair('Subtotal', money(data.subtotal));
  for (const c of data.charges ?? []) doc.pair(c.label, money(c.amount));
  for (const tax of data.taxBreakdown ?? []) doc.pair(tax.name, money(tax.amount));
  if (data.taxNote) doc.line(data.taxNote);
  const discounts = data.discounts ?? (data.discount ? [data.discount] : []);
  for (const d of discounts) doc.pair(d.label, `-${money(d.amount)}`);

  doc
    .rule()
    .bold(true)
    .pair('TOTAL', money(data.total))
    .bold(false)
    .pair(`Paid (${data.paymentMethod})`, money(data.amountPaid));
  if (data.change && data.change > 0) doc.pair('Change', money(data.change));
  if (data.tips && data.tips > 0) doc.pair('Tips', money(data.tips));
  if (data.balanceDue && data.balanceDue > 0) {
    doc.bold(true).pair('Balance due', money(data.balanceDue)).bold(false);
  }

  doc.rule().align('center').line('Thank you! Visit again.').rule('═').newline().newline().cut();
  return doc.build();
}

/** ESC/POS bytes for a receipt. */
export function encodeReceipt(
  data: ReceiptData,
  options: LayoutOptions & PrintProfile = {},
): Uint8Array {
  return encodeEscPos(receiptDocument(data, options), options);
}
