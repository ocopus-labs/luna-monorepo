import { m } from '@ocopus/i18n/messages';

/**
 * Order and payment states in the guest's words (the account, the hub and
 * the live-order pill share them). Message functions, called at render, so a
 * language switch re-words them; an unknown state shows as it came.
 */
const STATUS: Record<string, () => string> = {
  pending: m.store_account_status_pending,
  pending_approval: m.store_account_status_pending,
  active: m.store_account_status_active,
  preparing: m.store_account_status_preparing,
  ready: m.store_account_status_ready,
  serving: m.store_account_status_serving,
  completed: m.store_account_status_completed,
  cancelled: m.store_account_status_cancelled,
  refunded: m.store_account_status_refunded,
};

const PAYMENT: Record<string, () => string> = {
  paid: m.store_account_pay_paid,
  pending: m.store_account_pay_pending,
  partial: m.store_account_pay_partial,
  partially_refunded: m.store_account_pay_partly_refunded,
  refunded: m.store_account_pay_refunded,
};

export function orderStatusText(status: string): string {
  return STATUS[status]?.() ?? status;
}

export function paymentStatusText(status: string): string {
  return PAYMENT[status]?.() ?? status;
}

/** The first letter of a name for a logo-less tile ("A" for Apla Adda). */
export function initialOf(name: string): string {
  return [...name.trim()][0]?.toLocaleUpperCase() ?? '·';
}
