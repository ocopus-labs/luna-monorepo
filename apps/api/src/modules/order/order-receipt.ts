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
  isAggregatorChannel,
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
 * No customer data is included (no name, phone, email or address), so the
 * same payload is safe to show a cashier and to print (PRD 03 POS-FR-74).
 */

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
}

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
  const info = (business.businessInfo ?? null) as {
    gstin?: string;
    taxId?: string;
  } | null;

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
      ...((info?.gstin || info?.taxId) && {
        gstin: info?.gstin || info?.taxId,
      }),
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
