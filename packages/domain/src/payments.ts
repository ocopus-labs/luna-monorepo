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
  // ORD-5: paid with the credit an exchange return issued (`returnCreditId`
  // names the `sales_returns` row). Not new money: never in a drawer, the
  // money-received figures or the payment mix (`NON_MONEY_PAYMENT_METHODS`).
  // Online only.
  'return_credit',
  // RX-31: put on the customer's account (a credit sale). The invoice is a
  // sale and the bill is settled, but no money moved: the amount is a
  // receivable on the customer's account until a customer receipt clears it.
  // Never in a drawer, the money-received figures or the payment mix
  // (`NON_MONEY_PAYMENT_METHODS`); needs a customer with a credit limit, is
  // checked against that limit under the customer's row lock, and is
  // online only (`ON_ACCOUNT_OFFLINE_NOT_ALLOWED`).
  'on_account',
  // RX-48: paid from the customer's store credit wallet (`stored-value.ts`).
  // Stored value, not new money: the money came in when the wallet was
  // topped up. Needs a customer on the bill; spent under the wallet's row
  // lock, never below zero. Online only (`WALLET_OFFLINE_NOT_ALLOWED`).
  'store_credit',
  // RX-48: paid with a gift voucher (`voucherCode` names it; only its hash is
  // stored). Stored value as above; partial redemption leaves the rest on the
  // voucher. Online only (`VOUCHER_OFFLINE_NOT_ALLOWED`).
  'gift_voucher',
] as const;
export type OrderPaymentMethod = (typeof ORDER_PAYMENT_METHODS)[number];

/**
 * QA-F1 (RCP-2): a payment or refund method as a printed bill names it.
 * Bills stay English (i18n decision D1), so these are plain English words,
 * never the stored code (`on_account`, `return_credit`). The receipt sheet,
 * the thermal receipt (API and devices) and the invoice email all use it.
 */
export const PRINTED_PAYMENT_METHOD_LABELS: Readonly<Record<OrderPaymentMethod, string>> = {
  cash: 'Cash',
  card: 'Card',
  upi: 'UPI',
  net_banking: 'Bank transfer',
  wallet: 'Other digital',
  razorpay: 'Paid online',
  stripe: 'Paid online',
  other: 'Other',
  aggregator: 'Paid to the app',
  return_credit: 'Return credit',
  on_account: 'On account',
  store_credit: 'Store credit',
  gift_voucher: 'Gift voucher',
};

/** Printed word for a payment method, or a refund method (`exchange_credit`, `original`). */
export function printedPaymentMethod(method: string | null | undefined): string {
  if (!method) return 'Other';
  if (method === 'exchange_credit') return 'Return credit';
  if (method === 'original') return 'Original payment';
  return (
    (PRINTED_PAYMENT_METHOD_LABELS as Readonly<Record<string, string>>)[method] ??
    method.replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase())
  );
}

/**
 * ORD-5: payment methods that move no money (`return_credit`, and RX-31's
 * `on_account`). They settle a
 * bill and its invoice counts as a sale, but money-received figures, the
 * payment mix and the cash drawer leave them out.
 */
export const NON_MONEY_PAYMENT_METHODS = [
  'return_credit',
  // RX-31: a receivable, not money received (see `on_account` above).
  'on_account',
  // RX-48: stored value, money received when it was topped up or sold.
  'store_credit',
  'gift_voucher',
] as const satisfies readonly OrderPaymentMethod[];

/** RX-31: the tender that puts a bill on the customer's account. */
export const ON_ACCOUNT_TENDER = 'on_account' as const satisfies OrderPaymentMethod;

/** RX-31: true for a payment that is a receivable, not money (`on_account`). */
export function isOnAccountMethod(method: string | null | undefined): boolean {
  return method === ON_ACCOUNT_TENDER;
}

/**
 * ORD-5: `Refund.method` of a return settled as credit instead of money
 * (`exchange_credit`). The GST credit note is still issued; no money leaves,
 * so refund figures in money terms leave it out.
 */
export const NON_MONEY_REFUND_METHODS = [
  'exchange_credit',
  // RX-48: a return settled to the customer's wallet (`store_credit`), or a
  // wallet / voucher payment refunded back onto its stored value.
  'store_credit',
  'gift_voucher',
] as const;

/** ORD-5: true for a payment or refund method that moves no money. */
export function isNonMoneyMethod(method: string | null | undefined): boolean {
  return (
    !!method &&
    ((NON_MONEY_PAYMENT_METHODS as readonly string[]).includes(method) ||
      (NON_MONEY_REFUND_METHODS as readonly string[]).includes(method))
  );
}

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
