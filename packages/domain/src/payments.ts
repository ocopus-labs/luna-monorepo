/**
 * Payment, refund and expense vocabularies.
 *
 * Two payment-method lists exist on purpose and are named apart: orders/POS
 * (`ORDER_PAYMENT_METHODS`) and expenses (`EXPENSE_PAYMENT_METHODS`). The API
 * used to call both `PAYMENT_METHODS`, and the dead Prisma `PaymentMethod` enum
 * mixes them.
 */

/** `Payment.method` for order payments and refunds. */
export const ORDER_PAYMENT_METHODS = [
  'cash',
  'card',
  'upi',
  'net_banking',
  'wallet',
  'razorpay',
  'stripe',
  'other',
  // Paid to the delivery app (Swiggy, Zomato): a receivable settled by the
  // app's payout, never cash. Written only by the order create of an
  // `aggregator` order; staff can't record it, and it never reaches a drawer.
  'aggregator',
] as const;
export type OrderPaymentMethod = (typeof ORDER_PAYMENT_METHODS)[number];

/**
 * What a customer may report as already paid from the QR checkout or the
 * tracker (PRD 06 ONL-FR-44, Q5): UPI and bank transfer only; cards always go
 * through a gateway. Bank transfer is the order method `net_banking`; the API
 * also accepts `bank_transfer` as its alias.
 */
export const SELF_REPORT_PAYMENT_METHODS = [
  'upi',
  'net_banking',
] as const satisfies readonly OrderPaymentMethod[];
export type SelfReportPaymentMethod =
  (typeof SELF_REPORT_PAYMENT_METHODS)[number];

/** `Payment.status` (a payment row, not the order's derived status). */
export const PAYMENT_STATUSES = [
  'pending',
  'completed',
  'failed',
  'refunded',
  'partially_refunded',
  // A customer self-report that staff rejected or that another payment
  // superseded. Never counts as money held.
  'cancelled',
] as const;
export type PaymentRowStatus = (typeof PAYMENT_STATUSES)[number];

/** Statuses `UpdatePaymentStatusDto` accepts (no `cancelled`; the finance list filter takes every `PAYMENT_STATUSES` value). */
export const SETTABLE_PAYMENT_STATUSES = [
  'pending',
  'completed',
  'failed',
  'refunded',
  'partially_refunded',
] as const;
export type SettablePaymentStatus = (typeof SETTABLE_PAYMENT_STATUSES)[number];

/** Payment rows whose amount was money we received (before refunds). */
export const RECEIVED_PAYMENT_STATUSES = [
  'completed',
  'partially_refunded',
  'refunded',
] as const;

/** Payment rows that represent money actually held (net of refunds). */
export const SETTLED_PAYMENT_STATUSES = ['completed', 'partially_refunded'] as const;

/**
 * `Refund.status`. A gateway refund is written `pending` before the gateway
 * call and finalised after it; local refunds are `completed` at once.
 */
export const REFUND_STATUSES = ['pending', 'completed', 'failed'] as const;
export type RefundStatus = (typeof REFUND_STATUSES)[number];

/** `Refund.gateway`: refunds sent back through a gateway (null = local). */
export const REFUND_GATEWAYS = ['razorpay', 'stripe'] as const;
export type RefundGateway = (typeof REFUND_GATEWAYS)[number];

/** `Expense.paymentMethod`. */
export const EXPENSE_PAYMENT_METHODS = [
  'cash',
  'upi',
  'card',
  'bank_transfer',
  'cheque',
  'other',
] as const;
export type ExpensePaymentMethod = (typeof EXPENSE_PAYMENT_METHODS)[number];

export const EXPENSE_STATUSES = {
  PENDING: 'pending',
  APPROVED: 'approved',
  REJECTED: 'rejected',
  PAID: 'paid',
} as const;
export type ExpenseStatus = (typeof EXPENSE_STATUSES)[keyof typeof EXPENSE_STATUSES];

export const RECURRING_FREQUENCIES = {
  DAILY: 'daily',
  WEEKLY: 'weekly',
  MONTHLY: 'monthly',
  YEARLY: 'yearly',
} as const;
export type RecurringFrequency =
  (typeof RECURRING_FREQUENCIES)[keyof typeof RECURRING_FREQUENCIES];

/** Payment-gateway credential modes. */
export const PAYMENT_CREDENTIAL_MODES = ['test', 'live'] as const;
export type PaymentCredentialMode = (typeof PAYMENT_CREDENTIAL_MODES)[number];
