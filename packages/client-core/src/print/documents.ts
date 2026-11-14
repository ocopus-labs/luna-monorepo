import type { LunaLocale } from '@ocopus/i18n';
import {
  isOnAccountMethod,
  printedPaymentMethod,
  taxRuleInvoiceNote,
} from '@ocopus/domain/browser';
import {
  receiptDocumentTitle,
  receiptDueDate,
  receiptInvoiceDates,
  type KotData,
  type ReceiptData,
} from '@ocopus/print';
import { currencyMinorDigits, fromMinorUnits } from '../format/money';
import type { PosKot, PosReceipt } from '../pos/documents';
import { callNumber } from '../pos/till';
import { localThanks, printedOrderType, translatedName, withoutLabel } from './labels';
import type { KotLine } from './routing';

/**
 * QA-F1 (RCP-1): a tax invoice line's HSN and rate; CQ-6A: and why a
 * slab-rated line has its rate ("price above ₹2,500"), beside the rate.
 */
function invoiceLineTax(l: { hsn?: string; taxRate?: number; taxRule?: string }) {
  if (l.taxRate === undefined) return l.hsn ? { hsn: l.hsn } : {};
  const note = taxRuleInvoiceNote(l.taxRule);
  return {
    ...(l.hsn && { hsn: l.hsn }),
    taxRate: l.taxRate,
    ...(note && { taxRateNote: note }),
  };
}

/**
 * The server's documents as `@ocopus/print` input. Every figure is the
 * server's (`GET …/orders/:id/receipt`, `POST …/print-kot`): amounts are
 * converted from minor units, never added up here (the one exception is
 * the change, which is the sum of the server's per-payment change, as the
 * API's own thermal receipt does).
 */

export interface KotDocumentOptions {
  /** "Dine in" for `dine_in`. */
  readonly orderTypeLabel: string;
  /** This ticket's lines (one station's) and header; default: the whole KOT. */
  readonly items?: readonly KotLine[];
  readonly stationNames?: readonly string[];
  readonly businessName?: string | null;
  /**
   * i18n PR 3: the ticket's language (the printer's, else the device's). It
   * words the order type and the removals, and picks the menu's name in that
   * language when there is one. Absent: the line's own `details` and
   * `orderTypeLabel`, as before.
   */
  readonly locale?: LunaLocale;
}

export function kotDataFromPosKot(kot: PosKot, options: KotDocumentOptions): KotData {
  return {
    businessName: options.businessName ?? null,
    stationNames: options.stationNames ?? [],
    header: kot.appHeader,
    isReprint: kot.isReprint,
    round: kot.round,
    ...(kot.kind === 'void' && { kind: 'void' as const }),
    callNumber: kot.callLabel || callNumber(kot),
    orderNumber: kot.orderNumber,
    orderType:
      (options.locale && printedOrderType(kot.orderType, options.locale)) || options.orderTypeLabel,
    tableName: kot.tableNumber,
    tableQrPin: kot.tableQrPin,
    staffName: kot.staffName,
    timestamp: kot.printedAt,
    items: (options.items ?? kot.items).map((i) => {
      const locale = options.locale;
      const worded = locale && i.picks && i.removals;
      return {
        quantity: i.quantity,
        name: (locale && translatedName(i.translations, locale)) || i.name,
        details: worded
          ? [...i.picks!, ...i.removals!.map((r) => withoutLabel(r, locale))]
          : i.details,
        note: i.note,
      };
    }),
  };
}

export interface ReceiptDocumentOptions {
  /** The business zone (invoice and supply dates). Default `Asia/Kolkata`. */
  readonly timeZone?: string;
  /**
   * i18n PR 3 (decision D1): the language of the bill's added local line, or
   * null/`en` for none. Only lines are added (item names the menu has in it,
   * the thank-you); the English body, amounts, GSTIN, bill and invoice
   * numbers and tax lines are untouched.
   */
  readonly localLocale?: LunaLocale | null;
}

/** Minor units → a major-unit number, exactly (via the decimal string). */
function major(minor: bigint, currency: string): number {
  return Number(fromMinorUnits(minor, currency));
}

/**
 * RX-48: a gift voucher tender prints its number and what is left on it
 * (`Gift voucher GV-0003, left 200.00`), store credit what is left in the
 * wallet. Bills stay English (i18n D1). Never the voucher's code.
 */
function storedValueTenderLabel(
  p: { method: string; storedValue?: { voucherNumber: string | null; leftMinor: bigint } | null },
  currency: string,
): string {
  const word = printedPaymentMethod(p.method);
  const sv = p.storedValue;
  if (!sv) return word;
  const left = fromMinorUnits(sv.leftMinor, currency);
  return sv.voucherNumber ? `${word} ${sv.voucherNumber}, left ${left}` : `${word}, left ${left}`;
}

/**
 * What only the whole bill prints (a split share doesn't): the e-invoice,
 * the e-way bill and (CQ-26) the points it earned.
 */
function wholeBillExtras(r: PosReceipt): Pick<ReceiptData, 'einvoice' | 'ewayBill' | 'loyalty'> {
  if (r.splitOf) return {};
  return {
    ...(r.einvoice && { einvoice: r.einvoice }),
    ...(r.ewayBill && { ewayBill: r.ewayBill }),
    ...(r.loyalty && { loyalty: r.loyalty }),
  };
}

/**
 * CQ-16: a food business's FSSAI number (on every bill, a share too) and
 * the customer's name with the last four phone digits.
 */
function billParties(r: PosReceipt): Pick<ReceiptData, 'fssai' | 'customer'> {
  const c = r.customer;
  return {
    ...(r.business.fssai && { fssai: r.business.fssai }),
    ...(c && { customer: { name: c.name, ...(c.phoneLast4 && { phoneLast4: c.phoneLast4 }) } }),
  };
}

/** CQ-16: the line's MRP kept at the sale. */
function lineMrp(l: PosReceipt['lines'][number], m: (v: bigint) => number): { mrp?: number } {
  return l.mrpMinor ? { mrp: m(l.mrpMinor) } : {};
}

/** CQ-16 (retail): what the MRPs saved. */
function savedOf(r: PosReceipt, m: (v: bigint) => number): { youSaved?: number } {
  return r.youSavedMinor ? { youSaved: m(r.youSavedMinor) } : {};
}

export function receiptDataFromPosReceipt(
  r: PosReceipt,
  options: ReceiptDocumentOptions = {},
): ReceiptData {
  const { timeZone = 'Asia/Kolkata', localLocale = null } = options;
  const local = localLocale && localLocale !== 'en' ? localLocale : null;
  const thanks = local ? localThanks(local) : null;
  const c = r.currency;
  const m = (v: bigint) => major(v, c);
  const settled = r.payments.filter((p) => p.status !== 'failed' && p.status !== 'cancelled');
  const methods = [...new Set(settled.map((p) => printedPaymentMethod(p.method)))];
  // QA-F1 (RCP-1): only the whole bill is the tax invoice (a split share isn't).
  const documentTitle = r.splitOf ? undefined : receiptDocumentTitle(r.documentKind);
  const taxInvoice = !r.splitOf && r.documentKind === 'tax_invoice';
  const change = settled.reduce((s, p) => s + (p.changeMinor ?? 0n), 0n);
  const discounts = r.discounts.map((d) => ({ label: d.label, amount: m(d.amountMinor) }));
  if (r.pointsDiscountMinor > 0n) {
    discounts.push({ label: `Points (${r.pointsRedeemed})`, amount: m(r.pointsDiscountMinor) });
  }
  const charges: { label: string; amount: number }[] = [];
  if (r.serviceChargeMinor > 0n)
    charges.push({ label: 'Service charge', amount: m(r.serviceChargeMinor) });
  if (r.deliveryFeeMinor > 0n)
    charges.push({ label: 'Delivery fee', amount: m(r.deliveryFeeMinor) });
  return {
    businessName: r.business.name,
    ...(r.business.address && { businessAddress: r.business.address }),
    ...(r.business.phone && { businessPhone: r.business.phone }),
    ...(r.business.gstin && { gstin: r.business.gstin }),
    ...billParties(r),
    ...(documentTitle && { documentTitle }),
    ...(taxInvoice &&
      r.gstSummary?.length && {
        gstSummary: r.gstSummary.map((g) => ({
          rate: g.rate,
          taxableValue: m(g.taxableValueMinor),
          components: g.components.map((c) => ({
            name: c.name,
            rate: c.rate,
            amount: m(c.amountMinor),
          })),
        })),
      }),
    // QA P2-1: a split share's receipt names its share (no invoice number:
    // the tax invoice is the whole bill).
    receiptNumber: r.splitOf
      ? `${r.orderNumber} · Split ${r.splitOf.part}${r.splitOf.parts ? `/${r.splitOf.parts}` : ''}`
      : r.invoiceNumber || r.orderNumber,
    // OFF-05a: the invoice date, and the date of supply when a sale taken
    // offline was invoiced on another day (at sync).
    ...(() => {
      const invoiceDates = receiptInvoiceDates(r, timeZone);
      return invoiceDates ? { invoiceDates } : {};
    })(),
    ...(r.dailyNumber !== null && { callNumber: r.dailyNumber }),
    ...(r.appOrder && { appOrder: r.appOrder.toUpperCase() }),
    ...(r.tableNumber && { tableName: r.tableNumber }),
    ...(r.staffName && { captainName: r.staffName }),
    ...(r.salespeople?.length && { salesperson: r.salespeople.join(', ') }),
    items: r.lines.map((l) => {
      const localName = local ? translatedName(l.translations, local) : null;
      return {
        name: l.name,
        quantity: l.quantity,
        price: m(l.unitMinor),
        lineTotal: m(l.totalMinor),
        ...(l.details.length > 0 && { modifiers: l.details.join(', ') }),
        ...(localName && localName !== l.name && { localName }),
        ...(l.lineDiscountMinor &&
          l.lineDiscountMinor > 0n && { lineDiscount: m(l.lineDiscountMinor) }),
        ...(l.promotionMinor &&
          l.promotionMinor > 0n && {
            promotion: { name: l.promotionName ?? '', amount: m(l.promotionMinor) },
          }),
        ...(taxInvoice && invoiceLineTax(l)),
        ...lineMrp(l, m),
      };
    }),
    subtotal: m(r.subtotalMinor),
    charges,
    taxBreakdown: r.taxNote
      ? []
      : r.taxLines.map((t) => ({ name: t.label, amount: m(t.amountMinor) })),
    ...(r.taxNote && { taxNote: r.taxNote }),
    ...(r.taxInclusive &&
      !r.taxNote && {
        taxInclusive: {
          taxableValue: m(r.taxInclusive.taxableValueMinor),
          taxAdded: m(r.taxInclusive.taxAddedMinor),
        },
      }),
    discounts,
    total: m(r.totalMinor),
    paymentMethod: methods.length ? methods.join(' + ') : 'unpaid',
    amountPaid: m(r.paidMinor),
    // QA-F1 (RCP-2/3): each tender by its printed word; a bill put on the
    // customer's account says so (with its due date), never "Paid".
    ...(settled.length > 0 &&
      !r.splitOf && {
        tenders: settled.map((p) => ({
          label: storedValueTenderLabel(p, c),
          amount: m(p.amountMinor),
          ...(isOnAccountMethod(p.method) && { onAccount: true }),
        })),
      }),
    ...(r.dueDate && !r.splitOf && { dueDate: receiptDueDate(r.dueDate) }),
    ...(change > 0n && { change: m(change) }),
    ...(r.tipsMinor > 0n && { tips: m(r.tipsMinor) }),
    ...savedOf(r, m),
    ...(r.balanceDueMinor > 0n && { balanceDue: m(r.balanceDueMinor) }),
    // RX-24: the IRP's IRN and signed QR, on the whole bill only (a split
    // share's receipt is not the tax invoice).
    ...wholeBillExtras(r),
    timestamp: r.createdAt,
    fractionDigits: currencyMinorDigits(c) ?? 2,
    ...(thanks && { localThanks: thanks }),
    // RX-19: the server says when the invoice number prints as a barcode
    // (retail); a split share is not the invoice, so it never does.
    ...(r.invoiceBarcode && !r.splitOf && { invoiceBarcode: r.invoiceBarcode }),
  };
}
