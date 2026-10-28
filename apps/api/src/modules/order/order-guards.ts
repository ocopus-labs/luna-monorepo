// CH-10: OrderService's static guards (moved out of order.service.ts,
// unchanged; the service keeps each as a static alias).
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
} from '@nestjs/common';
import {
  invoiceIssued,
  lineDiscountProblem,
  type OrderApprovalAction,
} from '@ocopus/domain';
import { getRoleRank, USER_ROLES } from 'src/lib/auth/roles.constants';
import { SETTLED_ORDER_PAYMENT_STATUSES } from './config/order.config';
import type {
  InvoiceFacts,
  PaymentStatusFact,
} from './interfaces/order-facade.interface';
import type { OrderActor } from './interfaces/order-service.interface';
import type { PricedLine } from './order-line-pricing';

export function assertLineDiscounts(
  priced: ReadonlyArray<Pick<PricedLine, 'totalPrice'>>,
  items: ReadonlyArray<{ discount?: { type: string; value: number } | null }>,
): void {
  items.forEach((item, lineIndex) => {
    const reason = lineDiscountProblem(
      priced[lineIndex]?.totalPrice ?? 0,
      item.discount,
    );
    if (!reason) return;
    throw new BadRequestException({
      code: 'LINE_DISCOUNT_INVALID',
      message:
        reason === 'above_line'
          ? 'A line discount can’t be more than the line.'
          : reason === 'above_100'
            ? 'A percentage line discount can’t exceed 100%.'
            : 'A line discount must be zero or more.',
      details: { lineIndex, reason },
    });
  });
}

export function roundItemsWithoutSaleFields<T extends object>(
  items: readonly T[],
  lenient: boolean,
): T[] {
  const at = items.findIndex((i) => {
    const line = i as { discount?: unknown; soldBy?: unknown };
    return (
      (line.discount !== undefined && line.discount !== null) || !!line.soldBy
    );
  });
  if (at < 0) return [...items];
  if (!lenient) {
    throw new BadRequestException({
      code: 'LINE_DISCOUNT_CREATE_ONLY',
      message:
        'Line discounts and salespeople are given when the sale is rung up, not on a later round.',
      details: { lineIndex: at },
    });
  }
  return items.map((i) => {
    const {
      discount: _d,
      soldBy: _s,
      ...rest
    } = i as {
      discount?: unknown;
      soldBy?: unknown;
    };
    return rest as T;
  });
}

export function managerApprovalRequired(
  action: OrderApprovalAction,
): ForbiddenException {
  return new ForbiddenException({
    code: 'MANAGER_APPROVAL_REQUIRED',
    message:
      action === 'void_after_kot'
        ? 'This line went to the kitchen. Voiding it needs a manager’s approval.'
        : 'This order went to the kitchen or has a payment. Cancelling it needs a manager’s approval.',
    details: { action },
  });
}

export function offlineIdConflict(): ConflictException {
  return new ConflictException({
    code: 'OFFLINE_ID_CONFLICT',
    message: 'This id is already in use. Create the action again.',
  });
}

export function assertInvoiceNotIssued(order: InvoiceFacts): void {
  if (
    !invoiceIssued({
      invoiceNumber: order.invoiceNumber,
      invoicedAt: order.invoicedAt,
      total: (order.pricing as { total?: unknown } | null)?.total as number,
      paymentStatus: order.paymentStatus,
    })
  ) {
    return;
  }
  throw new ConflictException({
    code: 'ORDER_INVOICE_ISSUED',
    message:
      'This order’s tax invoice is already issued, so it can’t change. Start a new order for more items; give money back with a refund.',
    details: { invoiceNumber: order.invoiceNumber ?? null },
  });
}

export function assertCanEditSettledOrder(
  order: PaymentStatusFact,
  actor?: OrderActor,
): boolean {
  const settled = SETTLED_ORDER_PAYMENT_STATUSES.includes(order.paymentStatus);
  if (!settled) return false;
  if (getRoleRank(actor?.role ?? '') < getRoleRank(USER_ROLES.MANAGER)) {
    throw new ForbiddenException({
      code: 'PAID_ORDER_EDIT_REQUIRES_MANAGER',
      message: 'This order is already paid. A manager must make changes to it.',
    });
  }
  return true;
}
