import {
  BadRequestException,
  ForbiddenException,
  UnprocessableEntityException,
} from '@nestjs/common';
import type { DeliverySettings } from '@ocopus/domain';
import type { GuestDeliveryCharge } from 'src/lib/packs/guest-delivery.port';
import type { CouponResult } from 'src/modules/coupon';
import type { OnlineCartPrice } from './online-cart-price';
import { exceptionMessage } from './online-order-rules';

/** The quote's coupon line: applied with its amount, or why not. */
export type QuoteCoupon =
  | {
      code: string;
      applied: true;
      description: string | null;
      discountAmount: number;
      freeDelivery: boolean;
      checkedAtPlace: boolean;
    }
  | { code: string; applied: false; reason: string };

/**
 * A refused code (or coupons switched off, FEATURE_DISABLED) is a quote
 * line, not a failed quote.
 */
export function isCouponRefusal(error: unknown): boolean {
  return (
    error instanceof BadRequestException ||
    error instanceof UnprocessableEntityException ||
    error instanceof ForbiddenException
  );
}

/** Coupon rules that need the guest's identity (first order, per customer). */
const isIdentityGated = (couponResult: CouponResult) =>
  couponResult.coupon.firstOrderOnly === true ||
  couponResult.coupon.perCustomerLimit != null;

/** An applied coupon as the quote reports it. */
export function appliedQuoteCoupon(
  couponResult: CouponResult,
  endCustomerId: string | undefined,
): QuoteCoupon {
  return {
    code: couponResult.coupon.code,
    applied: true,
    description: couponResult.coupon.description ?? null,
    discountAmount: couponResult.discountAmount,
    freeDelivery: couponResult.freeDelivery,
    // A guest's first-order / per-customer limits are only known from the
    // phone at checkout, which may still refuse the code.
    checkedAtPlace: !endCustomerId && isIdentityGated(couponResult),
  };
}

/** A refused coupon as the quote reports it. */
export function refusedQuoteCoupon(
  code: string,
  error: Parameters<typeof exceptionMessage>[0],
): QuoteCoupon {
  return {
    code: code.trim().toUpperCase(),
    applied: false,
    reason: exceptionMessage(error),
  };
}

const roundKm = (km: number | null) =>
  km !== null ? Math.round(km * 10) / 10 : null;

/** The quote's delivery line: what priced it, the fee, its waivers and ETA. */
export function quoteDeliveryLine(
  delivery: GuestDeliveryCharge,
  couponResult: CouponResult | null,
  price: Pick<OnlineCartPrice, 'pricing' | 'freeDeliveryApplied'>,
  context: {
    deliveryRules: DeliverySettings;
    eta: { from: Date; to: Date } | null;
  },
) {
  const { pricing } = price;
  const { eta } = context;
  return {
    zoneId: delivery.zoneId,
    zoneName: delivery.zoneName,
    // CX5: what priced it (zone wins over band) and how far it is.
    source: delivery.source,
    bandId: delivery.bandId,
    bandMaxKm: delivery.bandMaxKm,
    distanceKm: roundKm(delivery.distanceKm),
    // The matched fee before any waiver; the charged one (and its GST) is
    // `pricing.deliveryFee` / `pricing.deliveryFeeTax`.
    fee: delivery.fee,
    feeWaived: couponResult?.freeDelivery === true,
    freeAboveApplied: price.freeDeliveryApplied,
    freeAbove: context.deliveryRules.freeAbove,
    feeTax: pricing.deliveryFeeTax ?? 0,
    feeTaxRate: pricing.deliveryFeeTaxRate ?? 0,
    estimatedMinutes: delivery.estimatedMinutes,
    etaFrom: eta?.from.toISOString() ?? null,
    etaTo: eta?.to.toISOString() ?? null,
    minOrderAmount: delivery.minOrderAmount,
  };
}
