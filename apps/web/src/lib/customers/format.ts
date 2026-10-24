import { contactText, formatDate, formatPhone, formatMoney } from '@ocopus/client-core';
import type { ConsentRowState } from '@ocopus/ui';
import { m } from '@ocopus/i18n/messages';
import type { CustomersPage } from './access';
import { consentDisplay, consentSourceLabel } from './labels';

/** A server money figure in the business currency. */
export function money(amount: number | string | null | undefined, currency: string): string {
  if (amount === null || amount === undefined) return '—';
  return formatMoney(amount, currency);
}

/** A business-timezone date, or "—" for none. */
export function day(value: string | null | undefined, p: Pick<CustomersPage, 'timezone'>): string {
  return value ? formatDate(value, { timeZone: p.timezone }) : '—';
}

/** The ConsentRow state for a server consent state (null = no consent). */
export function consentRowState(state: string | null | undefined): ConsentRowState {
  return state === 'granted' || state === 'withdrawn' || state === 'unsubscribed' ? state : 'none';
}

/** "since 3 Oct 2026 · recorded by Asha (in person)". */
export function consentDetail(
  c: { updatedAt: string; source: string; updatedByName?: string | null } | null,
  p: Pick<CustomersPage, 'timezone'>,
): string {
  if (!c) return m.cust_consent_never_asked();
  const date = day(c.updatedAt, p);
  const source = consentSourceLabel(c.source);
  return c.updatedByName
    ? m.cust_consent_since_by({ date, name: c.updatedByName, source })
    : m.cust_consent_since({ date, source });
}

export { consentDisplay, contactText, formatPhone };

/** Phone for a row: full for managers, masked for STAFF, "—" when none. */
export function phoneCell(row: { phone: string | null; phoneMasked: string }): string {
  return shownContact(formatPhone(contactText(row.phone))) ?? (row.phoneMasked || '—');
}

/** `contactText`'s English "Unavailable" sentinel, in the UI language. */
export function shownContact(value: string | null): string | null {
  return value === 'Unavailable' ? m.cust_contact_unavailable() : value;
}

/** An order type in words. */
export function orderTypeLabel(type: string): string {
  switch (type) {
    case 'dine_in':
      return m.cust_order_type_dine_in();
    case 'takeaway':
      return m.cust_order_type_takeaway();
    case 'delivery':
      return m.cust_order_type_delivery();
    case 'online':
      return m.cust_order_type_online();
    case 'counter':
      return m.cust_order_type_counter();
    case 'service':
      return m.cust_order_type_service();
    case 'qr':
      return m.cust_order_type_qr();
    default:
      return type.replace(/_/g, ' ');
  }
}

/** An order status in words, with a badge tone. */
export function orderStatusLabel(status: string): {
  label: string;
  tone: 'neutral' | 'success' | 'warning' | 'destructive' | 'info';
} {
  switch (status) {
    case 'completed':
      return { label: m.cust_order_status_completed(), tone: 'success' };
    case 'cancelled':
      return { label: m.cust_order_status_cancelled(), tone: 'neutral' };
    case 'refunded':
      return { label: m.cust_order_status_refunded(), tone: 'warning' };
    case 'pending_approval':
      return { label: m.cust_order_status_awaiting_approval(), tone: 'warning' };
    default:
      return { label: m.cust_order_status_open(), tone: 'info' };
  }
}

/** Payment status in words (refund-aware). */
export function paymentLabel(status: string): string {
  switch (status) {
    case 'paid':
      return m.cust_payment_paid();
    case 'partially_paid':
      return m.cust_payment_part_paid();
    case 'partially_refunded':
      return m.cust_payment_part_refunded();
    case 'refunded':
      return m.cust_payment_refunded();
    case 'pending':
    case 'unpaid':
      return m.cust_payment_unpaid();
    default:
      return status.replace(/_/g, ' ');
  }
}
