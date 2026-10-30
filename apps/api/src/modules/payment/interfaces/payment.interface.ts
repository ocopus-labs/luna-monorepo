import type { OrderPaymentMethod, RefundGateway } from '@ocopus/domain';

// Order payment methods and payment-row statuses live in @ocopus/domain, under
// names distinct from the expense vocabulary (EXPENSE_PAYMENT_METHODS).
export {
  ORDER_PAYMENT_METHODS as PAYMENT_METHODS,
  type OrderPaymentMethod as PaymentMethod,
  type PaymentRowStatus as PaymentStatus,
} from '@ocopus/domain';

type PaymentMethod = OrderPaymentMethod;

export interface CustomerInfo {
  name?: string;
  phone?: string;
  email?: string;
}

export interface BillingAddress {
  street?: string;
  city?: string;
  state?: string;
  postalCode?: string;
  country?: string;
}

export interface TaxDetails {
  subtotal: number;
  taxRate: number;
  taxAmount: number;
  total: number;
  taxBreakdown?: {
    regime: string;
    componentTotals: Record<string, number>;
    totalTax: number;
  };
}

export interface RefundEntry {
  id: string;
  amount: number;
  reason?: string;
  refundedBy: string;
  refundedAt: string;
  method: PaymentMethod;
  /** Set when the refund went back through the gateway. */
  gateway?: RefundGateway;
  gatewayRefundId?: string;
  /**
   * Part of this refund that returned an order-level overpayment (the order
   * total dropped below what was paid). Reduces what counts as paid; the rest
   * of a refund never re-opens the order's balance.
   */
  overpaymentAmount?: number;
  /** Part of this refund that is a credit note against the invoice (GST). */
  creditNoteAmount?: number;
  /** Its GST credit-note number (`INV2627/C000012`), when one was issued. */
  creditNoteNumber?: string;
}

export interface Receipt {
  receiptNumber: string;
  generatedAt: string;
  items: Array<{
    name: string;
    quantity: number;
    price: number;
    total: number;
  }>;
  subtotal: number;
  tax: number;
  discount: number;
  total: number;
  paymentMethod: PaymentMethod;
  amountPaid: number;
  change?: number;
}

/** Cash-basis summary (BE-FIN-10, D2); mirrors `PaymentSummaryDto`. */
export interface PaymentSummary {
  from: string;
  to: string;
  timeZone: string;
  currency: string;
  asOf: string;
  grossAmount: number;
  refundedAmount: number;
  netAmount: number;
  /** QA P0-5: tips taken with the period's payments; outside gross and net. */
  tipsAmount: number;
  settledCount: number;
  refundCount: number;
  pendingSelfReportAmount: number;
  pendingSelfReportCount: number;
  pendingRefundAmount: number;
  failedCount: number;
  byMethod: Record<
    PaymentMethod,
    {
      count: number;
      gross: number;
      refunds: number;
      net: number;
      amount: number;
      /** QA P0-5: tips on this method (card tips = the card batch's extra). */
      tips: number;
    }
  >;
  /**
   * RX-31: bills put on customers' accounts in the period (a receivable, not
   * money received: never in gross, net or `byMethod`), less refunds back
   * onto the account made in the period.
   */
  receivable: {
    count: number;
    onAccount: number;
    refunds: number;
    net: number;
  };
  /**
   * UI-4d: money received by the order's channel and the method (the
   * `gross` rule, one currency), biggest first; `toVerify` of each is UPI
   * taken offline that nobody has checked yet.
   */
  byChannel?: Array<{
    channel: string;
    method: PaymentMethod;
    count: number;
    amount: number;
    toVerify: number;
  }>;
  /** UI-4d: of `grossAmount`, UPI taken offline still to verify. */
  toVerify?: { count: number; amount: number };
  /** Alias of `netAmount`, kept for one release. */
  totalAmount: number;
  /** Alias of `settledCount`, kept for one release. */
  totalPayments: number;
  /** Alias of `pendingSelfReportAmount`, kept for one release. */
  pendingAmount: number;
}
