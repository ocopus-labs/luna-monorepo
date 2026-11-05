import { formatDateKey, formatMoney } from '@ocopus/client-core';
import type { EstimateStatus } from '@ocopus/domain/browser';
import { m } from '@ocopus/i18n/messages';

/**
 * RX-70: words and tones for estimates. Every amount is the server's
 * (decimal strings); these only format them.
 */

/** The tones `StatusBadge` takes. */
type StatusTone = 'neutral' | 'primary' | 'success' | 'warning' | 'destructive' | 'info';

export const ESTIMATE_STATUS_TONE: Record<EstimateStatus, StatusTone> = {
  draft: 'neutral',
  sent: 'info',
  accepted: 'success',
  declined: 'destructive',
  expired: 'warning',
  converted: 'primary',
};

export function estimateStatusLabel(status: EstimateStatus): string {
  switch (status) {
    case 'draft':
      return m.orders_est_status_draft();
    case 'sent':
      return m.orders_est_status_sent();
    case 'accepted':
      return m.orders_est_status_accepted();
    case 'declined':
      return m.orders_est_status_declined();
    case 'expired':
      return m.orders_est_status_expired();
    case 'converted':
      return m.orders_est_status_converted();
  }
}

/** The list's status filter (`all` = no filter). */
export const ESTIMATE_LIST_FILTERS = [
  'all',
  'draft',
  'sent',
  'accepted',
  'expired',
  'converted',
  'declined',
] as const;
export type EstimateListFilter = (typeof ESTIMATE_LIST_FILTERS)[number];

export function listFilterLabel(f: EstimateListFilter): string {
  return f === 'all' ? m.common_all() : estimateStatusLabel(f);
}

/** A server money string in the business currency (`₹1,200.00`). */
export function estimateMoney(
  amount: string | number | null | undefined,
  currency: string,
): string {
  return formatMoney(amount ?? 0, currency);
}

/** "Valid until 20 Nov", "Expires today", "Expired 3 days ago". */
export function validityLabel(validUntil: string, daysLeft: number): string {
  if (daysLeft < 0) return m.orders_est_expired_days_ago({ days: String(-daysLeft) });
  if (daysLeft === 0) return m.orders_est_expires_today();
  if (daysLeft <= 3) return m.orders_est_expires_in_days({ days: String(daysLeft) });
  return m.orders_est_valid_until({ date: formatDateKey(validUntil) });
}

/** Who it is for: the customer's or walk-in's name, else "Walk-in". */
export function partyLabel(party: {
  name: string | null;
  walkIn: boolean;
  phoneLast4: string | null;
}): string {
  if (!party.name) return m.orders_est_walk_in();
  return party.phoneLast4
    ? m.orders_est_party_with_phone({ name: party.name, last4: party.phoneLast4 })
    : party.name;
}

/** A GST rate as printed ("18%", "0.25%"). */
export function rateLabel(rate: number): string {
  return `${Number(rate.toFixed(2))}%`;
}
