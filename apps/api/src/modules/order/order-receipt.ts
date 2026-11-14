import {
  linePromotionAmount,
  type MenuNameTranslations,
  type SplitShare,
} from '@ocopus/domain';
import { isCode128B } from '@ocopus/print';
import {
  inclusiveTaxSummary,
  posLayoutFor,
  storedSplitOf,
  type InclusiveTaxSummary,
} from '@ocopus/domain';
import {
  deriveOrderPaymentState,
  paymentTip,
  RECEIVED_PAYMENT_STATUSES,
  refundedOn,
  roundMoney,
  type PaymentLike,
} from 'src/lib/payments';
import {
  receiptCustomerOf,
  type OrderReceiptCustomer,
} from 'src/lib/orders/receipt-customer';
import {
  billFssaiNumber,
  lineMrpSaving,
  defaultHsnFor,
  isAggregatorChannel,
  isOnAccountMethod,
  registeredGstinOf,
  section95BillLine,
  type AggregatorChannel,
  type OrderTaxRegime,
} from '@ocopus/domain';
import type { OrderDiscount, OrderItem, OrderPricing } from './interfaces';

/**
 * The per-order receipt (BE-POS-07, Q49): one bill covering the whole order
 * and every payment taken against it (a split cash + card sale lists both).
 * Built only from stored server figures: the order's `pricing` and lines and
 * the payment rows. Nothing is recomputed from rates.
 *
 * CQ-16: the customer attached to the bill appears as their name and the
 * last four digits of their phone only (what staff screens already show), so
 * the same payload is still safe to show a cashier and to print (PRD 03
 * POS-FR-74): never a whole phone, an email or an address.
 */

export { receiptCustomerOf, type OrderReceiptCustomer };

export interface OrderReceiptTaxLine {
  /** Tax component as the engine named it: CGST, SGST, IGST, VAT, … */
  name: string;
  amount: number;
}

export interface OrderReceiptLine {
  name: string;
  quantity: number;
  /** Item price plus chosen options, per unit. */
  unitPrice: number;
  totalPrice: number;
  /** Option names as chosen (size, spice level, add-ons), in that order. */
  modifiers: string[];
  removals: string[];
  specialInstructions?: string;
  /** i18n PR 4: the menu's Hindi / Marathi name, for the bill's local line. */
  translations?: MenuNameTranslations;
  /**
   * RX-20: what the line's own discount took off `totalPrice` (the gross
   * line); `pricing.subtotal` is net of it. Absent = none.
   */
  lineDiscount?: number;
  /** RX-21: the scheme on the line (the one that took the most off). */
  promotionName?: string;
  /** RX-21: what schemes took off `totalPrice`. Absent = none. */
  promotionAmount?: number;
  /**
   * QA-F1 (RCP-1, CGST Rule 46): the line's HSN/SAC (its own, else the
   * business type's default) on a tax invoice. Absent otherwise.
   */
  hsn?: string;
  /** QA-F1 (RCP-1): the GST rate charged on the line (percent), on a tax invoice. */
  taxRate?: number;
  /**
   * CQ-6A: the rate rule that set `taxRate` (`in-apparel-62-gt`), on a tax
   * invoice, so the line can say why (`taxRuleInvoiceNote`). Absent = the
   * item's own rate.
   */
  taxRule?: string;
  /**
   * CQ-16: the per-unit MRP kept at the sale, when it is above what the line
   * charged per unit (a tax-inclusive line). Absent otherwise.
   */
  mrp?: number;
}

/** QA-F1 (RCP-1): one GST rate on a tax invoice (CGST Rule 46). */
export interface OrderReceiptGstRate {
  /** The total GST rate, percent (5, 12, 18…). */
  rate: number;
  taxableValue: number;
  /** Each head at this rate: CGST 2.5 + SGST 2.5, or IGST 5, cess. */
  components: { name: string; rate: number; amount: number }[];
  tax: number;
}

/**
 * QA-F1 (RCP-1): what the document is. `tax_invoice`: a GST-registered
 * seller's invoiced sale (CGST Act s.31, Rule 46); `bill_of_supply`: a
 * composition dealer's (s.31(3)(c), Rule 49: no tax shown); null: not a GST
 * document (no registration, not invoiced yet, or an app order whose GST the
 * operator pays under s.9(5)).
 */
export type OrderReceiptDocumentKind = 'tax_invoice' | 'bill_of_supply';

export interface OrderReceiptPayment {
  id: string;
  paymentNumber: string;
  method: string;
  status: string;
  amount: number;
  refundedAmount: number;
  tipAmount?: number;
  cashReceived?: number;
  change?: number;
  transactionReference?: string;
  receiptNumber?: string;
  /** QA P2-1: the share of a split bill this payment covers. */
  split?: SplitShare;
  createdAt: Date | string;
}

export interface OrderReceipt {
  business: {
    name: string;
    logo?: string;
    address?: string;
    phone?: string;
    gstin?: string;
    /**
     * CQ-16: a food business's 14-digit FSSAI licence or registration
     * number (FSSAI order of 8 June 2021). Absent for other businesses.
     */
    fssai?: string;
  };
  order: {
    id: string;
    orderNumber: string;
    dailyNumber: number | null;
    invoiceNumber: string | null;
    /** D10: the tax invoice date (when it became fully paid); null before. */
    invoicedAt: Date | string | null;
    /**
     * OFF-05a (offline-write-brief §7.4a): the time of supply when it is
     * earlier than the invoice (money a device took offline; the books
     * bucket by it), else null. Receipts print it as "Date of supply"
     * whenever its day differs from the invoice date.
     */
    suppliedAt: Date | string | null;
    /**
     * RX-19: the invoice number to print as a Code 128 barcode for the return
     * lookup (`posLayoutFor(type).invoiceBarcode`: retail), else absent.
     */
    invoiceBarcode?: string;
    /** QA-F1 (RCP-1): the document's kind (its printed title); null = no GST document. */
    documentKind: OrderReceiptDocumentKind | null;
    /**
     * QA-F1 (RCP-3): when the bill was put on the customer's account
     * (RX-31), the date it is due (`YYYY-MM-DD`); null otherwise.
     */
    dueDate: string | null;
    orderType: string;
    status: string;
    paymentStatus: string;
    tableNumber: string | null;
    staffName: string | null;
    /**
     * RX-20: the sale's salespeople by first name (the order's first, then
     * each line's own), as the caller looked them up; absent when none.
     */
    salespeople?: string[];
    /** CQ-16: the customer attached to the bill; absent when none. */
    customer?: OrderReceiptCustomer;
    currency: string;
    createdAt: Date | string;
    /** AG-03: the app and its order id (bill header); null on other orders. */
    channel: AggregatorChannel | null;
    externalOrderId: string | null;
    taxRegime: OrderTaxRegime;
  };
  lines: OrderReceiptLine[];
  discounts: {
    type: 'percentage' | 'fixed';
    value: number;
    amount: number;
    code?: string;
    reason?: string;
  }[];
  pricing: {
    /** Σ lines, net of line discounts. */
    subtotal: number;
    /** RX-20: Σ line discounts (0 when none). */
    lineDiscountAmount?: number;
    /** RX-21: Σ what schemes took off (absent when none). */
    promotionAmount?: number;
    discountAmount: number;
    /** Points redeemed on the bill, in money (its own receipt line). */
    pointsDiscount: number;
    /** Points redeemed (0 when none). */
    pointsRedeemed: number;
    /** The coupon code, when the discount is a coupon. */
    couponCode: string | null;
    serviceCharge: number;
    deliveryFee: number;
    taxAmount: number;
    /** The server's GST lines (CGST + SGST, or IGST); empty for flat tax. */
    taxLines: OrderReceiptTaxLine[];
    /**
     * AG-03: on a 9(5) app order, printed instead of GST lines ("GST payable
     * by Swiggy (e-commerce operator) under section 9(5)"); null otherwise.
     */
    taxNote: string | null;
    /**
     * TAX-2: some line prices included their GST: the bill shows the taxable
     * value and `taxLines` as what the total contains, and only `taxAdded`
     * on top. Null when every price excluded the tax.
     */
    taxInclusive: InclusiveTaxSummary | null;
    /**
     * QA-F1 (RCP-1, CGST Rule 46): on a tax invoice, the taxable value and
     * each head's rate and amount, per GST rate, from the stored breakdown.
     * Empty otherwise.
     */
    gstSummary: OrderReceiptGstRate[];
    /**
     * CQ-16 (retail): what the bill saved against the MRPs kept at the sale
     * (MRP × quantity − the line's charge, tax-inclusive lines only).
     * Absent when nothing was saved.
     */
    youSaved?: number;
    total: number;
  };
  payments: OrderReceiptPayment[];
  totals: {
    /** Paid towards the order before refunds. */
    paid: number;
    refunded: number;
    /** Money held now (paid − refunds). */
    netPaid: number;
    tips: number;
    balanceDue: number;
  };
}

interface ReceiptOrderRow {
  id: string;
  orderNumber: string;
  dailyNumber?: number | null;
  invoiceNumber: string | null;
  invoicedAt?: Date | string | null;
  suppliedAt?: Date | string | null;
  orderType: string;
  status: string;
  paymentStatus: string;
  tableNumber: string | null;
  staffName: string | null;
  currency: string;
  createdAt: Date | string;
  channel?: string | null;
  externalOrderId?: string | null;
  taxRegime?: string | null;
  /** RX-31: the on-account due date (`@db.Date`). */
  dueDate?: Date | string | null;
  /** CQ-16: the guest contact copy (sealed at rest; only name + last 4 read). */
  customerInfo?: unknown;
  items: unknown;
  pricing: unknown;
  discountsApplied?: unknown;
  table?: { displayName?: string | null; tableNumber?: string | null } | null;
  staff?: { name?: string | null } | null;
}

interface ReceiptPaymentRow extends PaymentLike {
  id: string;
  paymentNumber: string;
  method: string;
  status: string;
  receipt?: unknown;
  /** QA P0-5: `payments.tip_amount` (older rows: `receipt.tipAmount`). */
  tipAmount?: unknown;
  createdAt: Date | string;
}

interface ReceiptBusinessRow {
  name: string;
  /** RX-19: the business type (the retail layout prints the invoice barcode). */
  type?: string | null;
  logo?: string | null;
  address?: unknown;
  contact?: unknown;
  businessInfo?: unknown;
  /** QA-F1 (RCP-1): `settings.tax` holds the GST registration (Settings › Tax). */
  settings?: unknown;
}

/**
 * QA-F1 (RCP-1): the GSTIN line the bill prints (`gstin`), and the GST
 * registration that makes it a GST document (`registered`: Settings › Tax,
 * `gst_india`, a valid GSTIN; only it decides "Tax invoice" / "Bill of
 * supply"). The older, unvalidated business-info field still prints as the
 * GSTIN line when Settings › Tax has none, but never makes a tax invoice.
 */
export function receiptGstRegistration(business: ReceiptBusinessRow): {
  gstin: string | null;
  registered: string | null;
  composition: boolean;
} {
  const info = (business.businessInfo ?? null) as {
    gstin?: string;
    taxId?: string;
  } | null;
  const tax = ((business.settings ?? null) as { tax?: unknown } | null)?.tax as
    { gstConfig?: { compositionScheme?: unknown } } | undefined;
  // Settings › Tax (validated, `gst_india`) first; the older business-info
  // field only when no registration was saved there.
  const registered = registeredGstinOf(business.settings);
  return {
    gstin: registered ?? (info?.gstin || info?.taxId || null),
    registered,
    composition: !!registered && tax?.gstConfig?.compositionScheme === true,
  };
}

/**
 * QA-F1 (RCP-1): the bill's GST lines per rate from the stored breakdown
 * (`pricing.taxBreakdown.items`, one per line plus a taxed delivery fee):
 * the taxable value at each rate and each head with its own rate. Nothing
 * is recomputed from rates: amounts are summed as stored.
 */
export function gstRateSummary(pricing: OrderPricing): OrderReceiptGstRate[] {
  const items = pricing.taxBreakdown?.items ?? [];
  const byRate = new Map<
    number,
    {
      taxable: number;
      tax: number;
      heads: Map<string, { rate: number; amount: number }>;
    }
  >();
  for (const item of items) {
    const rate = Number(item.taxRate) || 0;
    const acc = byRate.get(rate) ?? {
      taxable: 0,
      tax: 0,
      heads: new Map<string, { rate: number; amount: number }>(),
    };
    acc.taxable += Number(item.taxableValue) || 0;
    acc.tax += Number(item.totalTax) || 0;
    for (const c of item.components ?? []) {
      const head = acc.heads.get(c.name) ?? {
        rate: Number(c.rate) || 0,
        amount: 0,
      };
      head.amount += Number(c.amount) || 0;
      acc.heads.set(c.name, head);
    }
    byRate.set(rate, acc);
  }
  return [...byRate.entries()]
    .sort(([a], [b]) => a - b)
    .map(([rate, acc]) => ({
      rate,
      taxableValue: roundMoney(acc.taxable),
      components: [...acc.heads.entries()].map(([name, h]) => ({
        name,
        rate: h.rate,
        amount: roundMoney(h.amount),
      })),
      tax: roundMoney(acc.tax),
    }));
}

/** `YYYY-MM-DD` of a `@db.Date` value (stored as UTC midnight). */
function dateOnly(v: Date | string | null | undefined): string | null {
  if (!v) return null;
  const d = v instanceof Date ? v : new Date(v);
  return Number.isFinite(d.getTime()) ? d.toISOString().slice(0, 10) : null;
}

/** CQ-16: the line's `mrp` key, only when it saved something. */
function mrpField(x: { mrp?: number } | undefined): { mrp?: number } {
  return x?.mrp ? { mrp: x.mrp } : {};
}

/** CQ-16: the line's MRP to print and what the bill saved against MRPs. */
function mrpOf(
  i: OrderItem,
  pricesIncludeTax: boolean,
): { mrp?: number; saved: number } {
  const totalPrice = Number(i.totalPrice) || 0;
  const saved = lineMrpSaving({
    mrp: i.mrp,
    quantity: i.quantity,
    totalPrice,
    taxInclusive: i.taxInclusive ?? pricesIncludeTax,
  });
  return saved > 0 ? { mrp: i.mrp, saved } : { saved: 0 };
}

const num = (v: unknown): number | undefined => {
  const n = Number(v);
  return v === undefined || v === null || !Number.isFinite(n) ? undefined : n;
};

export function buildOrderReceipt(
  order: ReceiptOrderRow,
  payments: ReadonlyArray<ReceiptPaymentRow>,
  business: ReceiptBusinessRow,
  /** RX-20: the salespeople's first names (`salespeopleOf` → users). */
  salespeople?: readonly string[],
): OrderReceipt {
  const customer = receiptCustomerOf(order.customerInfo);
  const fssai = billFssaiNumber(business);
  const pricing = (order.pricing ?? {}) as OrderPricing;
  const items = ((order.items ?? []) as OrderItem[]).filter(
    (i) => i.status !== 'cancelled',
  );
  const address = (business.address ?? null) as {
    street?: string;
    city?: string;
    state?: string;
    zip?: string;
    postalCode?: string;
  } | null;
  const contact = (business.contact ?? null) as { phone?: string } | null;
  const registration = receiptGstRegistration(business);

  // Money actually received (completed, partly or fully refunded): a declined
  // card or an abandoned gateway attempt is not part of the bill.
  const live = payments.filter(
    (p) =>
      !p.deletedAt &&
      (RECEIVED_PAYMENT_STATUSES as readonly string[]).includes(p.status) &&
      // OFF-06: a UPI payment marked not received is not on the bill.
      p.verification !== 'disputed',
  );
  const state = deriveOrderPaymentState(Number(pricing.total) || 0, [...live]);
  const channel = isAggregatorChannel(order.channel) ? order.channel : null;
  const taxRegime: OrderTaxRegime =
    order.taxRegime === 'ecom_9_5' ? 'ecom_9_5' : 'regular';
  // QA-F1 (RCP-1): a GST document once invoiced, by a registered seller, and
  // not an s.9(5) app order (the operator pays that GST; no tax invoice).
  const documentKind: OrderReceiptDocumentKind | null =
    order.invoiceNumber && registration.registered && taxRegime === 'regular'
      ? registration.composition
        ? 'bill_of_supply'
        : 'tax_invoice'
      : null;
  const taxInvoice = documentKind === 'tax_invoice';
  const lineTax = new Map(
    (pricing.taxBreakdown?.items ?? []).map((t) => [t.itemId, t]),
  );
  const fallbackHsn = defaultHsnFor(business.type);
  const pricesIncludeTax = pricing.taxContext?.pricesIncludeTax === true;
  const mrps = new Map(items.map((i) => [i.id, mrpOf(i, pricesIncludeTax)]));
  const youSaved = roundMoney(
    [...mrps.values()].reduce((s, x) => s + x.saved, 0),
  );

  const receiptPayments: OrderReceiptPayment[] = live.map((p) => {
    const r = (p.receipt ?? {}) as Record<string, unknown>;
    return {
      id: p.id,
      paymentNumber: p.paymentNumber,
      method: p.method,
      status: p.status,
      amount: roundMoney(Number(p.amount) || 0),
      refundedAmount: refundedOn(p),
      // QA P0-5: the tip column, else an older row's receipt JSON.
      ...(paymentTip(p) > 0 && { tipAmount: paymentTip(p) }),
      ...(num(r.cashReceived) !== undefined && {
        cashReceived: num(r.cashReceived),
      }),
      ...(num(r.change) !== undefined && { change: num(r.change) }),
      ...(typeof r.transactionReference === 'string' && {
        transactionReference: r.transactionReference,
      }),
      ...(typeof r.receiptNumber === 'string' && {
        receiptNumber: r.receiptNumber,
      }),
      ...(storedSplitOf(r) && { split: storedSplitOf(r)! }),
      ...(storedValueOf(r) && { storedValue: storedValueOf(r)! }),
      createdAt: p.createdAt,
    };
  });

  return {
    business: {
      name: business.name,
      ...(business.logo && { logo: business.logo }),
      ...(address && {
        address: [
          address.street,
          address.city,
          address.state,
          address.zip ?? address.postalCode,
        ]
          .filter(Boolean)
          .join(', '),
      }),
      ...(contact?.phone && { phone: contact.phone }),
      ...(registration.gstin && { gstin: registration.gstin }),
      ...(fssai && { fssai }),
    },
    order: {
      id: order.id,
      orderNumber: order.orderNumber,
      dailyNumber: order.dailyNumber ?? null,
      invoiceNumber: order.invoiceNumber,
      invoicedAt: order.invoicedAt ?? null,
      suppliedAt: order.suppliedAt ?? null,
      ...(order.invoiceNumber &&
        posLayoutFor(business.type).invoiceBarcode &&
        isCode128B(order.invoiceNumber) && {
          invoiceBarcode: order.invoiceNumber,
        }),
      documentKind,
      dueDate: live.some((p) => isOnAccountMethod(p.method))
        ? dateOnly(order.dueDate)
        : null,
      orderType: order.orderType,
      status: order.status,
      paymentStatus: order.paymentStatus,
      tableNumber:
        order.tableNumber ??
        order.table?.displayName ??
        order.table?.tableNumber ??
        null,
      staffName: order.staffName ?? order.staff?.name ?? null,
      ...(salespeople?.length && { salespeople: [...salespeople] }),
      ...(customer && { customer }),
      currency: order.currency,
      createdAt: order.createdAt,
      channel,
      externalOrderId: channel ? (order.externalOrderId ?? null) : null,
      taxRegime,
    },
    lines: items.map((i) => {
      const m = i.modifiers;
      return {
        name: i.name,
        quantity: i.quantity,
        unitPrice: roundMoney(
          i.quantity > 0 ? Number(i.totalPrice) / i.quantity : 0,
        ),
        totalPrice: roundMoney(Number(i.totalPrice) || 0),
        modifiers: [
          m?.size?.name,
          m?.spiceLevel?.name,
          ...(m?.addOns?.map((a) => a.name) ?? []),
        ].filter((n): n is string => Boolean(n)),
        removals: m?.removals ?? [],
        ...(m?.specialInstructions && {
          specialInstructions: m.specialInstructions,
        }),
        ...(i.translations && { translations: i.translations }),
        ...(i.lineDiscount?.amount && {
          lineDiscount: roundMoney(Number(i.lineDiscount.amount) || 0),
        }),
        ...(i.promotions?.length && {
          promotionName:
            i.promotions.find((p) => p.id === i.promotionId)?.name ??
            i.promotions[0].name,
          promotionAmount: linePromotionAmount(i),
        }),
        ...mrpField(mrps.get(i.id)),
        ...(taxInvoice &&
          (() => {
            const t = lineTax.get(i.id);
            const hsn = t?.taxCode?.trim() || fallbackHsn;
            return {
              ...(hsn && { hsn }),
              ...(t && { taxRate: Number(t.taxRate) || 0 }),
              ...(t?.taxRule && { taxRule: t.taxRule }),
            };
          })()),
      };
    }),
    discounts: ((order.discountsApplied ?? []) as OrderDiscount[]).map((d) => ({
      type: d.type,
      value: Number(d.value),
      amount: roundMoney(Number(d.amount) || 0),
      ...(d.code && { code: d.code }),
      ...(d.reason && { reason: d.reason }),
    })),
    pricing: {
      subtotal: roundMoney(Number(pricing.subtotal) || 0),
      ...(Number(pricing.lineDiscountAmount) > 0 && {
        lineDiscountAmount: roundMoney(Number(pricing.lineDiscountAmount)),
      }),
      ...(Number(pricing.promotionAmount) > 0 && {
        promotionAmount: roundMoney(Number(pricing.promotionAmount)),
      }),
      discountAmount: roundMoney(Number(pricing.discountAmount) || 0),
      pointsDiscount: roundMoney(Number(pricing.pointsDiscount) || 0),
      pointsRedeemed: Number(pricing.loyaltyRedemption?.points) || 0,
      couponCode: pricing.coupon?.code ?? null,
      serviceCharge: roundMoney(Number(pricing.serviceCharge) || 0),
      deliveryFee: roundMoney(Number(pricing.deliveryFee) || 0),
      taxAmount: roundMoney(Number(pricing.taxAmount) || 0),
      taxLines: Object.entries(pricing.taxBreakdown?.componentTotals ?? {}).map(
        ([name, amount]) => ({
          name,
          amount: roundMoney(Number(amount) || 0),
        }),
      ),
      taxNote: taxRegime === 'ecom_9_5' ? section95BillLine(channel) : null,
      taxInclusive: inclusiveTaxSummary(pricing),
      gstSummary: taxInvoice ? gstRateSummary(pricing) : [],
      ...(youSaved > 0 && { youSaved }),
      total: roundMoney(Number(pricing.total) || 0),
    },
    payments: receiptPayments,
    totals: {
      paid: state.grossPaid,
      refunded: state.refunded,
      netPaid: state.netPaid,
      tips: roundMoney(
        receiptPayments.reduce((s, p) => s + (p.tipAmount ?? 0), 0),
      ),
      balanceDue: state.balanceDue,
    },
  };
}

/**
 * RX-48: the stored value a payment spent, from its receipt JSON (kind, the
 * voucher's number, the balance left; ids stay server-side).
 */
function storedValueOf(
  r: Record<string, unknown>,
): { kind: string; voucherNumber?: string; balanceAfter: number } | null {
  const sv = r.storedValue as
    | { kind?: unknown; voucherNumber?: unknown; balanceAfter?: unknown }
    | undefined;
  if (!sv || (sv.kind !== 'wallet' && sv.kind !== 'voucher')) return null;
  const balanceAfter = Number(sv.balanceAfter);
  if (!Number.isFinite(balanceAfter)) return null;
  return {
    kind: sv.kind,
    ...(typeof sv.voucherNumber === 'string' && {
      voucherNumber: sv.voucherNumber,
    }),
    balanceAfter: roundMoney(balanceAfter),
  };
}
