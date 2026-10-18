import { m } from '@ocopus/i18n/messages';
import { ApiError } from '@ocopus/contract';
import { toPresentedError } from '../errors/handlers';
import { currencyMinorDigits, formatMoney, fromMinorUnits } from '../format/money';
import type { PosQuoteLoyalty } from './documents';

/**
 * Coupons and points on the till's bill (customers-brief §5.3, §8, §9).
 * The server prices both on every quote; this file only turns its answers
 * into words and shows what a number of points is worth while the cashier
 * picks it. Nothing here decides an amount that is charged.
 */

/** As the server stores it (`normalizeCode`): trimmed, upper case. */
export function normaliseCouponCode(code: string): string {
  return code.trim().toUpperCase();
}

/**
 * What `points` are worth at `rate` (currency per point), in minor units,
 * rounded half up to the currency's digits like the server's
 * `redemptionValue`. For the stepper's label only: the bill line is the
 * quote's `pointsDiscountMinor`.
 */
export function pointsValueMinor(points: number, rate: number, currency: string): bigint {
  if (!Number.isInteger(points) || points <= 0 || !(rate > 0)) return 0n;
  const digits = currencyMinorDigits(currency) ?? 2;
  // The rate as an exact decimal: `0.1` → 1 / 10, `0.125` → 125 / 1000.
  const text = rate.toFixed(8).replace(/0+$/, '').replace(/\.$/, '');
  const [whole = '0', fraction = ''] = text.split('.');
  const numerator = BigInt(whole + fraction) * BigInt(points) * 10n ** BigInt(digits);
  const denominator = 10n ** BigInt(fraction.length);
  return (numerator * 2n + denominator) / (denominator * 2n);
}

export const isCouponErrorCode = (code: string | null | undefined): boolean =>
  !!code && code.startsWith('COUPON_');

export const isLoyaltyErrorCode = (code: string | null | undefined): boolean =>
  !!code && code.startsWith('LOYALTY_');

export interface PromotionErrorContext {
  readonly currency: string;
  /** The last quote's points offer, for the cap in money. */
  readonly loyalty?: PosQuoteLoyalty | null;
  /** The coupon's minimum when the picker knows it. */
  readonly minOrderMinor?: bigint | null;
}

const pct = (n: number) => `${Number.isInteger(n) ? n : n.toFixed(1)} %`;

/**
 * The words for a refused coupon or redemption, shown under the field it
 * came from. The server's message is used unless the till can say it with
 * the currency (the cap, a coupon minimum) from the server's own figures.
 */
export function promotionErrorMessage(error: unknown, ctx: PromotionErrorContext): string {
  const code = error instanceof ApiError ? error.code : undefined;
  const money = (minor: bigint) => formatMoney(fromMinorUnits(minor, ctx.currency), ctx.currency);
  switch (code) {
    case 'LOYALTY_REDEMPTION_CAP':
      if (ctx.loyalty && ctx.loyalty.maxValueMinor > 0n) {
        return m.pos_promo_points_cap({
          amount: money(ctx.loyalty.maxValueMinor),
          pct: pct(ctx.loyalty.maxPctOfBill),
        });
      }
      break;
    case 'LOYALTY_BELOW_MINIMUM_REDEMPTION':
      if (ctx.loyalty && ctx.loyalty.minimumRedemption > 0) {
        return m.pos_promo_points_min({
          points: ctx.loyalty.minimumRedemption.toLocaleString('en-IN'),
        });
      }
      break;
    case 'LOYALTY_DISABLED':
      return m.pos_promo_loyalty_off();
    case 'LOYALTY_CUSTOMER_REQUIRED':
      return m.pos_promo_customer_required();
    case 'COUPON_MIN_ORDER_NOT_MET':
      if (ctx.minOrderMinor && ctx.minOrderMinor > 0n) {
        return m.pos_promo_coupon_min({ amount: money(ctx.minOrderMinor) });
      }
      break;
  }
  return toPresentedError(error).message;
}
