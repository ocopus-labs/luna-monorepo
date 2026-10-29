import type { BusinessId } from '@ocopus/domain';
import type { Prisma } from '@prisma/client';
import { normalizePhone } from 'src/lib/common/utils/phone.util';

/**
 * CX5 (plan §4.12): a signed-in account whose phone is verified and, when a
 * checkout phone is given, is that phone (canonical E.164). A typed number
 * alone never counts as verified.
 */
export function hasVerifiedPhone(
  endCustomer: Record<string, unknown> | undefined,
  checkoutPhone: string | null,
): boolean {
  if (!endCustomer || endCustomer.phoneNumberVerified !== true) return false;
  const own = normalizePhone(
    typeof endCustomer.phoneNumber === 'string'
      ? endCustomer.phoneNumber
      : null,
  );
  if (!own) return false;
  return checkoutPhone === null || normalizePhone(checkoutPhone) === own;
}

/**
 * QA-6 P1-3: the account a coupon and the per-business guest record may be
 * keyed on. With sign-in at checkout on, the session is required and linked
 * as before (CX4). With it off, any valid session places the order *for the
 * account* (`orders.end_customer_id`), but only an account whose own phone is
 * OTP-verified is an identity here: the guest record is linked by that
 * verified number and identity-gated coupons (first order, per customer)
 * count it. An unverified account (a Google sign-in) is a guest for those, so
 * a throwaway account never claims a typed number's record, its points or a
 * fresh first-order coupon.
 */
export function checkoutIdentity(
  endCustomer: Record<string, unknown> | undefined,
  signInRequired: boolean,
): Record<string, unknown> | undefined {
  if (!endCustomer || typeof endCustomer.id !== 'string') return undefined;
  if (signInRequired) return endCustomer;
  return hasVerifiedPhone(endCustomer, null) ? endCustomer : undefined;
}

/**
 * QA-6: the identity a coupon is keyed on before checkout (quote), the same
 * one the checkout will use: the account id when it counts as an identity,
 * and whether a session came along that doesn't (an unverified account).
 */
export function couponIdentity(
  endCustomer: Record<string, unknown> | undefined,
  signInRequired: boolean,
): { endCustomerId: string | undefined; accountUnverified: boolean } {
  const identity = checkoutIdentity(endCustomer, signInRequired);
  return {
    endCustomerId: identity?.id as string | undefined,
    accountUnverified: !!endCustomer?.id && !identity,
  };
}

/**
 * A customer's earlier orders at a business, as the first-order rules count
 * them.
 *
 * - Default (`firstOrderOnly` coupons): non-cancelled, non-deleted orders.
 *   Must match CouponService.recordRedemption, which counts the same rows —
 *   otherwise a preview could accept what checkout then refuses.
 * - `settledOnly` (CX5 "first order must be prepaid", plan §4.12): only
 *   orders the guest actually paid or received, so an abandoned unpaid order
 *   doesn't unlock cash on delivery.
 */
export function customerOrdersWhere(
  businessId: BusinessId,
  customerId: string,
  opts: { settledOnly?: boolean } = {},
): Prisma.OrderWhereInput {
  const scope = { businessId, customerId, deletedAt: null };
  return opts.settledOnly
    ? { ...scope, OR: [{ paymentStatus: 'paid' }, { status: 'completed' }] }
    : { ...scope, status: { notIn: ['cancelled'] } };
}
