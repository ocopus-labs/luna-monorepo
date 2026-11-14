import {
  DocumentBuilder,
  columnsFor,
  encodeEscPos,
  printableText,
  type PaperWidth,
  type PrintDocument,
  type PrintProfile,
} from './escpos';

/**
 * The customer receipt (bill). Pure: the caller passes the server's figures
 * (the API from the order row, a client from `GET …/orders/:id/receipt`) and
 * nothing here adds money up except a line's `quantity × price` when the
 * caller gives no `lineTotal` (every caller now gives it: CH-FX2 made the
 * API's thermal receipt pass the charged line, options included).
 *
 * Amounts are major units (rupees), printed with `fractionDigits` decimals
 * and no currency sign, as the API's thermal receipt always printed them.
 */
export interface ReceiptData {
  businessName: string;
  businessAddress?: string;
  businessPhone?: string;
  gstin?: string;
  /**
   * CQ-16: a food business's 14-digit FSSAI licence or registration number
   * (FSSAI order of 8 June 2021: on every bill from 1 Oct 2021), printed as
   * "FSSAI Lic. No. …" under the GSTIN. Absent for other businesses.
   */
  fssai?: string;
  /**
   * CQ-16: the customer attached to the bill: their name and the last four
   * digits of their phone (never the whole number: a bill is a staff-facing
   * print as much as the customer's copy).
   */
  customer?: ReceiptCustomer;
  /**
   * QA-F1 (RCP-1): the document's title, printed under the seller's details:
   * `TAX INVOICE` for a GST-registered seller's invoiced sale (CGST Act s.31,
   * Rule 46), `BILL OF SUPPLY` for a composition dealer (Rule 49). Absent on
   * an unregistered seller's bill and on a provisional bill.
   */
  documentTitle?: string;
  receiptNumber: string;
  /**
   * OFF-05a (offline-write-brief §7.4, §18.2a item 2): the tax invoice's
   * dates, already formatted in the business time zone. `supplyDate` (the
   * time of supply of money a device took offline) is given only when it
   * falls on another day: the cloud dates the invoice at sync.
   */
  invoiceDates?: { invoiceDate: string; supplyDate?: string };
  /** BE-ORD-11 daily call number (printed as "Order: 27"). */
  callNumber?: number;
  /** AG-03: "SWIGGY #4521" for an app order, under the bill number. */
  appOrder?: string;
  tableName?: string;
  captainName?: string;
  /** RX-20: the sale's salespeople, first names ("Priya, Arun"). */
  salesperson?: string;
  guestCount?: number;
  items: Array<{
    name: string;
    quantity: number;
    price: number;
    modifiers?: string;
    /** The server's line total. Without it the line prints `quantity × price`. */
    lineTotal?: number;
    /**
     * i18n PR 3 (decision D1): the item's name in the local language, printed
     * on its own line under the English one. Only when the menu has a
     * translation that differs from `name`; the English line, its amount and
     * every statutory field stay as they are.
     */
    localName?: string;
    /**
     * RX-20: what the line's own discount took off `lineTotal` (the gross
     * line), printed under it; the subtotal is net of it.
     */
    lineDiscount?: number;
    /**
     * RX-21: the scheme on the line and what schemes took off `lineTotal`,
     * printed under it (before the line discount); the subtotal is net of it.
     */
    promotion?: { name: string; amount: number };
    /**
     * QA-F1 (RCP-1, CGST Rule 46): the line's HSN/SAC and GST rate
     * (percent), printed under it on a tax invoice.
     */
    hsn?: string;
    taxRate?: number;
    /**
     * CQ-6A: why the line has that rate, when a price slab set it
     * ("price above ₹2,500"; `@ocopus/domain` `taxRuleInvoiceNote`), printed
     * beside the rate. The rupee prints as `Rs.` on text printers.
     */
    taxRateNote?: string;
    /**
     * CQ-16: the per-unit MRP kept at the sale, printed under the line
     * ("MRP 1,499.00") when it is above what the line charged per unit.
     */
    mrp?: number;
  }>;
  subtotal: number;
  /** Service charge, delivery fee: after the subtotal, before the tax lines. */
  charges?: Array<{ label: string; amount: number }>;
  taxBreakdown?: Array<{ name: string; amount: number }>;
  /** AG-03: the s.9(5) line printed in place of GST on an app order. */
  taxNote?: string;
  /**
   * TAX-2: some line prices included their GST. `taxBreakdown` is then
   * printed under the total as what the bill contains (taxable value first),
   * and only the GST added on top (`taxAdded`, tax-exclusive lines of a
   * mixed bill) is printed before the total.
   */
  taxInclusive?: {
    /** Σ taxable value of the bill's lines (and a taxed delivery fee). */
    taxableValue: number;
    /** GST added on top of the prices (0 when every price included it). */
    taxAdded: number;
  };
  /**
   * QA-F1 (RCP-1, CGST Rule 46): the tax invoice's GST by rate: the taxable
   * value at each rate and each head's own rate and amount (CGST 2.5% +
   * SGST 2.5%, or IGST 5%). Printed after the payments.
   */
  gstSummary?: Array<{
    rate: number;
    taxableValue: number;
    components: Array<{ name: string; rate: number; amount: number }>;
  }>;
  discount?: { label: string; amount: number };
  /** Several discount lines (coupon, manual, points); used instead of `discount`. */
  discounts?: Array<{ label: string; amount: number }>;
  total: number;
  paymentMethod: string;
  amountPaid: number;
  /**
   * QA-F1 (RCP-2/3): each tender with its printed word (`Cash`, `On
   * account`, `Return credit`). When given it replaces the one
   * `Paid (method)` line: money paid prints as `Paid by …`, a bill put on
   * the customer's account as `On account` (it was not paid).
   */
  tenders?: Array<{ label: string; amount: number; onAccount?: boolean }>;
  /** QA-F1 (RCP-3): the bill was put on account; the customer's due date. */
  dueDate?: string;
  change?: number;
  /** Tips on top of the bill (card/UPI). */
  tips?: number;
  /** CQ-16 (retail): what the bill saved against the MRPs, printed under the total. */
  youSaved?: number;
  /** Still owed (a part-paid bill). */
  balanceDue?: number;
  timestamp: Date | string;
  /** Default 2 (INR). */
  fractionDigits?: number;
  /** i18n PR 3: the thank-you line in the local language, under the English one. */
  localThanks?: string;
  /**
   * CQ-26: the loyalty points this bill earned and the customer's balance
   * right after, printed above the thank-you line. Absent when the bill
   * earned nothing (no customer, the programme off, nothing settled).
   */
  loyalty?: { pointsEarned: number; pointsBalance: number };
  /**
   * RX-24: the e-invoice the IRP registered for this tax invoice (B2B):
   * IRN, acknowledgement and the signed QR, printed under the totals. Only
   * for an IRN that stands (not cancelled); `signedQrCode` null prints the
   * IRN alone (recorded before Luna kept the QR).
   */
  einvoice?: {
    irn: string;
    ackNo?: string | null;
    /** Already formatted (India time). */
    ackDate?: string | null;
    signedQrCode?: string | null;
  };
  /**
   * RX-25: the e-way bill the portal issued for this tax invoice: number,
   * date and validity (already formatted, India time), printed under the
   * e-invoice block. Never on a provisional bill.
   */
  ewayBill?: {
    number: string;
    date?: string | null;
    validUntil?: string | null;
  };
  /**
   * OFF-04 (offline-write-brief §7.3, §7.4): a provisional bill printed
   * offline. It says "not a tax invoice", carries the device reference
   * (`A1-0042`) instead of a bill number, and never an invoice number.
   */
  /**
   * RX-19 (retail-plan §2.3): the tax invoice number, printed as a Code 128
   * barcode (and its text) at the foot of the bill, so the return sheet can
   * scan the bill back. Retail layouts only (`posLayoutFor(type).invoiceBarcode`);
   * never on a provisional bill. Left out on 58 mm when it can't fit.
   */
  invoiceBarcode?: string;
  provisional?: {
    reference: string;
    /** Printed under the totals (default: where the tax invoice will be). */
    note?: string;
    /** Reprinted after a void or a change (§4.5). */
    revised?: boolean;
  };
}

/** CQ-16: the customer on a bill: name, and the last four phone digits. */
export interface ReceiptCustomer {
  name: string;
  phoneLast4?: string;
}

/** CQ-16: `Customer: Priya S., Ph ******3210` (the phone always masked). */
export function receiptCustomerLine(c: ReceiptCustomer): string {
  const phone = c.phoneLast4 ? `Ph ******${c.phoneLast4}` : null;
  return `Customer: ${[c.name, phone].filter(Boolean).join(', ')}`;
}

/** CQ-16: `FSSAI Lic. No. 10021022000123`. */
export function receiptFssaiLine(fssai: string): string {
  return `FSSAI Lic. No. ${fssai}`;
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

/** `5%`, `2.5%`, `0.25%`: a GST rate as printed (no trailing zeros). */
export function percent(rate: number): string {
  return `${Number((Math.round(rate * 1000) / 1000).toFixed(3))}%`;
}

export const defaultTimestamp = (at: Date): string =>
  `${at.toLocaleDateString()} ${at.toLocaleTimeString()}`;

const points = (n: number) => `${n.toLocaleString('en-IN')} pt${n === 1 ? '' : 's'}`;

/**
 * CQ-26: what the bill earned and the balance after, above the thank-you
 * line; nothing on a provisional bill or one that earned no points.
 */
function loyaltySection(doc: DocumentBuilder, data: ReceiptData): void {
  const l = data.provisional ? undefined : data.loyalty;
  if (!l?.pointsEarned || l.pointsEarned < 0) return;
  doc.rule().align('left');
  doc.pair('Points earned', points(l.pointsEarned));
  doc.pair('Points balance', points(l.pointsBalance));
}

/**
 * QA-F1 HSN | rate under a line; CQ-6A: with the slab reason after the rate
 * ("GST 18% (price above Rs.2,500)"), on its own line when both don't fit.
 */
function taxRateLines(
  doc: DocumentBuilder,
  taxLine: string,
  note: string | undefined,
  cols: number,
): void {
  if (!note) {
    doc.line(taxLine);
    return;
  }
  const joined = `${taxLine} (${note})`;
  if (printableText(joined).length <= cols) doc.line(joined);
  else doc.line(taxLine).line(`   (${note})`);
}

/** The seller: name, address, phone, GSTIN, (CQ-16) FSSAI and the document title. */
function sellerBlock(doc: DocumentBuilder, data: ReceiptData): void {
  doc.align('center').bold(true).line(data.businessName).bold(false);
  if (data.businessAddress) doc.line(data.businessAddress);
  if (data.businessPhone) doc.line(`Ph: ${data.businessPhone}`);
  if (data.gstin) doc.line(`GSTIN: ${data.gstin}`);
  if (data.fssai) doc.line(receiptFssaiLine(data.fssai));
  if (data.documentTitle && !data.provisional) {
    doc.bold(true).line(data.documentTitle).bold(false);
  }
}

/** Call number, app order, table, who served it and (CQ-16) the customer. */
function servedLines(doc: DocumentBuilder, data: ReceiptData): void {
  // BE-ORD-11: the number the counter calls out.
  if (data.callNumber) doc.line(`Order: ${data.callNumber}`);
  if (data.appOrder) doc.bold(true).line(data.appOrder).bold(false);
  if (data.tableName) doc.line(`Table: ${data.tableName}`);
  if (data.captainName) doc.line(`Captain: ${data.captainName}`);
  if (data.salesperson) doc.line(`Salesperson: ${data.salesperson}`);
  if (data.guestCount) doc.line(`Guests: ${data.guestCount}`);
  if (data.customer?.name) doc.line(receiptCustomerLine(data.customer));
}

type ReceiptItem = ReceiptData['items'][number];

/** One line of the bill and what prints under it. */
function itemLines(
  doc: DocumentBuilder,
  item: ReceiptItem,
  money: (n: number) => string,
  cols: number,
): void {
  const charged = item.lineTotal ?? item.quantity * item.price;
  doc.pair(`${item.quantity}x ${item.name}`, money(charged));
  if (item.localName && item.localName !== item.name) doc.line(`   ${item.localName}`);
  if (item.modifiers) doc.line(`   ${item.modifiers}`);
  mrpLine(doc, item, charged, money);
  lineDeductions(doc, item, money);
  lineTax(doc, item, cols);
}

/** CQ-16: the MRP kept at the sale, when above what the line charged. */
function mrpLine(
  doc: DocumentBuilder,
  item: ReceiptItem,
  charged: number,
  money: (n: number) => string,
): void {
  const mrp = item.mrp ?? 0;
  if (mrp * item.quantity > charged) doc.line(`   MRP ${money(mrp)}`);
}

/** RX-21 scheme and RX-20 line discount under the line. */
function lineDeductions(
  doc: DocumentBuilder,
  item: ReceiptItem,
  money: (n: number) => string,
): void {
  const promo = item.promotion;
  if (promo && promo.amount > 0) doc.pair(`   ${promo.name || 'Offer'}`, `-${money(promo.amount)}`);
  const off = item.lineDiscount ?? 0;
  if (off > 0) doc.pair('   Line discount', `-${money(off)}`);
}

/** QA-F1 HSN | rate under the line (CQ-6A slab note beside it). */
function lineTax(doc: DocumentBuilder, item: ReceiptItem, cols: number): void {
  const taxLine = [
    item.hsn ? `HSN ${item.hsn}` : null,
    item.taxRate !== undefined ? `GST ${percent(item.taxRate)}` : null,
  ].filter(Boolean);
  if (taxLine.length) taxRateLines(doc, `   ${taxLine.join(' | ')}`, item.taxRateNote, cols);
}

/** CQ-16 (retail): what the MRPs saved, under the payments. */
function savedLine(
  doc: DocumentBuilder,
  saved: number | undefined,
  money: (n: number) => string,
): void {
  if (saved && saved > 0) doc.bold(true).pair('You saved', money(saved)).bold(false);
}

export function receiptDocument(data: ReceiptData, options: LayoutOptions = {}): PrintDocument {
  const cols = columnsFor(options.paperWidth);
  const fmt = options.formatTimestamp ?? defaultTimestamp;
  const digits = data.fractionDigits ?? 2;
  const money = (n: number) => n.toFixed(digits);
  const at = data.timestamp instanceof Date ? data.timestamp : new Date(data.timestamp);
  const doc = new DocumentBuilder(cols);

  sellerBlock(doc, data);

  if (data.provisional) {
    // OFF-04 (offline-write-brief §7.3 option A): never a tax invoice, never
    // an invoice number; the cloud numbers the invoice at sync.
    doc
      .rule('═')
      .bold(true)
      .line('BILL - NOT A TAX INVOICE')
      .bold(false)
      .rule('═')
      .align('left')
      .line(`Ref: ${data.provisional.reference}`);
  } else {
    doc.rule('═').align('left').line(`Bill #: ${data.receiptNumber}`);
    if (data.invoiceDates) {
      doc.line(`Invoice date: ${data.invoiceDates.invoiceDate}`);
      if (data.invoiceDates.supplyDate) doc.line(`Date of supply: ${data.invoiceDates.supplyDate}`);
    }
  }
  servedLines(doc, data);
  doc.line(`Date: ${fmt(at)}`).rule();

  for (const item of data.items) itemLines(doc, item, money, cols);
  doc.rule();

  doc.pair('Subtotal', money(data.subtotal));
  for (const c of data.charges ?? []) doc.pair(c.label, money(c.amount));
  if (data.taxInclusive) {
    if (data.taxInclusive.taxAdded > 0) doc.pair('GST added', money(data.taxInclusive.taxAdded));
  } else {
    for (const tax of data.taxBreakdown ?? []) doc.pair(tax.name, money(tax.amount));
  }
  if (data.taxNote) doc.line(data.taxNote);
  const discounts = data.discounts ?? (data.discount ? [data.discount] : []);
  for (const d of discounts) doc.pair(d.label, `-${money(d.amount)}`);

  doc.rule().bold(true).pair('TOTAL', money(data.total)).bold(false);
  if (data.tenders?.length) {
    for (const t of data.tenders) {
      doc.pair(t.onAccount ? t.label : `Paid by ${t.label}`, money(t.amount));
    }
  } else {
    doc.pair(`Paid (${data.paymentMethod})`, money(data.amountPaid));
  }
  if (data.dueDate) doc.bold(true).line(`On account, due ${data.dueDate}`).bold(false);
  if (data.change && data.change > 0) doc.pair('Change', money(data.change));
  if (data.tips && data.tips > 0) doc.pair('Tips', money(data.tips));
  if (data.balanceDue && data.balanceDue > 0) {
    doc.bold(true).pair('Balance due', money(data.balanceDue)).bold(false);
  }
  savedLine(doc, data.youSaved, money);
  if (data.gstSummary?.length && !data.provisional) {
    // QA-F1 (RCP-1): CGST Rule 46: the taxable value and each head's rate
    // and amount, per rate. It is TAX-2's "prices include GST" block too.
    doc.rule().line(data.taxInclusive ? 'Prices include GST' : 'GST summary');
    for (const g of data.gstSummary) {
      doc.pair(`Taxable @ ${percent(g.rate)}`, money(g.taxableValue));
      for (const c of g.components) doc.pair(`   ${c.name} ${percent(c.rate)}`, money(c.amount));
    }
  } else if (data.taxInclusive) {
    // TAX-2: the tax inside the prices, as CGST Rule 46 wants it on the
    // invoice: taxable value, then each head.
    doc.rule().line('Prices include GST');
    doc.pair('Taxable value', money(data.taxInclusive.taxableValue));
    for (const tax of data.taxBreakdown ?? []) doc.pair(tax.name, money(tax.amount));
  }

  if (data.einvoice && !data.provisional) {
    // RX-24 (CGST Rule 48(4)): the IRP's signed QR, with the IRN and
    // acknowledgement as text.
    const e = data.einvoice;
    // The 64-character IRN in two halves, so it never wraps mid-way on 58 mm.
    doc.rule().align('left').line('IRN:').line(e.irn.slice(0, 32)).line(e.irn.slice(32));
    if (e.ackNo) doc.line(`Ack No: ${e.ackNo}`);
    if (e.ackDate) doc.line(`Ack Date: ${e.ackDate}`);
    if (e.signedQrCode) doc.align('center').qr(e.signedQrCode).align('left');
  }

  if (data.ewayBill && !data.provisional) {
    // RX-25: the e-way bill that moves these goods.
    const w = data.ewayBill;
    doc.rule().align('left').line(`E-way bill: ${w.number}`);
    if (w.date) doc.line(`EWB Date: ${w.date}`);
    if (w.validUntil) doc.line(`Valid until: ${w.validUntil}`);
  }

  if (data.provisional) {
    doc.rule().align('center');
    if (data.provisional.revised) doc.bold(true).line('REVISED').bold(false);
    doc.line(
      data.provisional.note ??
        'Not a tax invoice. Your tax invoice will be available at the counter.',
    );
  }
  loyaltySection(doc, data);
  doc.rule().align('center').line('Thank you! Visit again.');
  if (data.localThanks) doc.line(data.localThanks);
  if (data.invoiceBarcode && !data.provisional) {
    doc.newline().barcode(data.invoiceBarcode).line(data.invoiceBarcode);
  }
  doc.rule('═').newline().newline().cut();
  return doc.build();
}

/**
 * QA-F1 (RCP-1): the printed title for the server's `documentKind`:
 * `TAX INVOICE` (CGST Act s.31, Rule 46) or `BILL OF SUPPLY` (s.31(3)(c),
 * Rule 49); nothing for a bill that is no GST document.
 */
export function receiptDocumentTitle(kind: string | null | undefined): string | undefined {
  if (kind === 'tax_invoice') return 'TAX INVOICE';
  if (kind === 'bill_of_supply') return 'BILL OF SUPPLY';
  return undefined;
}

/** QA-F1 (RCP-3): an on-account due date (`YYYY-MM-DD`) as printed, `26/11/2026`. */
export function receiptDueDate(day: string): string {
  const [y, mo, d] = day.slice(0, 10).split('-');
  return y && mo && d ? `${d}/${mo}/${y}` : day;
}

/** `31/03/2027` for `at` in `timeZone` (the business zone). */
export function receiptDate(at: Date | string, timeZone: string): string {
  const d = at instanceof Date ? at : new Date(at);
  return new Intl.DateTimeFormat('en-GB', {
    timeZone,
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
  }).format(d);
}

/**
 * OFF-05a: the dates a tax invoice prints, in the business zone. Null until
 * the order has an invoice number and date. `suppliedAt` is the order's time
 * of supply when it is earlier than the invoice (money a device took
 * offline, invoiced at sync: the tax period follows it); it is printed as
 * the date of supply only when it falls on another day than the invoice.
 */
export function receiptInvoiceDates(
  order: {
    invoiceNumber?: string | null;
    invoicedAt?: Date | string | null;
    suppliedAt?: Date | string | null;
  },
  timeZone: string,
): ReceiptData['invoiceDates'] | undefined {
  if (!order.invoiceNumber || !order.invoicedAt) return undefined;
  const invoiceDate = receiptDate(order.invoicedAt, timeZone);
  const supplyDate = order.suppliedAt ? receiptDate(order.suppliedAt, timeZone) : undefined;
  return supplyDate && supplyDate !== invoiceDate ? { invoiceDate, supplyDate } : { invoiceDate };
}

/** ESC/POS bytes for a receipt. */
export function encodeReceipt(
  data: ReceiptData,
  options: LayoutOptions & PrintProfile = {},
): Uint8Array {
  return encodeEscPos(receiptDocument(data, options), options);
}
