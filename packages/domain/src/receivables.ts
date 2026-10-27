/**
 * Receivables on account (RX-31, retail-erp-plan §6 lane E).
 *
 * A bill settled with the `on_account` tender (`ON_ACCOUNT_TENDER`) is a sale
 * whose money is still owed by the customer. The customer's receivable is
 *
 *   Σ on-account charges − Σ refunds back onto the account − Σ receipts
 *
 * and each invoice owes its on-account charge less what was refunded onto the
 * account for it and what receipts allocated to it. A customer receipt
 * (`CR-0001`) is money the customer paid against the account, allocated to
 * invoices oldest due first unless named; what is left is an advance applied
 * later. Ageing buckets are the payables' ones (`PAYABLE_AGEING_BUCKETS`).
 *
 * Credit limit and credit days are business terms, not personal data.
 */

import { USER_ROLES } from './roles';

/** How a customer paid a receipt. */
export const CUSTOMER_RECEIPT_METHODS = [
  'cash',
  'upi',
  'card',
  'bank_transfer',
  'cheque',
] as const;
export type CustomerReceiptMethod = (typeof CUSTOMER_RECEIPT_METHODS)[number];

/**
 * Where cash went: `cash_drawer` (the till's open drawer session, a
 * `receipt` movement that raises its expected cash, so it must be open and
 * the receipt dated today) or `cash_in_hand` (office cash, no drawer moves).
 * Every other method lands in its clearing or bank account and names none.
 */
export const CUSTOMER_RECEIPT_CASH_DESTINATIONS = [
  'cash_drawer',
  'cash_in_hand',
] as const;
export type CustomerReceiptCashDestination =
  (typeof CUSTOMER_RECEIPT_CASH_DESTINATIONS)[number];

/** `CR-0001`. */
export function formatCustomerReceiptNumber(n: number): string {
  return `CR-${String(n).padStart(4, '0')}`;
}

/** Most credit a customer may be given (₹1 crore): a typo guard, not a policy. */
export const CUSTOMER_CREDIT_LIMIT_MAX = 10_000_000;
/** Most credit days (a year). */
export const CUSTOMER_CREDIT_DAYS_MAX = 365;

const RECEIVABLE_MANAGERS: readonly string[] = [
  USER_ROLES.SUPER_ADMIN,
  USER_ROLES.FRANCHISE_OWNER,
  USER_ROLES.RESTAURANT_OWNER,
  USER_ROLES.MANAGER,
];

/**
 * Set a customer's credit terms: MANAGER and above.
 */
export function canManageReceivables(role: string | null | undefined): boolean {
  return !!role && RECEIVABLE_MANAGERS.includes(role);
}

/**
 * Record a customer's receipt and apply an advance: MANAGER and above and
 * (QA-F3 ACC-3) ACCOUNTANT, whose bookkeeping it is. Never STAFF. The
 * accountant's cash is `cash_in_hand`: only those who run the drawer put a
 * receipt into it (`cash_drawer`).
 */
export function canRecordReceivableReceipts(role: string | null | undefined): boolean {
  return canManageReceivables(role) || role === USER_ROLES.ACCOUNTANT;
}

/**
 * RX-31b: void a receipt entered by mistake: MANAGER and above (never the
 * accountant, who records them, nor STAFF). The reason is required.
 */
export function canVoidCustomerReceipt(role: string | null | undefined): boolean {
  return canManageReceivables(role);
}

/** RX-31b: the longest void reason kept (500 characters). */
export const CUSTOMER_RECEIPT_VOID_REASON_MAX = 500;

/** RX-31b: a receipt stands (`active`) or was voided (the row stays). */
export const CUSTOMER_RECEIPT_STATUSES = ['active', 'voided'] as const;
export type CustomerReceiptStatus = (typeof CUSTOMER_RECEIPT_STATUSES)[number];

/**
 * Read balances, statements and ageing (money totals): MANAGER and above
 * and ACCOUNTANT. Never STAFF.
 */
export function canSeeReceivables(role: string | null | undefined): boolean {
  return canManageReceivables(role) || role === USER_ROLES.ACCOUNTANT;
}

/** The customer's due date for a bill put on account on `day` (`YYYY-MM-DD`). */
export function receivableDueDate(day: string, creditDays: number): string {
  const d = new Date(`${day}T00:00:00.000Z`);
  d.setUTCDate(d.getUTCDate() + Math.max(0, Math.trunc(creditDays || 0)));
  return d.toISOString().slice(0, 10);
}
