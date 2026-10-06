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

export interface PaymentSummary {
  totalPayments: number;
  totalAmount: number;
  byMethod: Record<PaymentMethod, { count: number; amount: number }>;
  pendingAmount: number;
  refundedAmount: number;
}
