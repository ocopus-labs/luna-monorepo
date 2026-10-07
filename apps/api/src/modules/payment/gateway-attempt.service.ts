import {
  BadRequestException,
  HttpException,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { Prisma, type PendingGatewayAttempt } from '@prisma/client';
import { PrismaService } from 'src/modules/prisma/prisma.service';
import {
  GatewayChargeNotTakenException,
  clearGatewayAttempts,
  gatewayAttemptPending,
  lockOrderForPayment,
  roundMoney,
} from 'src/lib/payments';
import {
  emitOrderMoneyChanged,
  OrderMoneyChangedEvent,
} from 'src/lib/events/order.events';
import { StripeSettlementService } from './stripe/stripe-settlement.service';
import { RazorpaySettlementService } from './razorpay/razorpay-settlement.service';
import type {
  ArmGatewayAttemptDto,
  GatewayAttemptCheckResponseDto,
  GatewayAttemptDto,
} from './dto/gateway-attempt.dto';

type Gateway = 'stripe' | 'razorpay';

/**
 * BE-POS-06 (Q43): the pending gateway attempt per order.
 *
 * Lifecycle of the one row an order can have:
 *   - `start`  (created) — our server made the Stripe PaymentIntent or the
 *     Razorpay order for this order, so amount and reference are ours;
 *   - `arm`    (armed)   — the gateway may have taken the money: the POS's
 *     confirm/verify reached us, or the client reported it first. From here
 *     the order is guarded: no manual payment or new gateway charge (409
 *     `GATEWAY_ATTEMPT_PENDING`) on any device;
 *   - cleared            — inside the settling transaction (settlement of
 *     that charge, or the order becoming fully paid), on a definitive failure
 *     (no money taken), on cancellation, or by a MANAGER+ with a reason
 *     (audited on the order and in the audit log).
 */
@Injectable()
export class GatewayAttemptService {
  private readonly logger = new Logger(GatewayAttemptService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly stripeSettlement: StripeSettlementService,
    private readonly razorpaySettlement: RazorpaySettlementService,
    @Optional() private readonly eventEmitter?: EventEmitter2,
  ) {}

  private changed(restaurantId: string, orderId: string): void {
    emitOrderMoneyChanged(
      this.eventEmitter,
      new OrderMoneyChangedEvent(restaurantId, orderId, 'gateway_attempt'),
    );
  }

  /** Refuse to start another charge while an armed one guards the order. */
  async assertCanStart(restaurantId: string, orderId: string): Promise<void> {
    const armed = await this.prisma.pendingGatewayAttempt.findFirst({
      where: { restaurantId, orderId, state: 'armed' },
      select: { id: true },
    });
    if (armed) throw gatewayAttemptPending();
  }

  /**
   * Record the charge our server just created (`created`). Replaces an
   * earlier unarmed attempt (a charge that never ran); refuses when an armed
   * one for another charge exists.
   */
  async start(
    restaurantId: string,
    input: {
      orderId: string;
      gateway: Gateway;
      reference: string;
      amount: number;
      currency: string;
      startedBy: string | null;
    },
  ): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      if (!(await lockOrderForPayment(tx, input.orderId, restaurantId))) {
        throw new NotFoundException('Order not found');
      }
      const existing = await tx.pendingGatewayAttempt.findFirst({
        where: { restaurantId, orderId: input.orderId },
      });
      if (existing?.state === 'armed') {
        // Never disarm: the same charge stays armed, another is refused.
        if (existing.reference === input.reference) return;
        throw gatewayAttemptPending();
      }
      const data = {
        gateway: input.gateway,
        reference: input.reference,
        amount: roundMoney(input.amount),
        currency: input.currency,
        state: 'created',
        startedBy: input.startedBy,
        startedAt: new Date(),
        armedAt: null,
        gatewayPaymentId: null,
        gatewaySignature: null,
      };
      if (existing) {
        await tx.pendingGatewayAttempt.updateMany({
          where: { id: existing.id, restaurantId },
          data,
        });
      } else {
        await tx.pendingGatewayAttempt.create({
          data: { ...data, restaurantId, orderId: input.orderId },
        });
      }
    });
  }

  /**
   * The gateway may have taken the money for this charge: arm the guard.
   * `strict` (the client's own report) requires the row our server created.
   * The confirm/verify path is lenient and never throws: money a gateway
   * captured must always reach settlement (which flags any excess for a
   * refund), even for a charge whose row was replaced by another device.
   */
  async arm(
    restaurantId: string,
    orderId: string,
    input: ArmGatewayAttemptDto,
    opts: { strict: boolean },
  ): Promise<GatewayAttemptDto | null> {
    const armed = await this.prisma.$transaction(async (tx) => {
      if (!(await lockOrderForPayment(tx, orderId, restaurantId))) {
        // Lenient (confirm/verify): settlement answers for a missing or
        // deleted order itself (PAYMENT_NOT_APPLIED keeps captured money).
        if (!opts.strict) return null;
        throw new NotFoundException('Order not found');
      }
      const existing = await tx.pendingGatewayAttempt.findFirst({
        where: { restaurantId, orderId },
      });
      if (!existing) {
        if (opts.strict) {
          throw new NotFoundException(
            'No card or online payment was started on this order.',
          );
        }
        return null;
      }
      if (
        existing.gateway !== input.gateway ||
        existing.reference !== input.reference
      ) {
        if (!opts.strict) return null;
        if (existing.state === 'armed') throw gatewayAttemptPending();
        throw new BadRequestException('Payment does not belong to this order');
      }
      const now = new Date();
      await tx.pendingGatewayAttempt.updateMany({
        where: { id: existing.id, restaurantId },
        data: {
          state: 'armed',
          armedAt: existing.armedAt ?? now,
          ...(input.razorpayPaymentId && {
            gatewayPaymentId: input.razorpayPaymentId,
          }),
          ...(input.razorpaySignature && {
            gatewaySignature: input.razorpaySignature,
          }),
        },
      });
      return { ...existing, state: 'armed', armedAt: existing.armedAt ?? now };
    });
    if (armed && armed.state === 'armed') this.changed(restaurantId, orderId);
    return armed ? this.view(armed, null) : null;
  }

  /**
   * A charge definitively took no money: clear its attempt, matched exactly.
   * Stripe: the canceled PaymentIntent (no later attempt can charge it).
   * Razorpay: the failed payment id the row was armed with; a Razorpay order
   * can be retried with another payment, so a failure for one payment never
   * clears a row armed with (or still waiting for) another.
   */
  async clearNotTaken(
    restaurantId: string,
    orderId: string | null,
    match: { stripeIntentId?: string; razorpayPaymentId?: string },
  ): Promise<void> {
    const where = match.stripeIntentId
      ? { gateway: 'stripe', reference: match.stripeIntentId }
      : match.razorpayPaymentId
        ? { gateway: 'razorpay', gatewayPaymentId: match.razorpayPaymentId }
        : null;
    if (!where) return;
    const rows = await this.prisma.pendingGatewayAttempt.findMany({
      where: { restaurantId, ...(orderId && { orderId }), ...where },
      select: { id: true, orderId: true },
    });
    for (const row of rows) {
      await this.prisma.pendingGatewayAttempt.deleteMany({
        where: { id: row.id, restaurantId, ...where },
      });
      this.changed(restaurantId, row.orderId);
    }
  }

  /** The armed attempt guarding an order, for every device (ORD-FR-23). */
  async get(
    restaurantId: string,
    orderId: string,
  ): Promise<{ attempt: GatewayAttemptDto | null }> {
    const order = await this.prisma.order.findFirst({
      where: { id: orderId, restaurantId, deletedAt: null },
      select: { id: true },
    });
    if (!order) throw new NotFoundException('Order not found');
    const row = await this.prisma.pendingGatewayAttempt.findFirst({
      where: { restaurantId, orderId, state: 'armed' },
    });
    return { attempt: row ? await this.viewWithName(restaurantId, row) : null };
  }

  /**
   * "Check again": ask the gateway about the armed charge and settle it the
   * same way confirm/verify would (idempotent on the gateway payment id).
   */
  async check(
    restaurantId: string,
    orderId: string,
    staffId: string,
  ): Promise<GatewayAttemptCheckResponseDto> {
    const row = await this.prisma.pendingGatewayAttempt.findFirst({
      where: { restaurantId, orderId, state: 'armed' },
    });
    if (!row) {
      const order = await this.prisma.order.findFirst({
        where: { id: orderId, restaurantId, deletedAt: null },
        select: { id: true },
      });
      if (!order) throw new NotFoundException('Order not found');
      return {
        state: 'none',
        message: 'Nothing is waiting on this order.',
        attempt: null,
      };
    }
    const gateway = row.gateway as Gateway;
    const attempt = await this.viewWithName(restaurantId, row);
    try {
      const settled =
        gateway === 'stripe'
          ? await this.stripeSettlement.settle(restaurantId, {
              paymentIntentId: row.reference,
              expectedOrderId: orderId,
              source: 'confirm',
              processedBy: staffId,
            })
          : row.gatewayPaymentId
            ? await this.razorpaySettlement.settle(restaurantId, {
                razorpayOrderId: row.reference,
                razorpayPaymentId: row.gatewayPaymentId,
                expectedOrderId: orderId,
                source: 'verify',
              })
            : null;
      if (!settled) {
        return {
          state: 'pending',
          message:
            "Razorpay hasn't confirmed this payment yet. It settles on its own when Razorpay reports it.",
          attempt,
        };
      }
      // A replay (already recorded by the webhook) settles nothing new, so
      // the settling transaction didn't run: clear it here.
      await clearGatewayAttempts(this.prisma, restaurantId, orderId, [
        row.reference,
        ...(row.gatewayPaymentId ? [row.gatewayPaymentId] : []),
      ]);
      this.changed(restaurantId, orderId);
      const extra = settled as {
        refundRequired?: boolean;
        excessAmount?: number;
      };
      return {
        state: 'settled',
        message: 'The payment went through and is recorded on the order.',
        attempt: null,
        paymentId: settled.paymentId,
        alreadyRecorded: settled.alreadyRecorded,
        ...(extra.refundRequired && {
          refundRequired: true,
          excessAmount: extra.excessAmount,
        }),
      };
    } catch (error) {
      if (error instanceof GatewayChargeNotTakenException) {
        await this.clearNotTaken(
          restaurantId,
          orderId,
          gateway === 'stripe'
            ? { stripeIntentId: row.reference }
            : { razorpayPaymentId: row.gatewayPaymentId ?? undefined },
        );
        return {
          state: 'failed',
          message: 'The payment did not go through. No money was taken.',
          attempt: null,
        };
      }
      if (error instanceof HttpException && error.getStatus() < 500) {
        // Not settled, and not proof that no money moved (a card that can
        // still be retried, 3-D Secure, a payment applied elsewhere): keep
        // the guard and say why.
        const body = error.getResponse() as { message?: unknown } | string;
        const said =
          typeof body === 'string'
            ? body
            : typeof body?.message === 'string'
              ? body.message
              : error.message;
        return { state: 'pending', message: said, attempt };
      }
      this.logger.warn(
        `Gateway check for order ${orderId} (${gateway} ${row.reference}) is still unknown: ${(error as Error)?.message}`,
      );
      return {
        state: 'pending',
        message:
          "We couldn't confirm the payment yet. Check again in a moment; don't take another payment.",
        attempt,
      };
    }
  }

  /**
   * MANAGER+ manual clear (ORD-FR-72): the guard is gone on every device and
   * the clear is audited on the order and in the audit log, with the reason.
   */
  async clear(
    restaurantId: string,
    orderId: string,
    staffId: string,
    reason: string,
    context?: { ipAddress?: string; userAgent?: string },
  ): Promise<{ cleared: true; message: string }> {
    const trimmed = reason.trim();
    if (!trimmed) throw new BadRequestException('A reason is required.');
    await this.prisma.$transaction(async (tx) => {
      if (!(await lockOrderForPayment(tx, orderId, restaurantId))) {
        throw new NotFoundException('Order not found');
      }
      const row = await tx.pendingGatewayAttempt.findFirst({
        where: { restaurantId, orderId },
      });
      if (!row) {
        throw new NotFoundException('There is no payment guard on this order.');
      }
      const order = await tx.order.findFirst({
        where: { id: orderId, restaurantId, deletedAt: null },
        select: { auditTrail: true, orderNumber: true },
      });
      if (!order) throw new NotFoundException('Order not found');
      await tx.pendingGatewayAttempt.deleteMany({
        where: { id: row.id, restaurantId },
      });
      const details = {
        gateway: row.gateway,
        reference: row.reference,
        amount: Number(row.amount),
        currency: row.currency,
        startedAt: row.startedAt.toISOString(),
        state: row.state,
        reason: trimmed,
      };
      const auditTrail = [
        ...((order.auditTrail as unknown as Record<string, unknown>[]) ?? []),
        {
          action: 'order.gateway_guard_cleared',
          performedBy: staffId,
          performedAt: new Date().toISOString(),
          details,
        },
      ];
      await tx.order.updateMany({
        where: { id: orderId, restaurantId },
        data: { auditTrail: auditTrail as Prisma.InputJsonValue[] },
      });
      await tx.auditLog.create({
        data: {
          restaurantId,
          userId: staffId,
          action: 'payment.gateway_attempt_cleared',
          resource: 'order',
          resourceId: orderId,
          details: { orderNumber: order.orderNumber, ...details },
          ipAddress: context?.ipAddress,
          userAgent: context?.userAgent,
        },
      });
    });
    this.changed(restaurantId, orderId);
    return {
      cleared: true,
      message: 'Payment guard cleared. You can take payment again.',
    };
  }

  private async viewWithName(
    restaurantId: string,
    row: PendingGatewayAttempt,
  ): Promise<GatewayAttemptDto> {
    let name: string | null = null;
    if (row.startedBy) {
      // Only a member of this business is named.
      const member = await this.prisma.businessUser.findFirst({
        where: { restaurantId, userId: row.startedBy },
        select: { user: { select: { name: true } } },
      });
      name = member?.user?.name ?? null;
    }
    return this.view(row, name);
  }

  private view(
    row: Pick<
      PendingGatewayAttempt,
      | 'orderId'
      | 'gateway'
      | 'reference'
      | 'amount'
      | 'currency'
      | 'startedAt'
      | 'armedAt'
    >,
    startedByName: string | null,
  ): GatewayAttemptDto {
    return {
      orderId: row.orderId,
      gateway: row.gateway as Gateway,
      reference: row.reference,
      amount: Number(row.amount),
      currency: row.currency,
      startedAt: row.startedAt.toISOString(),
      armedAt: row.armedAt ? row.armedAt.toISOString() : null,
      startedByName,
    };
  }
}
