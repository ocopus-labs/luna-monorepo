import { BadRequestException } from '@nestjs/common';
import { roundMoney } from 'src/lib/payments';

/** Order payment statuses with nothing left to collect. */
export const SETTLED_ORDER_STATUSES = [
  'paid',
  'partially_refunded',
  'refunded',
];

/** The order fields the payability rules read. */
export interface PayableOrder {
  paymentStatus: string;
  status: string;
  balanceDue: unknown;
  orderSource?: string | null;
}

/** How an offline payment lands on the bill (`offlineCashPayability`). */
export interface OfflinePayability {
  balanceDue: number;
  applied: number;
  excess: number;
  touchOrder: boolean;
}

/**
 * Validate an order can take `amount` and return its current balance due.
 * Used both as a fast pre-check and, authoritatively, under the row lock.
 */
export function assertPayable(order: PayableOrder, amount: number): number {
  assertTakesTillMoney(order);
  const balanceDue = Number(order.balanceDue);
  if (amount > balanceDue + 0.001) {
    throw new BadRequestException(
      `Payment amount (${amount}) exceeds balance due (${balanceDue})`,
    );
  }
  return balanceDue;
}

/** An open bill that isn't an app order. */
function assertTakesTillMoney(order: PayableOrder): void {
  // AG-02: an app order is paid to the app in its own create; even if it
  // reopens (a refunded app payment deleted), no till money goes on it.
  if (order.orderSource === 'aggregator') {
    throw new BadRequestException({
      code: 'AGGREGATOR_PAYMENT_NOT_MANUAL',
      message:
        "App orders are paid to the app when they're placed. Nothing else is taken on them.",
    });
  }
  if (SETTLED_ORDER_STATUSES.includes(order.paymentStatus)) {
    throw new BadRequestException('Order is already fully paid');
  }
  if (order.status === 'cancelled') {
    throw new BadRequestException('Cannot add payment to a cancelled order');
  }
}

/** Cancelled, or nothing left to collect: offline money doesn't touch it. */
function settledOrCancelled(order: PayableOrder): boolean {
  return (
    order.status === 'cancelled' ||
    SETTLED_ORDER_STATUSES.includes(order.paymentStatus)
  );
}

/**
 * OFF-03a: how an offline cash payment lands. The cash is in the drawer, so
 * it is always recorded: up to the balance it pays the bill; above it (or
 * on an order already settled or cancelled) the excess is owed back and
 * flagged. App orders still take no till money.
 */
export function offlineCashPayability(
  order: PayableOrder,
  amount: number,
): OfflinePayability {
  if (order.orderSource === 'aggregator') {
    assertPayable(order, amount);
  }
  if (settledOrCancelled(order)) {
    return { balanceDue: 0, applied: 0, excess: amount, touchOrder: false };
  }
  const balanceDue = Math.max(0, Number(order.balanceDue) || 0);
  const applied = roundMoney(Math.min(amount, balanceDue));
  return {
    balanceDue,
    applied,
    excess: roundMoney(amount - applied),
    touchOrder: true,
  };
}
