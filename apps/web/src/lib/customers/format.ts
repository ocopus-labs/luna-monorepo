import {
  consentDisplay,
  consentSourceLabel,
  contactText,
  formatDate,
  formatPhone,
  formatMoney,
} from '@ocopus/client-core';
import type { ConsentRowState } from '@ocopus/ui';
import type { CustomersPage } from './access';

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
  if (!c) return 'Never asked. Record it when the customer agrees.';
  const by = c.updatedByName ? ` · recorded by ${c.updatedByName}` : '';
  return `since ${day(c.updatedAt, p)}${by} (${consentSourceLabel(c.source)})`;
}

export { consentDisplay, contactText, formatPhone };

/** Phone for a row: full for managers, masked for STAFF, "—" when none. */
export function phoneCell(row: { phone: string | null; phoneMasked: string }): string {
  return formatPhone(contactText(row.phone)) ?? (row.phoneMasked || '—');
}

/** An order type in words. */
export function orderTypeLabel(type: string): string {
  return (
    {
      dine_in: 'Dine-in',
      takeaway: 'Takeaway',
      delivery: 'Delivery',
      online: 'Online',
      qr: 'QR',
    } as Record<string, string>
  )[type] ?? type.replace(/_/g, ' ');
}

/** An order status in words, with a badge tone. */
export function orderStatusLabel(status: string): {
  label: string;
  tone: 'neutral' | 'success' | 'warning' | 'destructive' | 'info';
} {
  switch (status) {
    case 'completed':
      return { label: 'Completed', tone: 'success' };
    case 'cancelled':
      return { label: 'Cancelled', tone: 'neutral' };
    case 'refunded':
      return { label: 'Refunded', tone: 'warning' };
    case 'pending_approval':
      return { label: 'Awaiting approval', tone: 'warning' };
    default:
      return { label: 'Open', tone: 'info' };
  }
}

/** Payment status in words (refund-aware). */
export function paymentLabel(status: string): string {
  return (
    {
      paid: 'Paid',
      partially_paid: 'Part paid',
      partially_refunded: 'Part refunded',
      refunded: 'Refunded',
      pending: 'Unpaid',
      unpaid: 'Unpaid',
    } as Record<string, string>
  )[status] ?? status.replace(/_/g, ' ');
}
