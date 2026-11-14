// CH-10: the sections of the thermal receipt (OrderService.
// getThermalReceiptData, unchanged), each a mapper from the stored order and
// its receipt summary (`buildOrderReceipt`). Spread in this order they give
// the same `ReceiptData`, key for key, as the old single literal.
import {
  aggregatorOrderLabel,
  inclusiveTaxSummary,
  ON_ACCOUNT_TENDER,
  printedPaymentMethod,
} from '@ocopus/domain';
import {
  receiptDocumentTitle,
  receiptDueDate,
  receiptInvoiceDates,
} from '@ocopus/print';
import type { einvoicePrintFor, ewayBillPrintFor } from 'src/lib/einvoice';
import { roundMoney } from 'src/lib/payments';
import type { OrderPricing } from '../interfaces';
import type { OrderReceipt } from '../order-receipt';
import type { ThermalOrder } from './thermal-order';

/** The e-invoice and e-way bill blocks, once issued (RX-24, RX-25). */
export interface ThermalDocuments {
  einvoice: Awaited<ReturnType<typeof einvoicePrintFor>>;
  ewayBill: Awaited<ReturnType<typeof ewayBillPrintFor>>;
}

type Address = { street?: string; city?: string; state?: string; zip?: string };

function addressLine(address: Address | null): string | undefined {
  if (!address) return undefined;
  return [address.street, address.city, address.state, address.zip]
    .filter(Boolean)
    .join(', ');
}

/**
 * The business block. QA-F1 (RCP-1): Settings › Tax's registration and the
 * document title (tax invoice / bill of supply).
 */
export function headerSection(order: ThermalOrder, summary: OrderReceipt) {
  const contact = order.business.contact as { phone?: string } | null;
  const documentTitle = receiptDocumentTitle(summary.order.documentKind);
  return {
    businessName: order.business.name,
    businessAddress: addressLine(order.business.address as Address | null),
    businessPhone: contact?.phone,
    gstin: summary.business.gstin,
    // CQ-16: a food business's FSSAI number (FSSAI order of 8 June 2021).
    ...(summary.business.fssai && { fssai: summary.business.fssai }),
    ...(documentTitle && { documentTitle }),
  };
}

/**
 * QA-F1: the GST by rate (CGST Rule 46), each tender by its printed word
 * (RCP-2/3), and an on-account bill's due date instead of "Paid".
 */
export function taxAndTenderSection(summary: OrderReceipt) {
  const { gstSummary } = summary.pricing;
  return {
    ...(gstSummary.length && {
      gstSummary: gstSummary.map((g) => ({
        rate: g.rate,
        taxableValue: g.taxableValue,
        components: g.components,
      })),
    }),
    ...(summary.payments.length && {
      tenders: summary.payments.map((p) => ({
        label: printedPaymentMethod(p.method),
        amount: p.amount,
        ...(p.method === ON_ACCOUNT_TENDER && { onAccount: true }),
      })),
    }),
    ...(summary.order.dueDate && {
      dueDate: receiptDueDate(summary.order.dueDate),
    }),
  };
}

/**
 * OFF-05a: invoice date, and the date of supply of a sale a device took
 * offline when the invoice was dated on another day (at sync).
 */
function invoiceDatesOf(order: ThermalOrder) {
  return receiptInvoiceDates(
    {
      invoiceNumber: order.invoiceNumber,
      invoicedAt: order.invoicedAt,
      suppliedAt: order.suppliedAt,
    },
    order.business.timezone || 'Asia/Kolkata',
  );
}

/** AG-03: "SWIGGY #4521" for an app order. */
function appOrderField(summary: OrderReceipt) {
  const { channel, externalOrderId } = summary.order;
  if (!channel) return {};
  return {
    appOrder: aggregatorOrderLabel(channel, externalOrderId).toUpperCase(),
  };
}

/** Which bill: its number and dates, call number, app order and tax note. */
function billIdentity(order: ThermalOrder, summary: OrderReceipt) {
  const invoiceDates = invoiceDatesOf(order);
  return {
    receiptNumber: order.invoiceNumber || order.orderNumber,
    ...(invoiceDates && { invoiceDates }),
    callNumber: order.dailyNumber ?? undefined,
    ...appOrderField(summary),
    ...(summary.pricing.taxNote && { taxNote: summary.pricing.taxNote }),
  };
}

/** Who served it: the table, the captain and the salespeople. */
function servedBy(order: ThermalOrder, salespeople: readonly string[]) {
  return {
    tableName: order.tableNumber || order.table?.displayName,
    captainName: order.staffName || order.staff?.name,
    ...(salespeople.length && { salesperson: salespeople.join(', ') }),
  };
}

/** Which bill, and who served it. */
export function identitySection(
  order: ThermalOrder,
  summary: OrderReceipt,
  salespeople: readonly string[],
) {
  return {
    ...billIdentity(order, summary),
    ...servedBy(order, salespeople),
    // CQ-16: the customer's name and the last four phone digits.
    ...(summary.order.customer && { customer: summary.order.customer }),
  };
}

function taxBreakdownOf(pricing: OrderPricing) {
  const totals = pricing.taxBreakdown?.componentTotals;
  if (!totals) return undefined;
  return Object.entries(totals).map(([name, amount]: [string, number]) => ({
    name,
    amount,
  }));
}

/** TAX-2: GST inside the prices prints under the total. */
function taxInclusiveOf(pricing: OrderPricing) {
  const incl = inclusiveTaxSummary(pricing);
  if (!incl) return {};
  return {
    taxInclusive: {
      taxableValue: incl.taxableValue,
      taxAdded: incl.taxAdded,
    },
  };
}

/**
 * Every payment on the order (a split prints "cash + card" and the sum),
 * from the same builder as the per-order receipt (BE-POS-07).
 */
function paidSection(pricing: OrderPricing, summary: OrderReceipt) {
  const methods = [...new Set(summary.payments.map((p) => p.method))];
  const change = summary.payments.reduce((s, p) => s + (p.change ?? 0), 0);
  return {
    paymentMethod: methods.length ? methods.join(' + ') : 'cash',
    amountPaid: summary.payments.length
      ? summary.totals.netPaid
      : pricing.total,
    ...(change > 0 && { change: roundMoney(change) }),
  };
}

/** The money: subtotal, tax, discount, total and what was paid. */
export function totalsSection(pricing: OrderPricing, summary: OrderReceipt) {
  return {
    subtotal: pricing.subtotal,
    taxBreakdown: taxBreakdownOf(pricing),
    discount:
      pricing.discountAmount > 0
        ? { label: 'Discount', amount: pricing.discountAmount }
        : undefined,
    ...taxInclusiveOf(pricing),
    total: pricing.total,
    ...paidSection(pricing, summary),
    // CQ-16 (retail): what the bill saved against the MRPs.
    ...(summary.pricing.youSaved && { youSaved: summary.pricing.youSaved }),
  };
}

/** The e-invoice and e-way bill, the time, and a retail invoice's barcode. */
export function documentsSection(
  order: ThermalOrder,
  summary: OrderReceipt,
  docs: ThermalDocuments,
) {
  return {
    ...(docs.einvoice && { einvoice: docs.einvoice }),
    ...(docs.ewayBill && { ewayBill: docs.ewayBill }),
    timestamp: order.createdAt,
    // RX-19: a retail invoice prints its number as a barcode (return lookup).
    ...(summary.order.invoiceBarcode && {
      invoiceBarcode: summary.order.invoiceBarcode,
    }),
  };
}
