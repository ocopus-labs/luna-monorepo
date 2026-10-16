import { markOrderSalesDays } from 'src/lib/reporting/rollup';
import { NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import {
  lockOrderForPayment,
  roundMoney,
  supersedePendingSelfReport,
} from './order-payment.util';
import { clearGatewayAttempts } from './gateway-attempt.util';
import { invoicedAtStamp, supplyTimeStamp } from './order-payment-state.util';

/**
 * Apply money a payment gateway has actually captured (Razorpay, Stripe, Dodo)
 * to an order. One routine for every gateway so they share the rules that
 * matter:
 *
 *  - the order row is locked (`SELECT … FOR UPDATE`) and re-read; nothing is
 *    computed from a read taken before the lock;
 *  - idempotent on `idempotencyKey` (`<gateway>:<gateway payment id>`, unique
 *    per restaurant): a concurrent or replayed settle comes back as `replay`;
 *  - the Payment records what was captured, `min(captured, balanceDue)` is
 *    applied, and any surplus — or the whole amount when the order is
 *    cancelled, already paid or in another currency — is flagged on
 *    `settlementInfo` (`excessAmount`, `refundRequired`) for a refund. Captured
 *    money is never silently dropped;
 *  - when the order becomes fully paid an open customer self-report is
 *    superseded and the invoice number is assigned, in the same transaction.
 */

export type ExcessReason =
  | 'currency_mismatch'
  | 'order_cancelled'
  | 'order_already_paid'
  | 'exceeds_balance_due';

export interface GatewaySettlementParams {
  restaurantId: string;
  orderId: string;
  idempotencyKey: string;
  gateway: 'razorpay' | 'stripe' | 'dodo';
  /** Captured amount in major units (rupees, dollars). */
  amount: number;
  currency: string;
  /** A PAYMENT_METHODS value; the gateway's raw name goes in settlementInfo. */
  method: string;
  settledVia: string;
  /** Who the order audit trail credits (e.g. 'razorpay', 'customer', staff id). */
  performedBy: string;
  processedBy?: string | null;
  /** Gateway identifiers etc. copied onto the Payment row. */
  paymentFields?: Record<string, unknown>;
  /** Extra settlementInfo keys (e.g. gatewayMethod). */
  settlementInfo?: Record<string, unknown>;
  /** Extra keys for the order audit-trail entry. */
  auditDetails?: Record<string, unknown>;
  paymentNumber: string;
  /**
   * Gateway references of this charge (Stripe intent id; Razorpay order and
   * payment ids). The order's pending gateway attempt (BE-POS-06) for one of
   * them is cleared in this transaction; any attempt is cleared when the
   * order becomes fully paid.
   */
  attemptRefs?: readonly string[];
  /**
   * Assign an invoice number inside this transaction when the order becomes
   * fully paid. Return null when invoicing is off for the business.
   */
  assignInvoiceNumber?: (
    tx: Prisma.TransactionClient,
    restaurantId: string,
  ) => Promise<string | null>;
}

export interface GatewaySettlementApplied {
  kind: 'applied';
  paymentId: string;
  orderId: string;
  orderNumber: string;
  applied: number;
  excess: number;
  excessReason: ExcessReason | null;
  paymentStatus: string;
  balanceDue: number;
  invoiceNumber: string | null;
}

export interface GatewaySettlementReplay {
  kind: 'replay';
  paymentId: string;
  orderId: string;
}

export type GatewaySettlementOutcome =
  GatewaySettlementApplied | GatewaySettlementReplay;

type SettlementPrisma = {
  $transaction: <T>(
    cb: (tx: Prisma.TransactionClient) => Promise<T>,
  ) => Promise<T>;
  payment: Pick<Prisma.TransactionClient['payment'], 'findFirst'>;
};

export function findRecordedPayment(
  client: Pick<Prisma.TransactionClient, 'payment'>,
  restaurantId: string,
  idempotencyKey: string,
) {
  return client.payment.findFirst({
    where: { restaurantId, idempotencyKey },
    select: { id: true, orderId: true },
  });
}

export async function settleGatewayPayment(
  prisma: SettlementPrisma,
  params: GatewaySettlementParams,
): Promise<GatewaySettlementOutcome> {
  const { restaurantId, orderId, idempotencyKey } = params;
  const captured = roundMoney(params.amount);
  const currency = String(params.currency || 'INR').toUpperCase();

  try {
    return await prisma.$transaction(async (tx) => {
      const locked = await lockOrderForPayment(tx, orderId, restaurantId);
      const fresh = locked
        ? await tx.order.findFirst({
            where: { id: orderId, restaurantId, deletedAt: null },
          })
        : null;
      if (!fresh) throw new NotFoundException('Order not found');

      // A concurrent settle of the same gateway payment held the lock and has
      // committed by now — answer as a replay.
      const raced = await findRecordedPayment(tx, restaurantId, idempotencyKey);
      if (raced) {
        return {
          kind: 'replay' as const,
          paymentId: raced.id,
          orderId: raced.orderId,
        };
      }

      const balanceDue = Number(fresh.balanceDue);
      const sameCurrency =
        String(fresh.currency || 'INR').toUpperCase() === currency;
      // paid / partially_refunded / refunded orders have nothing left to pay
      // (a refund never re-opens a balance).
      const settledStatuses = ['paid', 'partially_refunded', 'refunded'];
      const canApply =
        sameCurrency &&
        fresh.status !== 'cancelled' &&
        !settledStatuses.includes(fresh.paymentStatus) &&
        balanceDue > 0;
      const applied = canApply
        ? roundMoney(Math.min(captured, Math.max(0, balanceDue)))
        : 0;
      const excess = roundMoney(captured - applied);
      const excessReason: ExcessReason | null =
        excess <= 0
          ? null
          : !sameCurrency
            ? 'currency_mismatch'
            : fresh.status === 'cancelled'
              ? 'order_cancelled'
              : applied === 0
                ? 'order_already_paid'
                : 'exceeds_balance_due';

      const pricing =
        (fresh.pricing as Partial<
          Record<'subtotal' | 'taxRate' | 'taxAmount' | 'total', number>
        > | null) ?? {};

      const payment = await tx.payment.create({
        data: {
          paymentNumber: params.paymentNumber,
          restaurantId,
          orderId: fresh.id,
          orderNumber: fresh.orderNumber,
          currency,
          // What the gateway actually captured — the money we hold.
          amount: captured,
          method: params.method,
          status: 'completed',
          gateway: params.gateway,
          gatewayType: params.gateway,
          idempotencyKey,
          customerInfo: { source: 'online_order' },
          taxDetails: {
            subtotal: pricing.subtotal,
            taxRate: pricing.taxRate,
            taxAmount: pricing.taxAmount,
            total: pricing.total,
          },
          ...(params.paymentFields as object),
          settlementInfo: {
            appliedAmount: applied,
            settledVia: params.settledVia,
            ...params.settlementInfo,
            ...(excess > 0 && {
              excessAmount: excess,
              refundRequired: true,
              reason: excessReason,
            }),
          } as Prisma.InputJsonObject,
          processedBy: params.processedBy ?? null,
          processedAt: new Date(),
        } as Prisma.PaymentUncheckedCreateInput,
      });

      // Balance moves by what was applied, computed on the locked row. A
      // cancelled / already-paid / other-currency order keeps its status: the
      // money is flagged for refund instead.
      const newBalance = roundMoney(balanceDue - applied);
      const paymentStatus =
        applied > 0
          ? newBalance <= 0
            ? 'paid'
            : 'partial'
          : fresh.paymentStatus;

      let invoiceNumber: string | null = null;
      const becamePaid = paymentStatus === 'paid' && applied > 0;
      // AG-02: a 9(5) app order is invoiced by the operator, never from the
      // restaurant's tax-invoice series.
      if (
        becamePaid &&
        !fresh.invoiceNumber &&
        fresh.taxRegime !== 'ecom_9_5' &&
        params.assignInvoiceNumber
      ) {
        invoiceNumber = await params.assignInvoiceNumber(tx, restaurantId);
      }

      const auditTrail = [
        ...((fresh.auditTrail as unknown as Record<string, unknown>[]) || []),
        {
          action: 'order.payment_received',
          performedBy: params.performedBy,
          performedAt: new Date().toISOString(),
          details: {
            paymentNumber: params.paymentNumber,
            amount: captured,
            appliedAmount: applied,
            method: params.method,
            gateway: params.gateway,
            ...params.auditDetails,
            newPaymentStatus: paymentStatus,
            remainingBalance: newBalance,
            ...(invoiceNumber && { invoiceNumber }),
            ...(excess > 0 && {
              excessAmount: excess,
              refundRequired: true,
              reason: excessReason,
            }),
          },
        },
      ];
      const invoiced = becamePaid ? invoicedAtStamp(paymentStatus, fresh) : {};
      await tx.order.updateMany({
        where: { id: fresh.id, restaurantId },
        data: {
          balanceDue: newBalance,
          paymentStatus,
          auditTrail: auditTrail as Prisma.InputJsonValue[],
          ...(invoiceNumber && { invoiceNumber }),
          ...invoiced,
          // OFF-05a: an earlier offline payment dates the supply.
          ...(await supplyTimeStamp(
            tx,
            { id: fresh.id, restaurantId },
            invoiced,
          )),
        },
      });
      // The rollup (BE-ANA-10): a settled gateway charge may invoice the bill
      // now. Same transaction, savepointed: never blocks the settlement.
      await markOrderSalesDays(tx, restaurantId, [fresh.id]);

      if (becamePaid) {
        await supersedePendingSelfReport(tx, restaurantId, fresh.id);
      }
      // This charge has settled: it no longer guards the order (BE-POS-06).
      // A fully paid order has nothing left to charge, so any attempt goes.
      await clearGatewayAttempts(
        tx,
        restaurantId,
        fresh.id,
        becamePaid ? undefined : (params.attemptRefs ?? []),
      );

      return {
        kind: 'applied' as const,
        paymentId: payment.id,
        orderId: fresh.id,
        orderNumber: fresh.orderNumber,
        applied,
        excess,
        excessReason,
        paymentStatus,
        balanceDue: newBalance,
        invoiceNumber,
      };
    });
  } catch (error) {
    // A concurrent settle with the same gateway payment id lost the unique
    // race — resolve it the same way as a serial replay.
    if (
      error instanceof Prisma.PrismaClientKnownRequestError &&
      error.code === 'P2002'
    ) {
      const existing = await findRecordedPayment(
        prisma as unknown as Pick<Prisma.TransactionClient, 'payment'>,
        restaurantId,
        idempotencyKey,
      );
      if (existing) {
        return {
          kind: 'replay',
          paymentId: existing.id,
          orderId: existing.orderId,
        };
      }
    }
    throw error;
  }
}

/** Audit action for captured gateway money we could not apply to an order. */
export const UNAPPLIED_CAPTURE_ACTION = 'payment.capture_unapplied';

export interface UnappliedCaptureAlert {
  restaurantId: string;
  gateway: 'razorpay' | 'stripe' | 'dodo';
  gatewayPaymentId: string;
  orderId?: string | null;
  amount?: number | null;
  currency?: string | null;
  /** Why it could not be applied: order_deleted, credentials_missing, … */
  reason: string;
}

/**
 * Persist an alert for money the gateway captured that never reached an order
 * (order deleted, gateway credentials removed mid-checkout). Without this the
 * capture only shows in the gateway dashboard and the customer is charged for
 * nothing. Written to the business's audit log (actor null = system), once per
 * gateway payment id; never throws — an alert must not mask the real error.
 */
export async function recordUnappliedCaptureAlert(
  prisma: {
    auditLog: Pick<
      Prisma.TransactionClient['auditLog'],
      'findFirst' | 'create'
    >;
  },
  alert: UnappliedCaptureAlert,
): Promise<void> {
  try {
    const existing = await prisma.auditLog.findFirst({
      where: {
        restaurantId: alert.restaurantId,
        action: UNAPPLIED_CAPTURE_ACTION,
        resourceId: alert.gatewayPaymentId,
      },
      select: { id: true },
    });
    if (existing) return;
    await prisma.auditLog.create({
      data: {
        restaurantId: alert.restaurantId,
        userId: null,
        action: UNAPPLIED_CAPTURE_ACTION,
        resource: 'payment',
        resourceId: alert.gatewayPaymentId,
        details: {
          gateway: alert.gateway,
          gatewayPaymentId: alert.gatewayPaymentId,
          orderId: alert.orderId ?? null,
          amount: alert.amount ?? null,
          currency: alert.currency ?? null,
          reason: alert.reason,
          refundRequired: true,
        },
      },
    });
  } catch {
    // Swallowed on purpose; the caller has already logged at error level.
  }
}

/** The customer-facing message when captured money could not be applied. */
export const CONTACT_RESTAURANT_MESSAGE =
  'Your payment was received but could not be applied to this order. ' +
  'Please contact the restaurant — they will refund or apply it.';
