import { m } from '@ocopus/i18n/messages';
import { ApiError } from '@ocopus/contract';
import {
  orderPromotionHints,
  pricingPromotionRules,
  type PromotionHint,
} from '@ocopus/domain/browser';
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

// ── Scheme hints (RX-22) ─────────────────────────────────────────────────

/**
 * The hints for an order this till holds (the offline estimate, a local
 * order): the shared domain rule over its live lines and the schemes it was
 * rung up with, exactly what the server's quote answers online.
 */
export function localOrderHints(
  order: { readonly items: readonly unknown[]; readonly pricing?: unknown } | null | undefined,
): PromotionHint[] {
  if (!order) return [];
  return orderPromotionHints(
    order.items as Parameters<typeof orderPromotionHints>[0],
    pricingPromotionRules(order.pricing as Parameters<typeof pricingPromotionRules>[0]),
  );
}

/** A hint in words ("Add 1 more to get 1 free"). `currency` formats a bill tier's amounts. */
export function promotionHintText(hint: PromotionHint, currency: string): string {
  const count = String(hint.addQty ?? 0);
  const amount = (v: number | undefined) => formatMoney(String(v ?? 0), currency);
  switch (hint.kind) {
    case 'buy_x_get_y':
      return (hint.getPercent ?? 100) >= 100
        ? m.pos_hint_bxgy_free({ count, get: String(hint.getQty ?? 1) })
        : m.pos_hint_bxgy_off({
            count,
            get: String(hint.getQty ?? 1),
            percent: String(hint.getPercent ?? 0),
          });
    case 'n_for_price':
      return m.pos_hint_bundle({
        count,
        bundle: String(hint.bundleQty ?? 0),
        amount: amount(hint.bundlePrice),
      });
    case 'bill_tier':
      return hint.tier?.type === 'fixed'
        ? m.pos_hint_tier_amount({ amount: amount(hint.addAmount), off: amount(hint.tier.value) })
        : m.pos_hint_tier_percent({
            amount: amount(hint.addAmount),
            percent: String(hint.tier?.value ?? 0),
          });
    default:
      return '';
  }
}
