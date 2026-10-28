// CH-9: OrderService.assertDiscountAllowed as a policy table: the range
// rules in the order they always ran, then the STAFF cap (ORD-07).
import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { STAFF_MAX_DISCOUNT_PERCENT } from '@ocopus/domain';
import { getRoleRank, USER_ROLES } from 'src/lib/auth/roles.constants';
import type { OrderActor } from '../interfaces/order-service.interface';
import type { DiscountTerms } from '../interfaces/order-pricing.interface';

/** A discount's figures as the rules judge them. */
interface DiscountFigure {
  type: DiscountTerms['type'];
  value: number;
  subtotal: number;
}

interface RangeRule {
  fails(d: DiscountFigure): boolean;
  error(d: DiscountFigure): BadRequestException;
}

/** Out of range is a 400, checked first and in this order. */
const RANGE_RULES: readonly RangeRule[] = [
  {
    fails: ({ value }) => !Number.isFinite(value) || value < 0,
    error: () => new BadRequestException('Discount must be zero or more'),
  },
  {
    fails: ({ type, value }) => type === 'percentage' && value > 100,
    error: () =>
      new BadRequestException('A percentage discount cannot exceed 100%'),
  },
  {
    fails: ({ type, value, subtotal }) =>
      type === 'fixed' && value > subtotal + 0.001,
    error: ({ value, subtotal }) =>
      new BadRequestException(
        `A fixed discount (${value}) cannot exceed the subtotal (${subtotal})`,
      ),
  },
];

function percentOf({ type, value, subtotal }: DiscountFigure): number {
  if (type === 'percentage') return value;
  return subtotal > 0 ? (value / subtotal) * 100 : 0;
}

function belowManager(actor: OrderActor | undefined): boolean {
  return getRoleRank(actor?.role ?? '') < getRoleRank(USER_ROLES.MANAGER);
}

function overStaffCap(d: DiscountFigure, actor: OrderActor | undefined) {
  return (
    percentOf(d) > STAFF_MAX_DISCOUNT_PERCENT + 0.001 && belowManager(actor)
  );
}

/**
 * Refuse a discount that is out of range, and one above the staff cap
 * unless the actor is a manager or above (ORD-07). There is no dedicated
 * discount permission in roles.constants.ts, so the cap keys on role rank.
 * Above the cap a STAFF member needs a manager's PIN approval (BE-POS-03):
 * with one this answers true and the caller checks or consumes the token.
 */
export function assertDiscountAllowed(
  discount: DiscountTerms,
  subtotal: number,
  actor?: OrderActor,
  hasManagerApproval?: boolean,
): boolean {
  const figure = {
    type: discount.type,
    value: Number(discount.value),
    subtotal,
  };
  const broken = RANGE_RULES.find((rule) => rule.fails(figure));
  if (broken) throw broken.error(figure);
  if (!overStaffCap(figure, actor)) return false;
  if (hasManagerApproval) return true;
  throw new ForbiddenException({
    code: 'DISCOUNT_REQUIRES_MANAGER',
    message: `Discounts above ${STAFF_MAX_DISCOUNT_PERCENT}% need a manager.`,
  });
}
