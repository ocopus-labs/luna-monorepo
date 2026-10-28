// CH-9: OrderService.setOrderCoupon as named steps, in the one transaction
// `withLockedOrder` opens and the statement order it always had: guards →
// the old use released → re-price → the new coupon validated, priced and
// redeemed → audit → points over the cap given back → write; then the socket.
import { ConflictException } from '@nestjs/common';
import { v4 as uuidv4 } from 'uuid';
import { releaseCouponsForOrderTx } from 'src/modules/coupon';
import type {
  OrderAuditEntry,
  OrderDiscount,
  OrderItem,
  OrderPricing,
} from '../interfaces';
import type {
  LockedOrder,
  OrderPricingDeps,
  PromotionChange,
  SetOrderCouponInput,
  Tx,
} from '../interfaces/order-pricing.interface';
import { assertAppOrderEditable } from '../order-aggregator';
import { emitIfChanged } from './promotion-emit';
import { assertPromotionsEditable, hasCouponLine } from './promotion-guards';

/** One coupon change under the order's lock. */
interface CouponStep {
  tx: Tx;
  input: SetOrderCouponInput;
  existing: LockedOrder;
  pricing: OrderPricing;
  /** The code to apply, normalised; null removes the coupon. */
  code: string | null;
}

/** The re-priced bill and the receipt's discount lines. */
interface CouponBill {
  next: OrderPricing;
  discountsApplied: OrderDiscount[];
}

/** The bill with the old coupon (or manual discount) taken off. */
interface WithoutCoupon {
  base: OrderPricing;
  items: OrderItem[];
  bill: CouponBill;
}

function normalisedCode(raw: string | null | undefined): string | null {
  return raw?.trim().toUpperCase() || null;
}

function alreadyApplied(code: string | null, pricing: OrderPricing): boolean {
  return Boolean(code) && pricing.coupon?.code === code;
}

function nothingToRemove(
  code: string | null,
  pricing: OrderPricing,
  existing: LockedOrder,
): boolean {
  if (code) return false;
  if (pricing.coupon) return false;
  return !hasCouponLine(existing);
}

/** A manual discount on the bill (not a coupon's). */
function hasManualDiscount(pricing: OrderPricing): boolean {
  if (pricing.coupon) return false;
  if (!pricing.discountType) return false;
  return Number(pricing.discountAmount) > 0;
}

function assertCouponEditable(
  input: SetOrderCouponInput,
  existing: LockedOrder,
  deps: OrderPricingDeps,
): void {
  assertAppOrderEditable(existing);
  deps.assertInvoiceNotIssued(existing);
  assertPromotionsEditable(
    existing,
    input.dto.expectedUpdatedAt,
    'COUPON_NOT_APPLICABLE',
  );
}

/** Refused over a manual discount (`COUPON_DISCOUNT_LOCKED`). */
function assertNoManualDiscount(step: CouponStep): void {
  if (!step.code) return;
  if (!hasManualDiscount(step.pricing)) return;
  throw new ConflictException({
    code: 'COUPON_DISCOUNT_LOCKED',
    message: 'A manual discount is applied. Remove it before adding a coupon.',
  });
}

function couponLine(code: string, couponId: string, amount: number) {
  return {
    id: uuidv4(),
    code,
    couponId,
    type: 'fixed' as const,
    value: amount,
    amount,
    reason: 'coupon',
  };
}

/**
 * The new coupon priced from its terms and redeemed through
 * `recordRedemption` (locked, capped, one per order).
 */
async function redeemCoupon(
  step: CouponStep & { code: string },
  without: WithoutCoupon,
  deps: OrderPricingDeps,
): Promise<CouponBill> {
  const { tx, existing, code } = step;
  const { base, items, bill } = without;
  const { actor, orderId } = step.input;
  const res = await deps.coupons().validateAndCompute(actor.businessId, code, {
    subtotal: bill.next.subtotal,
    orderType: existing.orderType,
    channel: 'pos',
    audience: 'staff',
    customerId: existing.customerId,
  });
  const next = deps.repriceFrom({ ...base, coupon: res.terms }, items);
  // recordRedemption re-checks against the order's stored subtotal, which
  // a coupon doesn't change.
  await deps.coupons().recordRedemption(tx, {
    couponId: res.terms.couponId,
    businessId: actor.businessId,
    customerId: existing.customerId,
    orderId,
    discountAmount: next.discountAmount,
    channel: 'pos',
    audience: 'staff',
  });
  const line = couponLine(
    res.terms.code,
    res.terms.couponId,
    next.discountAmount,
  );
  return { next, discountsApplied: [...bill.discountsApplied, line] };
}

async function pricedWithoutCoupon(
  step: CouponStep,
  deps: OrderPricingDeps,
): Promise<WithoutCoupon> {
  const { tx, existing, pricing } = step;
  const { actor, orderId } = step.input;
  const items = (existing.items as unknown as OrderItem[]).filter(
    (i) => i.status !== 'cancelled',
  );
  await releaseCouponsForOrderTx(tx, actor.businessId, orderId, 'removed');
  const base: OrderPricing = {
    ...pricing,
    coupon: undefined,
    discountType: undefined,
    discountValue: undefined,
    discountAmount: 0,
  };
  const discountsApplied = (
    (existing.discountsApplied as unknown as OrderDiscount[]) ?? []
  ).filter((d) => !d.couponId);
  return {
    base,
    items,
    bill: { next: deps.repriceFrom(base, items), discountsApplied },
  };
}

function pushCouponTrail(step: CouponStep, next: OrderPricing) {
  const { code, pricing } = step;
  const auditTrail = step.existing.auditTrail as unknown as OrderAuditEntry[];
  auditTrail.push({
    action: code ? 'order.coupon_applied' : 'order.coupon_removed',
    performedBy: step.input.actor.userId,
    performedAt: new Date().toISOString(),
    details: {
      ...(code && { code, amount: next.discountAmount }),
      ...(pricing.coupon && { previousCode: pricing.coupon.code }),
    },
  });
  return auditTrail;
}

/** Points that no longer fit the cap on the new total come back. */
async function releaseDroppedPoints(
  step: CouponStep,
  next: OrderPricing,
  deps: OrderPricingDeps,
): Promise<void> {
  const redemption = step.pricing.loyaltyRedemption;
  if (!redemption) return;
  if (next.loyaltyRedemption) return;
  const { actor, orderId } = step.input;
  await deps.loyalty.releaseRedemptionTx(step.tx, {
    businessId: actor.businessId,
    orderId,
    redemption,
    reason: 'bill changed, points over the cap',
    userId: actor.userId,
  });
}

async function changeCoupon(
  step: CouponStep,
  deps: OrderPricingDeps,
): Promise<PromotionChange> {
  const without = await pricedWithoutCoupon(step, deps);
  const { code } = step;
  const { next, discountsApplied } = code
    ? await redeemCoupon({ ...step, code }, without, deps)
    : without.bill;
  const auditTrail = pushCouponTrail(step, next);
  await releaseDroppedPoints(step, next, deps);
  const written = await deps.writeRepricedOrder(
    step.tx,
    step.existing,
    step.input.actor.userId,
    { pricing: next, auditTrail, discountsApplied, promotionsSettled: true },
  );
  return { order: written.order, changed: true };
}

async function couponInTx(
  tx: Tx,
  existing: LockedOrder,
  input: SetOrderCouponInput,
  deps: OrderPricingDeps,
): Promise<PromotionChange> {
  assertCouponEditable(input, existing, deps);
  const pricing = existing.pricing as unknown as OrderPricing;
  const code = normalisedCode(input.dto.code);
  if (alreadyApplied(code, pricing)) return { order: existing, changed: false };
  if (nothingToRemove(code, pricing, existing)) {
    return { order: existing, changed: false };
  }
  const step: CouponStep = { tx, input, existing, pricing, code };
  assertNoManualDiscount(step);
  return changeCoupon(step, deps);
}

/**
 * Apply a coupon to an unpaid order, or remove it (`code: null`)
 * (BE-CUS-27). Under the order lock: the old use is released, the new
 * coupon priced from its terms and redeemed. Refused over a manual discount
 * (`COUPON_DISCOUNT_LOCKED`). Points on the bill are re-checked against
 * the new total.
 */
export async function setOrderCoupon(
  input: SetOrderCouponInput,
  deps: OrderPricingDeps,
) {
  const { actor, orderId } = input;
  const result = await deps.withLockedOrder(
    actor.businessId,
    orderId,
    (tx, existing) => couponInTx(tx, existing, input, deps),
  );
  return emitIfChanged(actor.businessId, result, deps);
}
