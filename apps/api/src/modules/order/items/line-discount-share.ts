// CH-10: OrderService.assertLineDiscountShareKept, in steps. CH-FX2: an
// unreadable share is refused.
import { ForbiddenException } from '@nestjs/common';
import {
  actsAsManager,
  billDiscountForApproval,
  hasLineDiscounts,
  itemsWithPromotions,
  offlineDiscountFigures,
  pricingPromotionRules,
  STAFF_MAX_DISCOUNT_PERCENT,
} from '@ocopus/domain';
import type { OrderItem, OrderPricing } from '../interfaces';
import type { OrderActor } from '../interfaces/order-service.interface';

type OwnDiscount = Parameters<typeof billDiscountForApproval>[1];
type PromotionRules = ReturnType<typeof pricingPromotionRules>;

const EPSILON = 0.001;

/** RX-21: the live lines with their scheme shares, as the re-price stamps them. */
function liveLines(lines: readonly OrderItem[], rules: PromotionRules) {
  return itemsWithPromotions(
    lines.filter((i) => i.status !== 'cancelled'),
    rules,
  );
}

function ownDiscount(pricing: OrderPricing | null | undefined): OwnDiscount {
  if (!pricing?.discountType || !pricing.discountValue) return null;
  return { type: pricing.discountType, value: pricing.discountValue };
}

/** The percent of the bill the line and bill discounts take off. */
function discountShare(lines: readonly OrderItem[], own: OwnDiscount): number {
  const bill = billDiscountForApproval(lines, own);
  return bill
    ? offlineDiscountFigures(bill.discount, bill.subtotal).percent
    : 0;
}

/**
 * Within the STAFF cap, or no higher than it already was (a manager
 * approved it). CH-FX2: a share that can't be read (NaN, ∞) is refused,
 * never passed; an unreadable share before grandfathers nothing.
 */
function shareKept(next: number, before: number): boolean {
  if (!Number.isFinite(next)) return false;
  if (next <= STAFF_MAX_DISCOUNT_PERCENT + EPSILON) return true;
  return Number.isFinite(before) && next <= before + EPSILON;
}

/**
 * RX-20: a STAFF edit that takes lines off a bill with line discounts
 * (a void, a removal; CH-FX2: a quantity change) may not push what comes
 * off the bill past the STAFF cap, unless it was already past it (a manager approved it): the share
 * is `billDiscountForApproval` over the lines before and after. Without
 * line discounts nothing is checked (as before). 403
 * `DISCOUNT_REQUIRES_MANAGER`; MANAGER+ and system calls pass.
 */
export function assertLineDiscountShareKept(
  before: readonly OrderItem[],
  after: readonly OrderItem[],
  pricing: OrderPricing | null | undefined,
  actor: OrderActor | undefined,
): void {
  if (!actor || actsAsManager(actor.role)) return;
  // RX-21: each side judged with its own scheme shares (a void can break a
  // set or drop a tier), as the re-price will stamp them.
  const rules = pricingPromotionRules(pricing);
  const b = liveLines(before, rules);
  const a = liveLines(after, rules);
  if (!hasLineDiscounts(a)) return;
  const own = ownDiscount(pricing);
  if (shareKept(discountShare(a, own), discountShare(b, own))) return;
  throw new ForbiddenException({
    code: 'DISCOUNT_REQUIRES_MANAGER',
    message: `Taking this off would leave more than ${STAFF_MAX_DISCOUNT_PERCENT}% of the bill discounted. Ask a manager.`,
  });
}
