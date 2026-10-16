import { receiptInvoiceDates, type KotData, type ReceiptData } from '@ocopus/print';
import { currencyMinorDigits, fromMinorUnits } from '../format/money';
import type { PosKot, PosReceipt } from '../pos/documents';
import { callNumber } from '../pos/till';
import type { KotLine } from './routing';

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
}

export function kotDataFromPosKot(kot: PosKot, options: KotDocumentOptions): KotData {
  return {
    businessName: options.businessName ?? null,
    stationNames: options.stationNames ?? [],
    header: kot.appHeader,
    isReprint: kot.isReprint,
    ...(kot.kind === 'void' && { kind: 'void' as const }),
    callNumber: kot.callLabel || callNumber(kot),
    orderNumber: kot.orderNumber,
    orderType: options.orderTypeLabel,
    tableName: kot.tableNumber,
    tableQrPin: kot.tableQrPin,
    staffName: kot.staffName,
    timestamp: kot.printedAt,
    items: (options.items ?? kot.items).map((i) => ({
      quantity: i.quantity,
      name: i.name,
      details: i.details,
      note: i.note,
    })),
  };
}

/** Minor units → a major-unit number, exactly (via the decimal string). */
function major(minor: bigint, currency: string): number {
  return Number(fromMinorUnits(minor, currency));
}

export function receiptDataFromPosReceipt(r: PosReceipt, timeZone = 'Asia/Kolkata'): ReceiptData {
  const c = r.currency;
  const m = (v: bigint) => major(v, c);
  const settled = r.payments.filter((p) => p.status !== 'failed' && p.status !== 'cancelled');
  const methods = [...new Set(settled.map((p) => p.method))];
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
    receiptNumber: r.invoiceNumber || r.orderNumber,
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
    items: r.lines.map((l) => ({
      name: l.name,
      quantity: l.quantity,
      price: m(l.unitMinor),
      lineTotal: m(l.totalMinor),
      ...(l.details.length > 0 && { modifiers: l.details.join(', ') }),
    })),
    subtotal: m(r.subtotalMinor),
    charges,
    taxBreakdown: r.taxNote
      ? []
      : r.taxLines.map((t) => ({ name: t.label, amount: m(t.amountMinor) })),
    ...(r.taxNote && { taxNote: r.taxNote }),
    discounts,
    total: m(r.totalMinor),
    paymentMethod: methods.length ? methods.join(' + ') : 'unpaid',
    amountPaid: m(r.paidMinor),
    ...(change > 0n && { change: m(change) }),
    ...(r.tipsMinor > 0n && { tips: m(r.tipsMinor) }),
    ...(r.balanceDueMinor > 0n && { balanceDue: m(r.balanceDueMinor) }),
    timestamp: r.createdAt,
    fractionDigits: currencyMinorDigits(c) ?? 2,
  };
}
