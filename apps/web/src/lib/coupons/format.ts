import { dateKey, formatDateKey, formatMoney, type CouponView } from '@ocopus/client-core';
import type { BadgeTone } from '@ocopus/ui';

/**
 * Coupon words (customers-brief §5.5): the rule, uses, window and status as
 * the list, the summary rail and the detail say them. Every figure is the
 * server's; dates are business-timezone days.
 */

export type CouponStatus = 'active' | 'scheduled' | 'expired' | 'inactive' | 'archived';
export type DiscountType = 'percent' | 'flat' | 'free_delivery';
export type CouponChannel = 'pos' | 'qr' | 'online';

export const COUPON_CHANNELS: readonly { value: CouponChannel; label: string }[] = [
  { value: 'pos', label: 'POS' },
  { value: 'qr', label: 'QR' },
  { value: 'online', label: 'Online' },
];

const STATUS: Record<CouponStatus, { label: string; tone: BadgeTone }> = {
  active: { label: 'Active', tone: 'success' },
  scheduled: { label: 'Scheduled', tone: 'info' },
  expired: { label: 'Expired', tone: 'neutral' },
  inactive: { label: 'Inactive', tone: 'warning' },
  archived: { label: 'Archived', tone: 'outline' },
};

export function couponStatus(status: string): { label: string; tone: BadgeTone } {
  return STATUS[status as CouponStatus] ?? { label: status, tone: 'neutral' };
}

/** `10` → `10 %`; `12.5` → `12.5 %`. */
function percent(value: number): string {
  return `${Number.isInteger(value) ? value : value.toFixed(2).replace(/0+$/, '')} %`;
}

/** "10 % off, up to ₹100.00" · "₹50.00 off" · "Free delivery". */
export function ruleInWords(
  rule: {
    discountType: string;
    discountValue: number | string | null;
    maxDiscount?: number | string | null;
  },
  currency: string,
): string {
  if (rule.discountType === 'free_delivery') return 'Free delivery';
  const value = Number(rule.discountValue ?? 0);
  if (rule.discountType === 'percent') {
    const cap = rule.maxDiscount;
    const capped = cap !== null && cap !== undefined && cap !== '' && Number(cap) > 0;
    return `${percent(value)} off${capped ? `, up to ${formatMoney(cap, currency)}` : ''}`;
  }
  return `${formatMoney(rule.discountValue ?? 0, currency)} off`;
}

/** "38 / 100" with a limit, "38" without. */
export function usesLabel(c: Pick<CouponView, 'redemptionCount' | 'totalRedemptionLimit'>): string {
  return c.totalRedemptionLimit
    ? `${c.redemptionCount} / ${c.totalRedemptionLimit}`
    : String(c.redemptionCount);
}

/** A business day as "1 Nov", with the year only when it isn't this year. */
export function shortDay(key: string, todayKey: string): string {
  const full = formatDateKey(key);
  return key.slice(0, 4) === todayKey.slice(0, 4) ? full.replace(/\s\d{4}$/, '') : full;
}

/** The business day an instant falls on. */
export function businessDay(instant: string | null, timeZone: string): string | null {
  return instant ? dateKey(instant, { timeZone }) : null;
}

/** "From 1 Nov" · "Until 30 Nov" · "1 Nov – 30 Nov" · "Always" (business days). */
export function windowLabel(
  c: Pick<CouponView, 'validFrom' | 'validUntil'>,
  timeZone: string,
  todayKey: string,
): string {
  const from = businessDay(c.validFrom, timeZone);
  const until = businessDay(c.validUntil, timeZone);
  if (from && until) return `${shortDay(from, todayKey)} – ${shortDay(until, todayKey)}`;
  if (from) return `From ${shortDay(from, todayKey)}`;
  if (until) return `Until ${shortDay(until, todayKey)}`;
  return 'Always';
}

const RELEASE: Record<string, string> = {
  order_cancelled: 'Order cancelled',
  order_refunded: 'Refunded',
  removed: 'Removed',
};

export function releaseReason(reason: string | null): string {
  return reason ? (RELEASE[reason] ?? 'Released') : 'Released';
}

/** "At the till, by QR and online". */
export function channelsInWords(channels: readonly string[]): string {
  const words = (['pos', 'qr', 'online'] as const)
    .filter((c) => channels.includes(c))
    .map((c) => (c === 'pos' ? 'at the till' : c === 'qr' ? 'by QR' : 'online'));
  if (words.length === 0) return 'Nowhere yet';
  const last = words.pop() ?? '';
  const text = words.length ? `${words.join(', ')} and ${last}` : last;
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/** A code as the server stores it: upper case, `[A-Z0-9_-]`. */
export function cleanCode(raw: string): string {
  return raw
    .toUpperCase()
    .replace(/[^A-Z0-9_-]/g, '')
    .slice(0, 40);
}
