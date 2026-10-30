import { formatMoney, formatTime, signedMoney, type MoneyAmount } from '@ocopus/client-core';
import type { BadgeTone, ChartTone } from '@ocopus/ui';
import { m } from '@ocopus/i18n/messages';
import { orderTypeLabel } from '$lib/i18n/labels';

/**
 * Display helpers for Finance. Every amount is a server figure; these only
 * format it (Intl via client-core, the business or row currency).
 */

export const money = (amount: MoneyAmount, currency: string) => formatMoney(amount, currency);
export const signed = (amount: MoneyAmount, currency: string) =>
  signedMoney(amount, currency, 'always');
/** A refund or cash-out as a negative: "−₹300.00". */
export const minus = (amount: number, currency: string) => signedMoney(-Math.abs(amount), currency);

export const clock = (iso: string | Date | null | undefined, timeZone: string) =>
  iso ? formatTime(iso, { timeZone }) : '';

/** Payment method words, called at render time so they follow the UI language. */
const METHOD_LABELS: Record<string, () => string> = {
  cash: m.finance_method_cash,
  card: m.finance_method_card,
  upi: m.finance_method_upi,
  net_banking: m.finance_method_net_banking,
  wallet: m.finance_method_wallet,
  razorpay: () => 'Razorpay',
  stripe: () => 'Stripe',
  other: m.finance_method_other,
  aggregator: m.finance_method_aggregator,
  // RX-31: put on the customer's account (a receivable, not money).
  on_account: m.finance_method_on_account,
};

export const methodLabel = (method: string) => (METHOD_LABELS[method] ?? m.finance_method_other)();

/**
 * UI-4d: an order channel from the payments summary (`byChannel`) in words:
 * how it came in (Table QR, Online, Delivery apps), else the order type.
 */
const CHANNEL_LABELS: Record<string, () => string> = {
  table_qr: m.finance_u4_channel_table_qr,
  online: m.finance_u4_channel_online,
  apps: m.finance_u4_channel_apps,
  appointment: m.finance_u4_channel_appointment,
  other: m.finance_u4_channel_other,
};
export const channelLabel = (channel: string) =>
  CHANNEL_LABELS[channel]?.() ?? (orderTypeLabel(channel) || m.finance_u4_channel_other());

/** "card, wallet and net banking" (proper nouns keep their capitals). */
export function listInWords(labels: readonly string[]): string {
  const words = labels.map((l) => (/^(UPI|Razorpay|Stripe)$/.test(l) ? l : l.toLowerCase()));
  return words.length <= 1
    ? (words[0] ?? '')
    : m.finance_list_two({ first: words.slice(0, -1).join(', '), last: words.at(-1) ?? '' });
}

/** Method-mix order and chart tones (D13; one tone per method, no pies). */
export const METHOD_TONES: Record<string, ChartTone> = {
  cash: 1,
  upi: 2,
  card: 3,
  net_banking: 4,
  wallet: 5,
  razorpay: 6,
  stripe: 7,
  other: 8,
};

export interface StatusView {
  readonly label: string;
  readonly tone: BadgeTone;
}

/** Payment status in words (FIN-FR-08); a self-report says what it waits for. */
export function paymentStatus(status: string, selfReport = false): StatusView {
  switch (status) {
    case 'completed':
      return { label: m.finance_pay_status_completed(), tone: 'success' };
    case 'partially_refunded':
      return { label: m.finance_pay_status_partially_refunded(), tone: 'warning' };
    case 'refunded':
      return { label: m.finance_pay_status_refunded(), tone: 'neutral' };
    case 'pending':
      return selfReport
        ? { label: m.finance_pay_status_self_report(), tone: 'warning' }
        : { label: m.finance_pay_status_pending(), tone: 'warning' };
    case 'failed':
      return { label: m.finance_pay_status_failed(), tone: 'destructive' };
    case 'cancelled':
      return { label: m.finance_pay_status_cancelled(), tone: 'neutral' };
    default:
      return { label: status, tone: 'neutral' };
  }
}

/** The drawer difference in words, with its tone: "Short ₹40.00" / "Over ₹20.00" / "Balanced". */
export function differenceView(
  difference: number | null | undefined,
  currency: string,
): {
  label: string;
  tone: 'success' | 'warning' | 'destructive' | 'neutral';
  icon: 'check-circle' | 'warning' | 'error' | null;
} {
  if (difference === null || difference === undefined)
    return { label: m.finance_diff_not_counted(), tone: 'neutral', icon: null };
  if (difference === 0)
    return { label: m.finance_diff_balanced(), tone: 'success', icon: 'check-circle' };
  if (difference < 0)
    return {
      label: m.finance_diff_short({ amount: money(-difference, currency) }),
      tone: 'destructive',
      icon: 'error',
    };
  return {
    label: m.finance_diff_over({ amount: money(difference, currency) }),
    tone: 'warning',
    icon: 'warning',
  };
}

/** Drawer movement words; call the function at render time. */
export const MOVEMENT_LABELS: Record<string, () => string> = {
  sale: m.finance_movement_sale,
  split_sale: m.finance_movement_split_sale,
  refund: m.finance_movement_refund,
  payout: m.finance_movement_payout,
  adjustment: m.finance_movement_adjustment,
  // RX-31: cash a customer paid against their account.
  receipt: m.finance_movement_receipt,
};
