import { formatMoney, formatTime, signedMoney, type MoneyAmount } from '@ocopus/client-core';
import type { BadgeTone, ChartTone } from '@ocopus/ui';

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

const METHOD_LABELS: Record<string, string> = {
  cash: 'Cash',
  card: 'Card',
  upi: 'UPI',
  net_banking: 'Net banking',
  wallet: 'Wallet',
  razorpay: 'Razorpay',
  stripe: 'Stripe',
  other: 'Other',
  aggregator: 'Paid to app',
};

export const methodLabel = (m: string) => METHOD_LABELS[m] ?? 'Other';

/** "card, wallet and net banking" (proper nouns keep their capitals). */
export function listInWords(labels: readonly string[]): string {
  const words = labels.map((l) => (/^(UPI|Razorpay|Stripe)$/.test(l) ? l : l.toLowerCase()));
  return words.length <= 1
    ? (words[0] ?? '')
    : `${words.slice(0, -1).join(', ')} and ${words.at(-1)}`;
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
      return { label: 'Completed', tone: 'success' };
    case 'partially_refunded':
      return { label: 'Partially refunded', tone: 'warning' };
    case 'refunded':
      return { label: 'Refunded', tone: 'neutral' };
    case 'pending':
      return selfReport
        ? { label: 'Self-report · awaiting confirmation', tone: 'warning' }
        : { label: 'Pending', tone: 'warning' };
    case 'failed':
      return { label: 'Failed', tone: 'destructive' };
    case 'cancelled':
      return { label: 'Cancelled', tone: 'neutral' };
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
    return { label: 'Not counted', tone: 'neutral', icon: null };
  if (difference === 0) return { label: 'Balanced', tone: 'success', icon: 'check-circle' };
  if (difference < 0)
    return { label: `Short ${money(-difference, currency)}`, tone: 'destructive', icon: 'error' };
  return { label: `Over ${money(difference, currency)}`, tone: 'warning', icon: 'warning' };
}

export const MOVEMENT_LABELS: Record<string, string> = {
  sale: 'Sale',
  split_sale: 'Split sale',
  refund: 'Refund',
  payout: 'Payout',
  adjustment: 'Adjustment',
};
