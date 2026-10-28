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
import { RazorpayService } from './razorpay.service';
import { EventEmitter2 } from '@nestjs/event-emitter';
import {
  emitOrderMoneyChanged,
  OrderMoneyChangedEvent,
} from 'src/lib/events/order.events';
import { normalizeRazorpayMethod } from './razorpay-method';

/** The subset of Razorpay's order / payment entities we bind against. */
interface RazorpayOrderEntity {
  id: string;
  amount: number | string;
  currency?: string;
  notes?: Record<string, unknown>;
}
interface RazorpayPaymentEntity {
  id: string;
  order_id?: string;
  amount: number | string;
  status?: string;
  method?: string;
  currency?: string;
}

/** A Razorpay payment's amount in major units of its currency (INR ÷ 100). */
function capturedMajor(
  rzpPayment: Pick<RazorpayPaymentEntity, 'amount'>,
  currency: string | null | undefined,
): number {
  return roundMoney(
    fromGatewayMinorUnits('razorpay', Number(rzpPayment.amount), currency),
  );
}

export interface RazorpaySettlementInput {
  razorpayOrderId: string;
  razorpayPaymentId: string;
  /**
   * The order the caller believes was paid (checkout verify). The Razorpay
   * order's notes.orderId must match it. Omitted for webhooks, which learn the
   * order from the notes themselves.
   */
  expectedOrderId?: string;
  source: 'verify' | 'webhook';
}

export interface RazorpaySettlementResult {
  verified: true;
  orderId: string;
  paymentId: string;
  alreadyRecorded: boolean;
  appliedAmount?: number;
  paymentStatus?: string;
  refundRequired?: boolean;
  /** Amount still owed on the order after this payment. */
  balanceDue?: number;
  excessAmount?: number;
}

/** Razorpay orders our own code creates (notes.source) and may settle. */
const SETTLEABLE_SOURCES = new Set(['online_order', 'pos']);

/**
 * Settles a Razorpay payment against an online order. Shared by checkout
 * verify (OnlineOrderService) and the Razorpay webhooks, so a customer whose
 * verify call never landed is still settled by `payment.captured`.
 *
 * Callers authenticate the request first (checkout signature, or webhook
 * signature). This routine then:
 *   1. dedupes on razorpay_payment_id (Payment.idempotencyKey
 *      `razorpay:<id>`, unique per restaurant) — a replay for the same order is
 *      a no-op success, against a different order a 409;
 *   2. binds the payment to our order via the Razorpay order's notes.orderId
 *      (created by OnlineOrderService.createOnlineRazorpayOrder) and checks the
 *      payment belongs to that Razorpay order;
 *   3. settles only `captured` money. An `authorized` payment is captured
 *      first — unless the order can no longer take it (paid, cancelled, other
 *      currency), in which case the authorization is left to lapse;
 *   4. under a lock on the order row, records the Payment for the captured
 *      amount, applies min(captured, balanceDue) and flags any excess for a
 *      staff refund (settlementInfo.refundRequired + logger.error). Captured
 *      money is never dropped with a bare 400.
 */
@Injectable()
export class RazorpaySettlementService {
  private readonly logger = new Logger(RazorpaySettlementService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly razorpayService: RazorpayService,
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

  static idempotencyKey(razorpayPaymentId: string): string {
    return `razorpay:${razorpayPaymentId}`;
  }

  async settle(
    businessId: string,
    input: RazorpaySettlementInput,
  ): Promise<RazorpaySettlementResult> {
    const idempotencyKey = RazorpaySettlementService.idempotencyKey(
      input.razorpayPaymentId,
    );

    const alreadyRecorded = await this.findRecorded(
      this.prisma,
      businessId,
      idempotencyKey,
    );
    if (alreadyRecorded) {
      return this.replayResult(alreadyRecorded, input.expectedOrderId);
    }

    // Bind the Razorpay order to one of our orders.
    const rzpOrder = (await this.razorpayService.fetchOrderForBusiness(
      businessId,
      input.razorpayOrderId,
    )) as RazorpayOrderEntity | null;
    const notedOrderId =
      typeof rzpOrder?.notes?.orderId === 'string'
        ? rzpOrder.notes.orderId
        : null;
    if (
      !rzpOrder ||
      !notedOrderId ||
      (input.expectedOrderId && notedOrderId !== input.expectedOrderId)
    ) {
      this.logger.warn(
        `Razorpay order ${input.razorpayOrderId} was not created for order ${input.expectedOrderId ?? '(webhook)'}`,
      );
      throw new BadRequestException('Payment does not belong to this order');
    }
    // Webhooks see every payment on the account (QR codes, payment links...).
    // Only settle the ones our own checkout (online or POS) created.
    if (
      input.source === 'webhook' &&
      !(
        typeof rzpOrder.notes?.source === 'string' &&
        SETTLEABLE_SOURCES.has(rzpOrder.notes.source)
      )
    ) {
      throw new BadRequestException('Not an order payment');
    }

    let rzpPayment = (await this.razorpayService.fetchPaymentForBusiness(
      businessId,
      input.razorpayPaymentId,
    )) as RazorpayPaymentEntity | null;
    if (!rzpPayment || rzpPayment.order_id !== input.razorpayOrderId) {
      throw new BadRequestException('Payment does not belong to this order');
    }

    const order = await this.prisma.order.findFirst({
      where: { id: notedOrderId, businessId, deletedAt: null },
    });
    if (!order) {
      // The order is gone (deleted mid-checkout). If the customer was
      // charged, that money must not vanish silently.
      if (rzpPayment.status === 'captured') {
        await this.alertUnapplied(businessId, notedOrderId, rzpPayment);
        throw new ConflictException({
          code: 'PAYMENT_NOT_APPLIED',
          message: CONTACT_RESTAURANT_MESSAGE,
        });
      }
      throw new NotFoundException('Order not found');
    }

    if (rzpPayment.status === 'authorized') {
      // Don't capture money we already know we'd have to hand back.
      const currency = String(
        rzpPayment.currency || rzpOrder.currency || 'INR',
      ).toUpperCase();
      const blocker =
        order.paymentStatus === 'paid'
          ? 'already paid'
          : order.status === 'cancelled'
            ? 'cancelled'
            : String(order.currency || 'INR').toUpperCase() !== currency
              ? 'in a different currency'
              : null;
      if (blocker) {
        this.logger.warn(
          `Not capturing authorized Razorpay payment ${input.razorpayPaymentId}: order ${order.orderNumber} is ${blocker}`,
        );
        throw new ConflictException(
          `This order is ${blocker}, so your payment was not taken. ` +
            'The amount held on your account will be released automatically by your bank.',
        );
      }
      rzpPayment = await this.capture(businessId, rzpPayment, currency);
    }

    if (rzpPayment.status === 'failed') {
      throw new GatewayChargeNotTakenException(
        'Your payment failed and no money was taken. Please try paying again.',
      );
    }
    if (rzpPayment.status !== 'captured') {
      // Transient (e.g. still processing): the caller may retry; the webhook
      // will settle it once Razorpay captures.
      this.logger.warn(
        `Razorpay payment ${input.razorpayPaymentId} not captured yet for order ${order.orderNumber} (status=${rzpPayment.status})`,
      );
      throw new ServiceUnavailableException(
        "We're still confirming your payment. Please wait a moment.",
      );
    }

    return this.record(businessId, order.id, idempotencyKey, input, {
      rzpOrder,
      rzpPayment,
    });
  }

  /**
   * Capture an authorized payment. If capture throws — typically a concurrent
   * double-tap already captured it — re-fetch and carry on when it is captured.
   */
  private async capture(
    businessId: string,
    rzpPayment: RazorpayPaymentEntity,
    currency: string,
  ): Promise<RazorpayPaymentEntity> {
    try {
      const captured = (await this.razorpayService.capturePaymentForBusiness(
        businessId,
        rzpPayment.id,
        Number(rzpPayment.amount),
        currency,
      )) as RazorpayPaymentEntity | null;
      if (captured) return captured;
    } catch (error) {
      this.logger.warn(
        `Razorpay capture of ${rzpPayment.id} failed (${(error as Error)?.message}); re-checking its status`,
      );
    }
    const refetched = (await this.razorpayService.fetchPaymentForBusiness(
      businessId,
      rzpPayment.id,
    )) as RazorpayPaymentEntity | null;
    if (refetched?.status === 'captured') return refetched;
    throw new ServiceUnavailableException(
      "We're still confirming your payment. Please wait a moment.",
    );
  }

  private async record(
    businessId: string,
    orderId: string,
    idempotencyKey: string,
    input: RazorpaySettlementInput,
    gateway: {
      rzpOrder: RazorpayOrderEntity;
      rzpPayment: RazorpayPaymentEntity;
    },
  ): Promise<RazorpaySettlementResult> {
    const { rzpOrder, rzpPayment } = gateway;
    const capturedCurrency = String(
      rzpPayment.currency || rzpOrder.currency || 'INR',
    ).toUpperCase();
    // Razorpay amounts are in the currency's smallest unit (CH-1c: paise,
    // whole yen, fils), the same table the charge was sent with.
    const capturedAmount = capturedMajor(rzpPayment, capturedCurrency);
    const { method, gatewayMethod } = normalizeRazorpayMethod(
      rzpPayment.method,
    );
    const source = rzpOrder.notes?.source === 'pos' ? 'pos' : 'online_order';

    let outcome: Awaited<ReturnType<typeof settleGatewayPayment>>;
    try {
      outcome = await settleGatewayPayment(this.prisma, {
        businessId,
        orderId,
        idempotencyKey,
        gateway: 'razorpay',
        amount: capturedAmount,
        currency: capturedCurrency,
        method,
        settledVia: input.source,
        performedBy: input.source === 'webhook' ? 'razorpay' : 'customer',
        paymentNumber: generatePaymentNumber(),
        paymentFields: {
          gatewayOrderId: input.razorpayOrderId,
          gatewayPaymentId: input.razorpayPaymentId,
          gatewayTransactionId: input.razorpayPaymentId,
          customerInfo: { source },
        },
        settlementInfo: { gatewayMethod },
        auditDetails: { razorpayPaymentId: input.razorpayPaymentId },
        attemptRefs: [input.razorpayOrderId, input.razorpayPaymentId],
        assignInvoiceNumber: this.invoiceAssigner(),
      });
    } catch (error) {
      if (error instanceof NotFoundException) {
        // Deleted between the read above and the lock.
        await this.alertUnapplied(businessId, orderId, rzpPayment);
        throw new ConflictException({
          code: 'PAYMENT_NOT_APPLIED',
          message: CONTACT_RESTAURANT_MESSAGE,
        });
      }
      throw error;
    }

    if (outcome.kind === 'replay') {
      return this.replayResult(outcome, input.expectedOrderId);
    }
    // Committed: tell open order screens (BE-ORD-03).
    emitOrderMoneyChanged(
      this.eventEmitter,
      new OrderMoneyChangedEvent(businessId, outcome.orderId, 'settlement'),
    );

    if (outcome.excess > 0) {
      this.logger.error(
        `REFUND REQUIRED: Razorpay payment ${input.razorpayPaymentId} on order ${outcome.orderNumber} captured ${capturedAmount} ${capturedCurrency}, applied ${outcome.applied}, excess ${outcome.excess} (${outcome.excessReason}). Payment ${outcome.paymentId} flagged settlementInfo.refundRequired.`,
      );
    }

    return {
      verified: true,
      orderId,
      paymentId: outcome.paymentId,
      alreadyRecorded: false,
      appliedAmount: outcome.applied,
      paymentStatus: outcome.paymentStatus,
      refundRequired: outcome.excess > 0,
      balanceDue: outcome.balanceDue,
      excessAmount: outcome.excess,
    };
  }

  private async alertUnapplied(
    businessId: string,
    orderId: string,
    rzpPayment: RazorpayPaymentEntity,
  ) {
    const amount = capturedMajor(rzpPayment, rzpPayment.currency);
    this.logger.error(
      `UNAPPLIED CAPTURE: Razorpay payment ${rzpPayment.id} (${amount} ${rzpPayment.currency ?? ''}) was captured for order ${orderId}, which no longer exists. Refund it from the Razorpay dashboard.`,
    );
    await recordUnappliedCaptureAlert(this.prisma, {
      businessId,
      gateway: 'razorpay',
      gatewayPaymentId: rzpPayment.id,
      orderId,
      amount,
      currency: rzpPayment.currency ?? null,
      reason: 'order_deleted',
    });
  }

  private findRecorded(
    client: Pick<PrismaService, 'payment'>,
    businessId: string,
    idempotencyKey: string,
  ) {
    return findRecordedPayment(client, businessId, idempotencyKey);
  }

  private replayResult(
    existing: { id?: string; paymentId?: string; orderId: string },
    expectedOrderId?: string,
  ): RazorpaySettlementResult {
    if (expectedOrderId && existing.orderId !== expectedOrderId) {
      throw new ConflictException(
        'This payment has already been applied to a different order',
      );
    }
    return {
      verified: true,
      orderId: existing.orderId,
      paymentId: existing.paymentId ?? existing.id,
      alreadyRecorded: true,
    };
  }
}
