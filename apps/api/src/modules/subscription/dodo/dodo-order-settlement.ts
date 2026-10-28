import { Injectable, Logger, Optional } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { PrismaService } from 'src/modules/prisma';
import {
  emitOrderMoneyChanged,
  OrderMoneyChangedEvent,
} from 'src/lib/events/order.events';
import {
  fromCurrencyMinorUnits,
  recordUnappliedCaptureAlert,
  roundMoney,
  settleGatewayPayment,
} from 'src/lib/payments';
import { assignInvoiceNumberInTx } from 'src/modules/tax';

/** The `data` of a Dodo `payment.*` event, as far as settlement reads it. */
export type DodoPaymentData = Record<string, unknown> & {
  payment_id?: string;
  total_amount?: unknown;
  tax?: unknown;
  currency?: unknown;
  payment_method?: unknown;
};

/** What a Dodo order payment settles, in major units of `currency`. */
interface DodoCaptureAmounts {
  /** What our checkout asked for (metadata `amount_minor`). */
  metaAmount: number | null;
  /** Dodo's `total_amount − tax`: a cross-check only. */
  reportedNet: number | null;
  /** The amount to apply; null when neither figure is there. */
  amount: number | null;
  currency: string;
}

/** A positive finite smallest-unit figure in major units, else null. */
function majorOrNull(minor: unknown, currency: string): number | null {
  const n = Number(minor);
  return Number.isFinite(n) && n > 0
    ? roundMoney(fromCurrencyMinorUnits(n, currency))
    : null;
}

/** A finite smallest-unit figure in major units, else null. */
function finiteMajor(minor: number, currency: string): number | null {
  return Number.isFinite(minor)
    ? roundMoney(fromCurrencyMinorUnits(minor, currency))
    : null;
}

/** The first non-empty string currency, upper-cased (INR when none). */
function firstCurrency(...candidates: unknown[]): string {
  const found = candidates.find((c) => typeof c === 'string' && c);
  return ((found as string | undefined) ?? 'INR').toUpperCase();
}

/**
 * Dodo's own figures (`total_amount`, `total_amount − tax`) in major units of
 * the checkout currency. Both null when Dodo reports another currency
 * (CH-2b): an INR checkout paid as USD cents can't be compared with paise,
 * and a min() across them would credit ₹6 for a ₹500 payment. The checkout
 * amount then applies alone (settle logs the currency mismatch).
 */
function dodoReported(
  data: DodoPaymentData | undefined,
  currency: string,
): { reportedNet: number | null; reportedGross: number | null } {
  if (firstCurrency(data?.currency, currency) !== currency) {
    return { reportedNet: null, reportedGross: null };
  }
  const reported = Number(data?.total_amount);
  const tax = Number(data?.tax ?? 0);
  return {
    reportedNet: finiteMajor(
      reported - (Number.isFinite(tax) ? tax : 0),
      currency,
    ),
    reportedGross: finiteMajor(reported, currency),
  };
}

/**
 * What we asked Dodo to charge, from the checkout metadata our server wrote
 * (amount_minor + currency). Dodo is merchant of record and its
 * `total_amount` can include tax it added on top, so it is only a
 * cross-check (total_amount − tax), never the amount applied. Smallest
 * units are read with the currency's own exponent (CH-2b: was ÷100, so a
 * yen checkout settled a hundredth of what was charged); Dodo's figures
 * count only in the checkout's currency (`dodoReported`).
 *
 * Applies min(what we asked, what Dodo charged): a Dodo-side discount or
 * adjustment that charged less leaves the order partial instead of being
 * credited as fully paid. Tax Dodo adds on top never raises it above the
 * checkout amount.
 */
export function dodoCaptureAmounts(
  metadata: Record<string, string>,
  data: DodoPaymentData | undefined,
  orderCurrency: string | null | undefined,
): DodoCaptureAmounts {
  const currency = firstCurrency(
    metadata.currency,
    data?.currency,
    orderCurrency,
  );
  const metaAmount = majorOrNull(metadata.amount_minor, currency);
  const { reportedNet, reportedGross } = dodoReported(data, currency);
  const amount =
    metaAmount !== null && reportedGross !== null
      ? Math.min(metaAmount, reportedGross)
      : (metaAmount ?? reportedNet);
  return { metaAmount, reportedNet, amount, currency };
}

/**
 * `payment.succeeded` for a customer order paid through Dodo checkout
 * (`metadata.payment_type = customer_order`). Not platform billing: kept
 * apart from the subscription webhook handling, unchanged in behaviour.
 */
@Injectable()
export class DodoOrderSettlement {
  private readonly logger = new Logger(DodoOrderSettlement.name);

  constructor(
    private prisma: PrismaService,
    @Optional() private readonly eventEmitter?: EventEmitter2,
  ) {}

  /**
   * Handle payment.succeeded for customer order payments.
   *
   * Settled through the same routine as Razorpay and Stripe
   * (`settleGatewayPayment`): order row lock, idempotency on
   * `dodo:<payment_id>`, min(amount, balanceDue) applied with any surplus
   * flagged for refund, open self-reports superseded, invoice number assigned
   * inside the transaction when the order becomes fully paid. The order is
   * resolved inside the business named in the (server-written, Dodo-signed)
   * checkout metadata.
   */
  async settle(
    metadata: Record<string, string>,
    paymentId?: string,
    data?: DodoPaymentData,
  ) {
    const { order_id, order_number, business_id } = metadata;

    if (!order_id) {
      this.logger.warn('Order payment webhook missing order_id in metadata');
      return;
    }
    if (!paymentId) {
      // Without the Dodo payment id we can't dedupe; refuse to guess.
      this.logger.error(
        `Dodo order payment for ${order_number ?? order_id} has no payment_id; not settled`,
      );
      return;
    }

    this.logger.log(
      `Processing order payment: order=${order_number}, dodoPayment=${paymentId}`,
    );

    const order = await this.prisma.order.findFirst({
      where: {
        id: order_id,
        ...(business_id ? { businessId: business_id } : {}),
      },
      select: {
        id: true,
        businessId: true,
        orderNumber: true,
        currency: true,
        balanceDue: true,
        deletedAt: true,
      },
    });

    const { metaAmount, reportedNet, amount, currency } = dodoCaptureAmounts(
      metadata,
      data,
      order?.currency,
    );
    if (
      metaAmount !== null &&
      reportedNet !== null &&
      Math.abs(metaAmount - reportedNet) > 0.01
    ) {
      this.logger.error(
        `Dodo payment ${paymentId} for order ${order_number ?? order_id}: checkout asked for ${metaAmount} ${currency}, Dodo reports ${reportedNet} net of tax. Settling the checkout amount; check the Dodo dashboard.`,
      );
    }
    if (
      typeof data?.currency === 'string' &&
      data.currency &&
      data.currency.toUpperCase() !== currency
    ) {
      this.logger.error(
        `Dodo payment ${paymentId}: currency ${data.currency} differs from the checkout's ${currency}`,
      );
    }

    if (!order || order.deletedAt) {
      this.logger.error(
        `UNAPPLIED CAPTURE: Dodo payment ${paymentId} (${amount ?? '?'} ${currency}) succeeded for order ${order_id}, which no longer exists. Refund it from the Dodo dashboard.`,
      );
      if (order?.businessId || business_id) {
        await recordUnappliedCaptureAlert(this.prisma, {
          businessId: (order?.businessId ?? business_id) as string,
          gateway: 'dodo',
          gatewayPaymentId: paymentId,
          orderId: order_id,
          amount,
          currency,
          reason: 'order_deleted',
        });
      }
      return;
    }

    let captured = amount;
    if (captured === null) {
      // Checkouts created before amount_minor existed, and no total_amount:
      // apply at most what is still due.
      this.logger.warn(
        `Dodo payment ${paymentId} has no checkout amount; assuming the balance due`,
      );
      captured = roundMoney(Number(order.balanceDue));
    }
    if (!(captured > 0)) {
      this.logger.warn(`Dodo payment ${paymentId} has no amount; not settled`);
      return;
    }

    const rawMethod =
      typeof data?.payment_method === 'string' ? data.payment_method : null;

    const outcome = await settleGatewayPayment(this.prisma, {
      businessId: order.businessId,
      orderId: order.id,
      idempotencyKey: `dodo:${paymentId}`,
      gateway: 'dodo',
      amount: captured,
      currency,
      // Dodo isn't one of PAYMENT_METHODS: bucket as 'other', keep the raw
      // method for reconciliation.
      method: 'other',
      settledVia: 'webhook',
      performedBy: 'dodo',
      paymentNumber: `PAY-DODO-${Date.now().toString(36).toUpperCase()}${Math.random().toString(36).slice(2, 6).toUpperCase()}`,
      paymentFields: {
        gatewayPaymentId: paymentId,
        gatewayTransactionId: paymentId,
        customerInfo: { source: 'dodo_checkout', dodoPaymentId: paymentId },
      },
      settlementInfo: { gatewayMethod: rawMethod, provider: 'dodo' },
      auditDetails: { dodoPaymentId: paymentId },
      assignInvoiceNumber: (tx, id) => assignInvoiceNumberInTx(tx, id),
    });

    if (outcome.kind === 'replay') {
      this.logger.debug(`Dodo payment ${paymentId} already recorded`);
      return;
    }
    // Committed: tell open order screens (BE-ORD-03).
    emitOrderMoneyChanged(
      this.eventEmitter,
      new OrderMoneyChangedEvent(order.businessId, order.id, 'settlement'),
    );
    if (outcome.excess > 0) {
      this.logger.error(
        `REFUND REQUIRED: Dodo payment ${paymentId} on order ${outcome.orderNumber} took ${captured} ${currency}, applied ${outcome.applied}, excess ${outcome.excess} (${outcome.excessReason}). Payment ${outcome.paymentId} flagged settlementInfo.refundRequired.`,
      );
    }
    this.logger.log(
      `Order ${outcome.orderNumber} settled via Dodo (payment: ${paymentId}, status: ${outcome.paymentStatus})`,
    );
  }
}
