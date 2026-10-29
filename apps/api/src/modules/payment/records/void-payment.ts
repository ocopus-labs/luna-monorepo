import {
  BadRequestException,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';
import type { Order, Payment, Prisma } from '@prisma/client';
import { ON_ACCOUNT_TENDER } from '@ocopus/domain';
import {
  SETTLED_PAYMENT_STATUSES,
  recomputeOrderPaymentState,
} from 'src/lib/payments';
import { lockCustomerForCredit } from 'src/lib/receivables';
import type { PrismaService } from 'src/modules/prisma';
import { lockAndReadOrder } from '../tenders';

type Tx = Prisma.TransactionClient;

/** What deleting a payment needs from the facade. */
export interface VoidPaymentDeps {
  prisma: Pick<PrismaService, 'payment' | '$transaction'>;
  /** BE-ORD-03: tell open order screens, after the write committed. */
  notifyVoid: (businessId: string, orderId: string) => void;
}

/** Who asked, and from where (audit). */
export interface VoidPaymentContext {
  ipAddress?: string;
  userAgent?: string;
}

/** One `DELETE …/payments/:id` request. */
export interface VoidPaymentRequest {
  businessId: string;
  paymentId: string;
  staffId: string;
  context?: VoidPaymentContext;
}

/**
 * Only rows that hold nothing may go: not a pending one (cancel it), not
 * the payment to the app (AG-02: the record of a 9(5) supply, so the order
 * can never reopen for till money), and not one still holding money
 * (ORD-17: refund it, which records the reversal and the drawer cash-out).
 */
function assertDeletable(payment: Payment): void {
  if (payment.status === 'pending') {
    throw new BadRequestException(
      'Cannot delete a pending payment. Cancel it first.',
    );
  }
  if (payment.method === 'aggregator') {
    throw new BadRequestException({
      code: 'AGGREGATOR_PAYMENT_NOT_MANUAL',
      message:
        'A payment to the app stays on the books. Refund it back to the app instead.',
    });
  }
  if (
    (SETTLED_PAYMENT_STATUSES as readonly string[]).includes(payment.status)
  ) {
    throw new BadRequestException(
      'This payment still holds money. Refund it instead of deleting it.',
    );
  }
}

/**
 * RX-31: receipts paid this bill's account: it stays on the books. Checked
 * under the customer's lock (receipts allocate under it). RX-31b: a voided
 * receipt's allocations no longer hold the bill.
 */
async function assertNoAccountReceipts(
  tx: Tx,
  req: VoidPaymentRequest,
  payment: Payment,
  order: Order,
): Promise<void> {
  if (payment.method !== ON_ACCOUNT_TENDER) return;
  if (order.customerId) {
    await lockCustomerForCredit(tx, req.businessId, order.customerId);
  }
  const allocated = await tx.customerReceiptAllocation.count({
    where: {
      businessId: req.businessId,
      orderId: payment.orderId,
      receipt: { voidedAt: null },
    },
  });
  if (allocated > 0) {
    throw new ConflictException({
      code: 'ON_ACCOUNT_CUSTOMER_LOCKED',
      message:
        'Receipts were applied to this bill on account, so its payment stays.',
    });
  }
}

/** The delete under the order's lock, the order re-derived, the audit row. */
async function voidPaymentTx(
  tx: Tx,
  req: VoidPaymentRequest,
  payment: Payment,
): Promise<Payment> {
  const { businessId, paymentId, staffId, context } = req;
  const order = await lockAndReadOrder(tx, payment.orderId, businessId);
  await assertNoAccountReceipts(tx, req, payment, order);
  const deleted = await tx.payment.update({
    where: { id: paymentId },
    data: { deletedAt: new Date() },
  });
  const state = await recomputeOrderPaymentState(tx, order);
  await tx.auditLog.create({
    data: {
      businessId,
      userId: staffId,
      action: 'payment.delete',
      resource: 'payment',
      resourceId: paymentId,
      details: {
        paymentNumber: payment.paymentNumber,
        status: payment.status,
        amount: Number(payment.amount),
        orderPaymentStatus: state.paymentStatus,
        balanceDue: state.balanceDue,
      },
      ipAddress: context?.ipAddress,
      userAgent: context?.userAgent,
    },
  });
  return deleted;
}

/**
 * Soft-delete a payment row. A payment that still holds money (completed /
 * partially refunded) cannot be deleted: that would leave the order "paid"
 * with the money — and any cash in the drawer — gone from every summary
 * (ORD-17). Rows that hold nothing (fully refunded, cancelled, failed) may
 * be deleted; the order's balance and status are then re-derived under its
 * lock.
 */
export async function softDeletePayment(
  deps: VoidPaymentDeps,
  req: VoidPaymentRequest,
) {
  const payment = await deps.prisma.payment.findFirst({
    where: { id: req.paymentId, businessId: req.businessId, deletedAt: null },
  });
  if (!payment) {
    throw new NotFoundException('Payment not found');
  }
  assertDeletable(payment);
  const updated = await deps.prisma.$transaction((tx) =>
    voidPaymentTx(tx, req, payment),
  );
  deps.notifyVoid(req.businessId, payment.orderId);
  return { message: 'Payment deleted successfully', payment: updated };
}
