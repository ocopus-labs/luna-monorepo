import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
  ServiceUnavailableException,
} from '@nestjs/common';
import { PrismaService } from 'src/modules/prisma/prisma.service';
import { EventEmitter2 } from '@nestjs/event-emitter';
import {
  emitOrderMoneyChanged,
  OrderMoneyChangedEvent,
} from 'src/lib/events/order.events';
import { TaxService } from 'src/modules/tax/tax.service';
import { generatePaymentNumber } from 'src/lib/common';
import {
  CONTACT_RESTAURANT_MESSAGE,
  findRecordedPayment,
  fromGatewayMinorUnits,
  GatewayChargeNotTakenException,
  recordUnappliedCaptureAlert,
  roundMoney,
  settleGatewayPayment,
} from 'src/lib/payments';
import { StripeGateway } from '../gateways/stripe.gateway';
import type { PaymentIntentSnapshot } from '../gateways/payment-gateway.interface';
import type { PaymentMethod } from '../interfaces';

export interface StripeSettlementInput {
  paymentIntentId: string;
  /** The order the caller expects (POS confirm). Webhooks omit it. */
  expectedOrderId?: string;
  source: 'webhook' | 'confirm';
  /** Staff user for POS confirm; null for webhooks. */
  processedBy?: string | null;
}

export interface StripeSettlementResult {
  verified: true;
  orderId: string;
  paymentId: string;
  alreadyRecorded: boolean;
  appliedAmount?: number;
  paymentStatus?: string;
  balanceDue?: number;
  refundRequired?: boolean;
  excessAmount?: number;
}

/** PaymentIntents our own code creates (metadata.source) and may settle. */
const SETTLEABLE_SOURCES = new Set(['online_order', 'pos']);

function normalizeStripeMethod(type: string | null): {
  method: PaymentMethod;
  gatewayMethod: string | null;
} {
  if (!type) return { method: 'stripe', gatewayMethod: null };
  if (type === 'card') return { method: 'card', gatewayMethod: type };
  return { method: 'other', gatewayMethod: type };
}

/**
 * What an intent received, in major units of its currency. CH-1c: Stripe's
 * smallest unit for that currency (paise, whole yen, fils), the same table
 * the intent was created with.
 */
function receivedAmountOf(intent: PaymentIntentSnapshot): number {
  return roundMoney(
    fromGatewayMinorUnits('stripe', intent.amountReceived, intent.currency),
  );
}

/**
 * Settles a Stripe PaymentIntent against an order. Mirrors
 * RazorpaySettlementService and shares its core (`settleGatewayPayment`):
 *
 *   1. idempotent on `stripe:<payment_intent_id>` (unique per restaurant): a
 *      replay for the same order is a no-op success, for another order a 409;
 *   2. the intent is re-fetched with the business's own keys and bound to our
 *      order through `metadata.orderId` + `metadata.businessId`, both written
 *      by our server when the intent was created with the server total;
 *   3. only a `succeeded` intent settles, for `amount_received`;
 *   4. under the order lock: min(received, balanceDue) applied, the rest
 *      flagged for refund, open self-reports superseded, invoice number
 *      assigned when the order becomes fully paid.
 */
@Injectable()
export class StripeSettlementService {
  private readonly logger = new Logger(StripeSettlementService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly stripeGateway: StripeGateway,
    private readonly taxService?: TaxService,
    @Optional() private readonly eventEmitter?: EventEmitter2,
  ) {}

  /** Invoice numbering inside the settlement transaction (when invoicing is on). */
  private invoiceAssigner() {
    const tax = this.taxService;
    return tax
      ? (
          tx: Parameters<TaxService['generateInvoiceNumberInTx']>[0],
          id: string,
        ) => tax.generateInvoiceNumberInTx(tx, id)
      : undefined;
  }

  static idempotencyKey(paymentIntentId: string): string {
    return `stripe:${paymentIntentId}`;
  }

  async settle(
    businessId: string,
    input: StripeSettlementInput,
  ): Promise<StripeSettlementResult> {
    const idempotencyKey = StripeSettlementService.idempotencyKey(
      input.paymentIntentId,
    );

    const recorded = await findRecordedPayment(
      this.prisma,
      businessId,
      idempotencyKey,
    );
    if (recorded) {
      return this.replayResult(recorded, input.expectedOrderId);
    }

    const intent = await this.stripeGateway.retrievePaymentIntentForBusiness(
      businessId,
      input.paymentIntentId,
    );
    const orderId = intent.metadata?.orderId;
    if (
      !orderId ||
      intent.metadata?.businessId !== businessId ||
      !SETTLEABLE_SOURCES.has(String(intent.metadata?.source ?? '')) ||
      (input.expectedOrderId && orderId !== input.expectedOrderId)
    ) {
      this.logger.warn(
        `Stripe intent ${input.paymentIntentId} was not created for order ${input.expectedOrderId ?? '(webhook)'} of business ${businessId}`,
      );
      throw new BadRequestException('Payment does not belong to this order');
    }

    if (intent.status === 'processing') {
      throw new ServiceUnavailableException(
        "We're still confirming your payment. Please wait a moment.",
      );
    }
    if (intent.status === 'canceled') {
      // The only definitive "no money": a canceled intent can never be
      // charged again (BE-POS-06 clears the guard).
      throw new GatewayChargeNotTakenException(
        'Payment was cancelled (status: canceled). No money was taken.',
      );
    }
    if (intent.status !== 'succeeded') {
      // requires_payment_method / _confirmation / _action / _capture: nothing
      // charged yet, but the same intent can still be paid (a retry after a
      // decline, 3-D Secure, an uncaptured hold). The guard stays.
      throw new BadRequestException(
        `Payment has not completed (status: ${intent.status}). Nothing has been charged yet, but it can still go through.`,
      );
    }

    const amount = receivedAmountOf(intent);
    if (!(amount > 0)) {
      throw new BadRequestException('Payment has no received amount');
    }

    const order = await this.prisma.order.findFirst({
      where: { id: orderId, businessId, deletedAt: null },
      select: { id: true },
    });
    if (!order) {
      await this.alertUnapplied(businessId, orderId, intent, amount);
      throw new ConflictException({
        code: 'PAYMENT_NOT_APPLIED',
        message: CONTACT_RESTAURANT_MESSAGE,
      });
    }

    const { method, gatewayMethod } = normalizeStripeMethod(
      intent.paymentMethodType,
    );
    const source = intent.metadata?.source ?? 'online_order';

    let outcome: Awaited<ReturnType<typeof settleGatewayPayment>>;
    try {
      outcome = await settleGatewayPayment(this.prisma, {
        businessId,
        orderId,
        idempotencyKey,
        gateway: 'stripe',
        amount,
        currency: intent.currency,
        method,
        settledVia: input.source,
        performedBy:
          input.source === 'webhook'
            ? 'stripe'
            : (input.processedBy ?? 'staff'),
        processedBy: input.processedBy ?? null,
        paymentNumber: generatePaymentNumber(),
        paymentFields: {
          gatewayPaymentId: intent.id,
          gatewayTransactionId: intent.latestChargeId ?? intent.id,
          customerInfo: { source },
        },
        settlementInfo: { gatewayMethod },
        auditDetails: { stripePaymentIntentId: intent.id },
        attemptRefs: [intent.id],
        assignInvoiceNumber: this.invoiceAssigner(),
      });
    } catch (error) {
      if (error instanceof NotFoundException) {
        await this.alertUnapplied(businessId, orderId, intent, amount);
        throw new ConflictException({
          code: 'PAYMENT_NOT_APPLIED',
          message: CONTACT_RESTAURANT_MESSAGE,
        });
      }
      throw error;
    }

    if (outcome.kind === 'replay') {
      return this.replayResult(
        { id: outcome.paymentId, orderId: outcome.orderId },
        input.expectedOrderId,
      );
    }
    // Committed: tell open order screens (BE-ORD-03).
    emitOrderMoneyChanged(
      this.eventEmitter,
      new OrderMoneyChangedEvent(businessId, outcome.orderId, 'settlement'),
    );

    if (outcome.excess > 0) {
      this.logger.error(
        `REFUND REQUIRED: Stripe intent ${intent.id} on order ${outcome.orderNumber} received ${amount} ${intent.currency}, applied ${outcome.applied}, excess ${outcome.excess} (${outcome.excessReason}). Payment ${outcome.paymentId} flagged settlementInfo.refundRequired.`,
      );
    }

    return {
      verified: true,
      orderId,
      paymentId: outcome.paymentId,
      alreadyRecorded: false,
      appliedAmount: outcome.applied,
      paymentStatus: outcome.paymentStatus,
      balanceDue: outcome.balanceDue,
      refundRequired: outcome.excess > 0,
      excessAmount: outcome.excess,
    };
  }

  private async alertUnapplied(
    businessId: string,
    orderId: string,
    intent: PaymentIntentSnapshot,
    amount: number,
  ) {
    this.logger.error(
      `UNAPPLIED CAPTURE: Stripe intent ${intent.id} (${amount} ${intent.currency}) succeeded for order ${orderId}, which no longer exists. Refund it from the Stripe dashboard.`,
    );
    await recordUnappliedCaptureAlert(this.prisma, {
      businessId,
      gateway: 'stripe',
      gatewayPaymentId: intent.id,
      orderId,
      amount,
      currency: intent.currency,
      reason: 'order_deleted',
    });
  }

  private replayResult(
    existing: { id: string; orderId: string },
    expectedOrderId?: string,
  ): StripeSettlementResult {
    if (expectedOrderId && existing.orderId !== expectedOrderId) {
      throw new ConflictException(
        'This payment has already been applied to a different order',
      );
    }
    return {
      verified: true,
      orderId: existing.orderId,
      paymentId: existing.id,
      alreadyRecorded: true,
    };
  }
}
