import {
  BadRequestException,
  ConflictException,
  HttpException,
  Injectable,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from 'src/modules/prisma/prisma.service';
import { PaymentService } from 'src/modules/payment';
import {
  MONEY_EPSILON,
  SETTLED_PAYMENT_STATUSES,
  lockOrderForPayment,
  roundMoney,
} from 'src/lib/payments';
import { OrderService } from './order.service';
import {
  approvalRequiresManager,
  canDecidePendingOrder,
} from './order-approval-access';

type Actor = { role?: string; userId?: string };

/** The lowest bar any order has: a table-QR dine-in one (STAFF+). */
const QR_DINE_IN = { orderSource: 'customer_qr', orderType: 'dine_in' };

/** One automatic refund made (or found) while rejecting an order. */
export interface RejectionRefund {
  paymentId: string;
  amount: number;
  gateway: 'razorpay' | 'stripe';
  /** The refund was already recorded by an earlier reject of this order. */
  replay: boolean;
}

/** The client key for the refund of `paymentId` when `orderId` is rejected. */
export const rejectionRefundKey = (orderId: string, paymentId: string) =>
  `reject:${orderId}:${paymentId}`;

/** The refund reason for a reject: constant, so the keyed body never differs. */
export const REJECTION_REFUND_REASON = 'Order rejected';

/**
 * BE-44: rejecting a prepaid `pending_approval` order (QR or online, paid
 * through the gateway) refunds it automatically through the original gateway,
 * then cancels it. STAFF+ for a table-QR dine-in order, MANAGER+ for an
 * online one (BE-29, BE-QR-04).
 *
 * 1. Under the order lock, the order must still be `pending_approval` (else
 *    409 `ORDER_ALREADY_DECIDED`). Money held outside a gateway (a confirmed
 *    UPI self-report, cash) can't be sent back by us: 400 `REFUND_REQUIRED`
 *    with those payments in `details.payments`, nothing changes.
 * 2. The order is claimed (`timestamps.rejectingAt`), so an accept from
 *    another manager is refused (409 `ORDER_ALREADY_DECIDED`) while its money
 *    is on the way back.
 * 3. Each gateway payment is refunded in full of what it still holds through
 *    `PaymentService.processRefund`, keyed `reject:<orderId>:<paymentId>`: a
 *    retried or concurrent reject replays the same refund, never a second one.
 * 4. With nothing held, the order is cancelled through the normal reject path.
 *
 * Outcomes: success (refunds recorded, order cancelled); `GATEWAY_REFUND_PENDING`
 * (503) / `REFUND_IN_PROGRESS` (409) — the gateway hasn't answered, the order
 * stays waiting and claimed, reject again later; `GATEWAY_REFUND_FAILED`
 * (422) — nothing was refunded, the claim is released.
 */
@Injectable()
export class OrderRejectionService {
  private readonly logger = new Logger(OrderRejectionService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly orders: OrderService,
    private readonly payments: PaymentService,
  ) {}

  async reject(
    businessId: string,
    orderId: string,
    staffId: string,
    reason: string | undefined,
    actor?: Actor,
  ) {
    // Nobody below STAFF (nor ACCOUNTANT) decides any order; whether STAFF
    // may decide this one depends on its source, checked under the lock.
    if (!canDecidePendingOrder(actor?.role, QR_DINE_IN)) {
      throw approvalRequiresManager();
    }

    const plan = await this.claim(businessId, orderId, staffId, actor);
    const refunds: RejectionRefund[] = [];
    for (const p of plan) {
      // The body is fixed per (order, payment), so any reject of this order —
      // a retry, another manager, another reason — replays the same refund
      // under the same key. The manager's reason goes on the cancellation.
      const dto = {
        amount: p.amount,
        refundMethod: p.gateway,
        reason: REJECTION_REFUND_REASON,
        idempotencyKey: rejectionRefundKey(orderId, p.paymentId),
      };
      try {
        let result = (await this.payments.processRefund(
          businessId,
          p.paymentId,
          staffId,
          dto,
        )) as { idempotentReplay?: boolean; resumedPendingRefund?: boolean };
        // An earlier, unrelated refund on this payment was still pending and
        // has just been finished instead: now send ours (same key).
        if (result?.resumedPendingRefund) {
          result = (await this.payments.processRefund(
            businessId,
            p.paymentId,
            staffId,
            dto,
          )) as { idempotentReplay?: boolean };
        }
        refunds.push({
          paymentId: p.paymentId,
          amount: p.amount,
          gateway: p.gateway,
          replay: Boolean(result?.idempotentReplay),
        });
      } catch (error) {
        throw await this.refundFailed(businessId, orderId, p, error);
      }
    }

    const result = await this.orders.rejectQrOrder(
      businessId,
      orderId,
      staffId,
      reason,
      actor,
    );
    return {
      ...result,
      ...(refunds.length > 0 && {
        refunds,
        message: `Order rejected and ${refunds.length === 1 ? 'its payment' : `${refunds.length} payments`} refunded`,
      }),
    };
  }

  /**
   * Decide what to refund and claim the order, under its lock. Returns the
   * gateway payments to refund (empty for an unpaid order).
   */
  private async claim(
    businessId: string,
    orderId: string,
    staffId: string,
    actor?: Actor,
  ) {
    return this.prisma.$transaction(async (tx) => {
      if (!(await lockOrderForPayment(tx, orderId, businessId))) {
        throw new NotFoundException('Order not found');
      }
      const order = await tx.order.findFirst({
        where: { id: orderId, restaurantId: businessId, deletedAt: null },
      });
      if (!order) throw new NotFoundException('Order not found');
      // BE-QR-04: STAFF+ for a table-QR dine-in order, MANAGER+ otherwise.
      if (!canDecidePendingOrder(actor?.role, order)) {
        throw approvalRequiresManager();
      }
      if (order.status !== 'pending_approval') {
        throw new ConflictException({
          code: 'ORDER_ALREADY_DECIDED',
          message:
            order.status === 'cancelled'
              ? 'This order was already rejected.'
              : 'This order was already accepted.',
          details: { status: order.status },
        });
      }

      const rows = await tx.payment.findMany({
        where: {
          orderId,
          restaurantId: businessId,
          deletedAt: null,
          status: { in: [...SETTLED_PAYMENT_STATUSES] },
        },
      });
      const held: Array<{
        paymentId: string;
        amount: number;
        method: string;
        gateway: 'razorpay' | 'stripe' | null;
      }> = [];
      for (const row of rows) {
        const refunded = (
          (row.refunds as unknown as Array<{ amount: number }>) ?? []
        ).reduce((s, r) => s + Number(r.amount), 0);
        const pending = await tx.refund.findMany({
          where: {
            paymentId: row.id,
            restaurantId: businessId,
            status: 'pending',
          },
          select: { amount: true, clientKey: true },
        });
        const ours = pending.find(
          (r) => r.clientKey === rejectionRefundKey(orderId, row.id),
        );
        const otherPending = pending
          .filter((r) => r !== ours)
          .reduce((s, r) => s + Number(r.amount), 0);
        // A refund this reject already started keeps its own amount, so the
        // keyed retry matches it exactly.
        const amount = ours
          ? roundMoney(Number(ours.amount))
          : roundMoney(Number(row.amount) - refunded - otherPending);
        if (amount <= MONEY_EPSILON) continue;
        const gateway = row.gateway ?? row.gatewayType;
        held.push({
          paymentId: row.id,
          amount,
          method: row.method,
          gateway:
            (gateway === 'razorpay' || gateway === 'stripe') &&
            row.gatewayPaymentId
              ? gateway
              : null,
        });
      }
      if (held.length === 0) return [];

      const manual = held.filter((h) => h.gateway === null);
      if (manual.length > 0) {
        const total = roundMoney(manual.reduce((s, h) => s + h.amount, 0));
        throw new BadRequestException({
          code: 'REFUND_REQUIRED',
          message: `This order has ${total} paid outside the online gateway (${[...new Set(manual.map((m) => m.method))].join(', ')}). Refund that to the customer first, then reject the order.`,
          details: {
            payments: manual.map((m) => ({
              paymentId: m.paymentId,
              amount: m.amount,
              method: m.method,
            })),
          },
        });
      }

      const timestamps = (order.timestamps ?? {}) as Record<string, unknown>;
      if (!timestamps.rejectingAt) {
        await tx.order.updateMany({
          where: {
            id: orderId,
            restaurantId: businessId,
            status: 'pending_approval',
          },
          data: {
            timestamps: {
              ...timestamps,
              rejectingAt: new Date().toISOString(),
              rejectingBy: staffId,
            } as Prisma.InputJsonValue,
          },
        });
      }
      return held as Array<{
        paymentId: string;
        amount: number;
        method: string;
        gateway: 'razorpay' | 'stripe';
      }>;
    });
  }

  /**
   * Map a refund failure to the reject's answer. A definitive refusal
   * releases the claim unless another refund of this reject went through or
   * may still; an unknown outcome keeps it.
   */
  private async refundFailed(
    businessId: string,
    orderId: string,
    p: { paymentId: string; amount: number; gateway: string },
    error: unknown,
  ): Promise<HttpException> {
    const code =
      error instanceof HttpException
        ? (error.getResponse() as { code?: string })?.code
        : undefined;
    const details = { orderId, paymentId: p.paymentId, amount: p.amount };
    if (code === 'GATEWAY_REFUND_PENDING' || code === 'REFUND_IN_PROGRESS') {
      return new ServiceUnavailableException({
        code: 'GATEWAY_REFUND_PENDING',
        message: `The refund of ${p.amount} is still pending at ${p.gateway === 'stripe' ? 'Stripe' : 'Razorpay'}. The order stays waiting; reject it again in a few minutes to finish. Don't refund it another way.`,
        details,
      });
    }
    if (!(error instanceof HttpException) || error.getStatus() >= 500) {
      // Unknown: keep the claim so nobody accepts an order mid-refund.
      this.logger.error(
        `Reject of order ${orderId}: refund of payment ${p.paymentId} ended unknown: ${(error as Error)?.message}`,
      );
      return new ServiceUnavailableException({
        code: 'GATEWAY_REFUND_PENDING',
        message:
          "We couldn't confirm the refund yet. The order stays waiting; reject it again in a few minutes. Don't refund it another way.",
        details,
      });
    }
    await this.release(businessId, orderId);
    if (code === 'GATEWAY_REFUND_FAILED') {
      return new UnprocessableEntityException({
        code: 'GATEWAY_REFUND_FAILED',
        message: `${(error.getResponse() as { message?: string }).message ?? 'The gateway refused the refund.'} The order is still waiting for a decision.`,
        details,
      });
    }
    return error;
  }

  /**
   * Drop the reject claim so the order can be accepted again — only when no
   * refund this reject keyed is pending or completed (a refund that already
   * went back, or may still, keeps the order rejected-in-progress). Under the
   * order lock, so it can't race another reject or an accept.
   */
  private async release(businessId: string, orderId: string) {
    await this.prisma.$transaction(async (tx) => {
      if (!(await lockOrderForPayment(tx, orderId, businessId))) return;
      const order = await tx.order.findFirst({
        where: { id: orderId, restaurantId: businessId, deletedAt: null },
        select: { timestamps: true, status: true },
      });
      const ts = { ...((order?.timestamps ?? {}) as Record<string, unknown>) };
      if (!order || order.status !== 'pending_approval' || !ts.rejectingAt) {
        return;
      }
      const live = await tx.refund.findFirst({
        where: {
          restaurantId: businessId,
          clientKey: { startsWith: `reject:${orderId}:` },
          status: { in: ['pending', 'completed'] },
        },
        select: { id: true },
      });
      if (live) return;
      delete ts.rejectingAt;
      delete ts.rejectingBy;
      await tx.order.updateMany({
        where: {
          id: orderId,
          restaurantId: businessId,
          status: 'pending_approval',
        },
        data: { timestamps: ts as Prisma.InputJsonValue },
      });
    });
  }
}
