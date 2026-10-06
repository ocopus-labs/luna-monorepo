export const PAYMENT_METHODS = [
  'cash',
  'card',
  'upi',
  'net_banking',
  'wallet',
  'razorpay',
  'stripe',
  'other',
] as const;

export type PaymentMethod = (typeof PAYMENT_METHODS)[number];
export type PaymentStatus =
  | 'pending'
  | 'completed'
  | 'failed'
  | 'refunded'
  | 'partially_refunded'
  // A customer self-report that staff rejected or that another payment
  // superseded. Never counts as money held.
  | 'cancelled';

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
  gateway?: 'razorpay' | 'stripe';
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
