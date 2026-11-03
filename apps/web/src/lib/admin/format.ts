import { formatDate, formatDateTime, formatMoney } from '@ocopus/client-core';
import { BUSINESS_TYPE_CONFIG, type BusinessType } from '@ocopus/domain/browser';

/** "11 Oct, 2:30 pm" for an expected end (maintenance, support sessions). */
export const formatUntil = (iso: string | Date) => formatDateTime(iso);

/** A date or a dash. */
export const dateOrDash = (iso: string | Date | null | undefined) => (iso ? formatDate(iso) : '—');

/** A date-time or a dash. */
export const dateTimeOrDash = (iso: string | Date | null | undefined) =>
  iso ? formatDateTime(iso) : '—';

/** A decimal string in its own currency ("1250.00", "INR" → "₹1,250.00"). */
export const decimalMoney = (amount: string | null | undefined, currency: string) =>
  amount === null || amount === undefined ? '—' : formatMoney(amount, currency);

export const businessTypeLabel = (type: string) =>
  BUSINESS_TYPE_CONFIG[type as BusinessType]?.label ?? type.replace(/_/g, ' ');

/** Platform roles as people read them. */
export const roleLabel = (role: string | null | undefined) =>
  role === 'super_admin' ? 'Super admin' : 'User';

/** A business status pill. */
export function businessStatusView(status: string): {
  label: string;
  tone: 'success' | 'warning' | 'destructive' | 'neutral';
} {
  switch (status) {
    case 'active':
      return { label: 'Active', tone: 'success' };
    case 'suspended':
      return { label: 'Suspended', tone: 'warning' };
    case 'deleted':
      return { label: 'Deleted', tone: 'destructive' };
    default:
      return { label: status.replace(/_/g, ' '), tone: 'neutral' };
  }
}

/** Initials for an avatar-free row. */
export const nameOrEmail = (u: { name?: string | null; email: string }) =>
  u.name?.trim() || u.email;

const SUBSCRIPTION_STATUS_LABELS: Record<string, string> = {
  trialing: 'Trial',
  active: 'Active',
  past_due: 'Payment failed',
  on_hold: 'On hold',
  canceled: 'Cancelled',
  expired: 'Ended',
  failed: 'Failed',
};

/** A subscription row's status in words ("past_due" → "Payment failed"). */
export const subscriptionStatusLabel = (status: string) =>
  SUBSCRIPTION_STATUS_LABELS[status] ?? words(status);

/**
 * A subscription timeline item's status in words. It is an MRR kind, a
 * webhook event type, a payment status or an admin action, so known ones
 * have a label and the rest are spelled out ("subscription.renewed" →
 * "Subscription renewed").
 */
export function timelineStatusWords(status: string): string {
  return SUBSCRIPTION_STATUS_LABELS[status] ?? words(status);
}

function words(s: string): string {
  const t = s.replace(/[._]+/g, ' ').trim();
  return t.charAt(0).toUpperCase() + t.slice(1);
}
