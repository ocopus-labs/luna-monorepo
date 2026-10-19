import { dateKey, formatDateKey, formatMoney, type CouponView } from '@ocopus/client-core';
import type { BadgeTone } from '@ocopus/ui';
import { m } from '@ocopus/i18n/messages';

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
  {
    value: 'online',
    get label() {
      return m.coupons_channel_online();
    },
  },
];

const STATUS: Record<CouponStatus, { label: () => string; tone: BadgeTone }> = {
  active: { label: m.coupons_status_active, tone: 'success' },
  scheduled: { label: m.coupons_status_scheduled, tone: 'info' },
  expired: { label: m.coupons_status_expired, tone: 'neutral' },
  inactive: { label: m.coupons_status_inactive, tone: 'warning' },
  archived: { label: m.coupons_status_archived, tone: 'outline' },
};

export function couponStatus(status: string): { label: string; tone: BadgeTone } {
  const s = STATUS[status as CouponStatus];
  return s ? { label: s.label(), tone: s.tone } : { label: status, tone: 'neutral' };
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
  if (rule.discountType === 'free_delivery') return m.coupons_rule_free_delivery();
  const value = Number(rule.discountValue ?? 0);
  if (rule.discountType === 'percent') {
    const cap = rule.maxDiscount;
    const capped = cap !== null && cap !== undefined && cap !== '' && Number(cap) > 0;
    return capped
      ? m.coupons_rule_percent_cap({ percent: percent(value), cap: formatMoney(cap, currency) })
      : m.coupons_rule_percent({ percent: percent(value) });
  }
  return m.coupons_rule_amount({ amount: formatMoney(rule.discountValue ?? 0, currency) });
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
  if (from) return m.coupons_window_from({ day: shortDay(from, todayKey) });
  if (until) return m.coupons_window_until({ day: shortDay(until, todayKey) });
  return m.coupons_window_always();
}

const RELEASE: Record<string, () => string> = {
  order_cancelled: m.coupons_release_cancelled,
  order_refunded: m.coupons_release_refunded,
  removed: m.coupons_release_removed,
};

export function releaseReason(reason: string | null): string {
  const words = reason ? RELEASE[reason] : undefined;
  return words ? words() : m.coupons_release_released();
}

/** "At the till, by QR and online". */
export function channelsInWords(channels: readonly string[]): string {
  const words = (['pos', 'qr', 'online'] as const)
    .filter((c) => channels.includes(c))
    .map((c) =>
      c === 'pos' ? m.coupons_ch_till() : c === 'qr' ? m.coupons_ch_qr() : m.coupons_ch_online(),
    );
  if (words.length === 0) return m.coupons_nowhere();
  const [a = '', b = '', c = ''] = words;
  const text =
    words.length === 3
      ? m.coupons_join_three({ a, b, c })
      : words.length === 2
        ? m.coupons_join_two({ a, b })
        : a;
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/** A code as the server stores it: upper case, `[A-Z0-9_-]`. */
export function cleanCode(raw: string): string {
  return raw
    .toUpperCase()
    .replace(/[^A-Z0-9_-]/g, '')
    .slice(0, 40);
}
