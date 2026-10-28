import { markOrderSalesDays } from 'src/lib/reporting/rollup';
import {
  Inject,
  Injectable,
  NotFoundException,
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpException,
  Logger,
  PayloadTooLargeException,
  Optional,
  ServiceUnavailableException,
  UnprocessableEntityException,
} from '@nestjs/common';
import {
  recordExportAudit,
  type FinanceExportAudit,
} from 'src/lib/common/utils/export-audit.util';
import { PrismaService } from 'src/modules/prisma';
import {
  CreatePaymentDto,
  CreateSplitPaymentDto,
  ProcessRefundDto,
  UpdatePaymentStatusDto,
  type UpiVerificationFilter,
  type UpiVerificationListResponseDto,
  type UpiVerificationResultDto,
} from './dto';
import type {
  PaymentMethod,
  TaxDetails,
  RefundEntry,
  Receipt,
  PaymentSummary,
} from './interfaces';
import { TaxService, assignCreditNoteNumberInTx } from 'src/modules/tax';
import {
  CashDrawerService,
  type CashTransaction,
  type DrawerWarning,
} from 'src/modules/cash-drawer';
import { getRoleRank, USER_ROLES } from 'src/lib/auth/roles.constants';
import {
  assertSameRequest,
  businessFinanceContext,
  financeDayRange,
  formatDateOnlyInTz,
  generatePaymentNumber,
  generateReceiptNumber,
  idempotencyKeyReused,
  isUniqueViolation,
  parseFinanceRange,
  parseOptionalFinanceRange,
  rangeForPeriod,
  requestFingerprint,
  type DayPeriod,
} from 'src/lib/common';
import {
  FINANCE_EXPORT_MAX_ROWS,
  GIFT_VOUCHER_TENDER,
  OFFLINE_SYNC_TENDERS,
  ON_ACCOUNT_TENDER,
  STORE_CREDIT_TENDER,
  formatVoucherNumber,
  isStoredValueTender,
  RECEIVED_PAYMENT_STATUSES,
  computeSplitShare,
  offlineTenderCapCheck,
  splitState,
  storedSplitOf,
  type PaymentRowStatus,
  type RefundStatus,
  type SplitOrderInput,
  type SplitPriorPayment,
  type SplitRefusal,
  type SplitRequest,
  type SplitShare,
  type SplitState,
} from '@ocopus/domain';
import type {
  PaymentListResponseDto,
  PaymentRefundListResponseDto,
} from './dto/payment-finance.dto';
import { foldPaymentSummary, toMinorUnits } from './payment-summary';
import {
  offlineCapUsed,
  type OfflineContext,
} from 'src/lib/sync/offline-context';
import type {
  InstantSalePayments,
  InstantSaleSettle,
  InstantSaleTenders,
} from 'src/lib/orders/instant-sale';
import {
  allocateReturnRefund,
  allocateReturnRefundPreferring,
  type ReturnRefundOutcome,
  type ReturnRefundRecord,
  type ReturnRefundRequest,
  type ReturnRefunds,
} from 'src/lib/orders/returns';
import {
  EXCHANGE_CREDIT_METHOD,
  RETURN_CREDIT_TENDER,
  assertCreditReference,
  redeemReturnCreditTx,
  restoreReturnCreditTx,
} from 'src/lib/orders/return-credit';
import { isValidTimeZone } from 'src/lib/common/utils/date.util';
import {
  assertStoredValueTenderShape,
  creditRefundToWalletTx,
  creditReturnToWalletTx,
  walletCustomerRequired,
  walletOwnerOf,
  withoutVoucherCodes,
  lockVoucher,
  lockWallet,
  redeemVoucherTx,
  restoreVoucherTx,
  restoreWalletTx,
  spendWalletTx,
  voucherHashOf,
} from 'src/lib/stored-value';
import {
  assertOnAccountTenderShape,
  chargeOnAccountTx,
  lockCustomerForCredit,
  onAccountOfflineRefused,
  type OnAccountOutcome,
} from 'src/lib/receivables';
// From its file, not the barrel: specs stub 'src/lib/common'.
import {
  assertSameRequest as assertSamePaymentRequest,
  requestFingerprint as paymentFingerprint,
} from 'src/lib/common/utils/idempotency.util';
import {
  SETTLED_PAYMENT_STATUSES,
  assertNoArmedGatewayAttempt,
  clearGatewayAttempts,
  closedSelfReportIdempotencyKey,
  deriveOrderPaymentState,
  invoicedAtStamp,
  supplyTimeStamp,
  GatewayCredentialsMissingException,
  gatewayErrorMessage,
  isDefinitiveGatewayRejection,
  withGatewayTimeout,
  loadOrderPayments,
  lockOrderForPayment,
  netSettled,
  overpaymentPortionOfRefund,
  paymentBreakdown,
  recomputeOrderPaymentState,
  refundedOn,
  roundMoney,
  selfReportIdempotencyKey,
  supersedePendingSelfReport,
  paymentTip,
  tipFromRequest,
  toGatewayMinorUnits,
} from 'src/lib/payments';
import type { Payment, Prisma, Refund } from '@prisma/client';
import { sealContact, sealJson } from 'src/lib/crypto';
import { Cron, CronExpression } from '@nestjs/schedule';
import { randomUUID } from 'crypto';
import {
  RefundRestockService,
  type RestockRequest,
} from 'src/modules/inventory';
import {
  PAYMENT_LOYALTY,
  type PaymentLoyalty,
} from 'src/lib/loyalty/payment-loyalty';
import { releaseCouponsForOrderTx } from 'src/lib/loyalty/coupon-release';
import type { CatalogStockStateChange } from 'src/lib/events/inventory.events';
import { CronLock } from 'src/lib/locks';
import { RazorpayService } from './razorpay/razorpay.service';
import { StripeGateway } from './gateways/stripe.gateway';
import { EventEmitter2 } from '@nestjs/event-emitter';
import {
  emitOrderMoneyChanged,
  OrderMoneyChangedEvent,
  type OrderMoneyChangeCause,
} from 'src/lib/events/order.events';

/**
 * QA-5 (money review): a concurrent send of the same key committed while this
 * one waited on the order lock; replay it instead of refusing for the
 * balance it already paid.
 */
class IdempotentReplay extends Error {
  constructor(readonly payment: Payment) {
    super('idempotent replay');
  }
}

/** Order payment statuses with nothing left to collect. */
const SETTLED_ORDER_STATUSES = ['paid', 'partially_refunded', 'refunded'];

/**
 * Lease on a pending gateway refund. The request that reserves a refund holds
 * it while it calls the gateway; after an unknown outcome it is renewed for
 * the whole wait window. Only once it lapses may a staff retry or the
 * reconciler claim the row and resume it.
 */
const REFUND_LEASE_MS = 10 * 60 * 1000;

type GatewayName = 'razorpay' | 'stripe';

export interface RefundFigures {
  refundedAmount: number;
  pendingRefundAmount: number;
  refundableAmount: number;
}

const NO_REFUNDS: RefundFigures = {
  refundedAmount: 0,
  pendingRefundAmount: 0,
  refundableAmount: 0,
};

export interface ListWindow {
  start: Date;
  end: Date | null;
  source: 'shift' | 'business_day';
}

export interface PaymentExportRow {
  paymentNumber: string;
  orderNumber: string;
  orderType: string | null;
  createdAt: Date;
  customerName: string;
  method: string;
  status: string;
  currency: string;
  amount: number;
  /** QA P0-5: the tip on top of `amount` (0 when none or not received). */
  tipAmount: number;
  refundedAmount: number;
  netAmount: number;
}

/**
 * Fingerprint of a refund request for its client idempotency key: the payment
 * plus the body, with the amount normalised so 50 and 50.0 agree.
 */
function refundFingerprint(paymentId: string, dto: ProcessRefundDto): string {
  return requestFingerprint({
    paymentId,
    amount: Number(dto.amount).toFixed(2),
    refundMethod: dto.refundMethod,
    reason: dto.reason ?? '',
    // Only when sent, so keys minted before restock existed still match.
    ...(dto.restock?.length && {
      restock: [...dto.restock]
        .map((r) => `${r.orderLineId}:${r.qty}`)
        .sort()
        .join(','),
    }),
  });
}

/** The restock request stored on a refund row (null = none). */
function restockOf(value: unknown): RestockRequest[] {
  return Array.isArray(value)
    ? (value as RestockRequest[]).filter(
        (r) => r && typeof r.orderLineId === 'string' && Number(r.qty) > 0,
      )
    : [];
}

/** Who took a payment and from where (audit), and their role (QA P0-3). */
export interface PaymentRequestContext {
  ipAddress?: string;
  userAgent?: string;
  /** The caller's business role: MANAGER+ may record late cash. */
  actorRole?: string;
  /**
   * QA-5: money a delivery rider collected at the door, recorded from the
   * rider link (no staff user). Like a till's offline cash it is money
   * already taken, so it is never refused for a closed drawer: the open
   * drawer takes it, else it is late cash in the most recent session (the
   * OFF-06 / QA P0-3 path), else (a business that never used drawers) no
   * drawer. UPI is recorded `unverified` until a manager checks it.
   */
  riderCollection?: { deliveryId: string; driverId: string | null };
}

/** QA-5: what a rider recorded at the door (`recordDeliveryCollection`). */
export interface DeliveryCollectionInput {
  orderId: string;
  deliveryId: string;
  driverId: string | null;
  method: 'cash' | 'upi';
  /** Server-validated against the balance due by the caller and here. */
  amount: number;
  /** One per collection (the rider page's queue resends it). */
  idempotencyKey: string;
}

/** What one payment's transaction body recorded (`applyPaymentTx`). */
/** RX-48: what a stored-value payment spent (ids, never a voucher code). */
export type StoredValueSpend =
  | { kind: 'wallet'; walletId: string; balanceAfter: number }
  | {
      kind: 'voucher';
      voucherId: string;
      voucherNumber: string;
      balanceAfter: number;
    };

export interface PaymentTxOutcome {
  payment: Payment;
  orderNumber: string;
  newBalance: number;
  newPaymentStatus: 'paid' | 'partial';
  drawerRecorded?: boolean;
  lateCashSessionId?: string;
  /** Assigned when this payment settled the order (tax invoicing on). */
  invoiceNumber?: string;
}

@Injectable()
export class PaymentService implements InstantSalePayments, ReturnRefunds {
  private readonly logger = new Logger(PaymentService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly taxService: TaxService,
    private readonly cashDrawerService: CashDrawerService,
    @Optional() private readonly razorpayService?: RazorpayService,
    @Optional() private readonly stripeGateway?: StripeGateway,
    @Optional() private readonly eventEmitter?: EventEmitter2,
    @Optional() private readonly restock?: RefundRestockService,
    @Optional()
    @Inject(PAYMENT_LOYALTY)
    private readonly loyalty?: PaymentLoyalty,
  ) {}

  /**
   * Loyalty and coupons on a settled refund, inside the refund's transaction
   * (BE-CUS-21): the earn is reversed and redeemed points given back pro
   * rata to the food refunded (the delivery fee is settled first: QA-8
   * P3-1, `loyaltyRefundFraction`), and a bill refunded in full gives
   * its coupon use back. Both are idempotent per refunded amount, and run
   * whether or not the features are on now (D17). The 10-minute cron stays
   * the backstop for gateway refunds that settle later.
   */
  private async settleRefundPromotionsTx(
    tx: Prisma.TransactionClient,
    businessId: string,
    order: { id: string; pricing: unknown; discountsApplied?: unknown },
    orderPaymentStatus: string | undefined,
    opts: { lenient?: boolean } = {},
  ): Promise<void> {
    if (this.loyalty && opts.lenient) {
      // The gateway already returned the money: a loyalty failure must not
      // roll back recording it. Savepoint; the refund cron settles it later.
      await tx.$executeRawUnsafe('SAVEPOINT refund_loyalty');
      try {
        await this.loyalty.settleRefundsTx(tx, businessId, order.id);
        await tx.$executeRawUnsafe('RELEASE SAVEPOINT refund_loyalty');
      } catch (err) {
        await tx.$executeRawUnsafe('ROLLBACK TO SAVEPOINT refund_loyalty');
        this.logger.error(
          `Loyalty refund settlement deferred for order ${order.id}: ${(err as Error).name}`,
        );
        await tx.auditLog.create({
          data: {
            businessId,
            userId: null,
            action: 'loyalty.refund_settle_pending',
            resource: 'order',
            resourceId: order.id,
            details: { reason: 'settle_failed' } as object,
          },
        });
      }
    } else if (this.loyalty) {
      await this.loyalty.settleRefundsTx(tx, businessId, order.id);
    }
    if (orderPaymentStatus === 'refunded' && orderHasCoupon(order)) {
      await releaseCouponsForOrderTx(
        tx,
        businessId,
        order.id,
        'order_refunded',
      );
    }
  }

  /**
   * Return to stock (BE-INV-19), inside the refund's transaction. Without
   * the inventory module wired (unit specs), a restock request is refused
   * rather than silently dropped.
   */
  private async postRestock(
    tx: Prisma.TransactionClient,
    businessId: string,
    input: {
      orderId: string;
      orderNumber?: string | null;
      refundId: string;
      requests: readonly RestockRequest[];
      performedById: string;
      lenient?: boolean;
    },
  ): Promise<CatalogStockStateChange[]> {
    if (!input.requests.length) return [];
    if (!this.restock) {
      // A completing gateway refund is recorded whatever happens to stock.
      if (input.lenient) return [];
      throw new ServiceUnavailableException(
        'Stock returns are not available right now. Nothing was refunded.',
      );
    }
    return this.restock.post(tx, businessId, input);
  }

  /**
   * QA P2-8: loyalty points are earned when the bill is settled (fully
   * paid), in the payment's transaction, so a cafe that never taps Complete
   * still earns. A savepoint keeps a failed earn from blocking the payment
   * (the nightly sweep awards it); `earn:<orderId>` keeps completion's earn
   * from adding a second one. Refund reversals are unchanged.
   */
  private async earnOnSettlementTx(
    tx: Prisma.TransactionClient,
    businessId: string,
    order: {
      id: string;
      customerId: string | null;
      status: string;
      pricing: unknown;
      orderNumber: string;
    },
  ): Promise<void> {
    if (!this.loyalty || !order.customerId) return;
    if (order.status === 'cancelled') return;
    await this.loyalty.earnOnCompletionTx(tx, businessId, {
      id: order.id,
      customerId: order.customerId,
      status: order.status,
      paymentStatus: 'paid',
      pricing: order.pricing,
      orderNumber: order.orderNumber,
    });
  }

  /** BE-ORD-03: tell open order screens, after the write committed. */
  private notifyOrderChanged(
    businessId: string,
    ref: { orderId?: string | null; paymentId?: string },
    cause: OrderMoneyChangeCause,
  ): void {
    emitOrderMoneyChanged(
      this.eventEmitter,
      new OrderMoneyChangedEvent(
        businessId,
        ref.orderId ?? null,
        cause,
        ref.paymentId,
      ),
    );
  }

  /**
   * Invoice number for an order that just became fully paid, assigned with
   * the payment's own transaction so a rolled-back payment never burns a
   * number (ORD-24). Null when invoicing is off or the order already has one.
   */
  private async assignInvoiceNumber(
    tx: Prisma.TransactionClient,
    businessId: string,
    order: { invoiceNumber?: string | null; taxRegime?: string | null },
  ): Promise<string | undefined> {
    if (order.invoiceNumber) return undefined;
    // AG-02: an app order under s.9(5) is invoiced to the customer by the
    // operator, not by the restaurant: it never takes a number from the
    // business's tax-invoice series (and so never gets a credit note).
    if (order.taxRegime === 'ecom_9_5') return undefined;
    if (typeof this.taxService?.generateInvoiceNumberInTx !== 'function') {
      return undefined;
    }
    const number = await this.taxService.generateInvoiceNumberInTx(
      tx,
      businessId,
    );
    return number ?? undefined;
  }

  /**
   * True when a write failed because of the `(businessId, idempotencyKey)`
   * unique constraint — i.e. a concurrent/retried request already inserted a
   * payment with the same key. This is the authoritative duplicate guard; the
   * pre-check `findFirst` above only catches the common serial-retry case.
   */
  private isIdempotencyConflict(error: unknown): boolean {
    if (
      typeof error !== 'object' ||
      error === null ||
      (error as { code?: string }).code !== 'P2002'
    ) {
      return false;
    }
    // Only the idempotency key: a clash on another unique column (an invoice
    // number) is a real failure, not a replayed request.
    const meta = JSON.stringify((error as { meta?: unknown }).meta ?? {});
    return !/invoice_?number/i.test(meta);
  }

  /**
   * Lock the order row, then re-read it inside the transaction. All balance
   * maths in this service runs on this fresh copy — never on a read taken
   * before the transaction — so concurrent payments serialise on the lock.
   */
  // ── Split bill (QA P2-1) ─────────────────────────────────────────────

  /** The stored order as the split rules read it. */
  private static splitOrderInput(order: {
    items: unknown;
    pricing: unknown;
    balanceDue: unknown;
  }): SplitOrderInput {
    return {
      lines: ((order.items ?? []) as SplitOrderInput['lines']).map((l) => ({
        id: l.id,
        name: l.name,
        quantity: Number(l.quantity) || 0,
        totalPrice: Number(l.totalPrice) || 0,
        status: l.status,
      })),
      pricing: (order.pricing ?? {}) as SplitOrderInput['pricing'],
      balanceDue: Number(order.balanceDue) || 0,
    };
  }

  /**
   * Money already received on the order (not deleted, not a disputed UPI),
   * oldest first, with each one's split share. Inside the payment
   * transaction once the order row is locked, so a concurrent split waits.
   */
  private static async splitPriorPayments(
    db: Pick<Prisma.TransactionClient, 'payment'>,
    businessId: string,
    orderId: string,
  ): Promise<SplitPriorPayment[]> {
    const rows = await db.payment.findMany({
      where: {
        businessId,
        orderId,
        deletedAt: null,
        // A fully refunded share is owed again (its money went back), so
        // it doesn't count toward the split.
        status: {
          in: RECEIVED_PAYMENT_STATUSES.filter((st) => st !== 'refunded'),
        },
        // OFF-06: a disputed UPI payment holds nothing toward the bill.
        OR: [{ verification: null }, { verification: { not: 'disputed' } }],
      },
      orderBy: { createdAt: 'asc' },
      select: { amount: true, receipt: true },
    });
    return rows.map((r) => ({
      amount: Number(r.amount) || 0,
      split: storedSplitOf(r.receipt),
    }));
  }

  private static splitRequestOf(dto: {
    mode: string;
    parts?: number;
    lines?: { lineId: string; quantity: number }[];
  }): SplitRequest {
    return dto.mode === 'equal'
      ? { mode: 'equal', parts: Number(dto.parts) }
      : {
          mode: 'items',
          lines: (dto.lines ?? []).map((l) => ({
            lineId: l.lineId,
            quantity: l.quantity,
          })),
        };
  }

  private static splitRefused(code: SplitRefusal): HttpException {
    switch (code) {
      case 'SPLIT_NOT_AVAILABLE':
        return new ConflictException({
          code: 'SPLIT_NOT_AVAILABLE',
          message:
            'This bill already has a payment that is not part of a split. Take the rest as a normal payment.',
        });
      case 'SPLIT_MODE_MISMATCH':
        return new ConflictException({
          code: 'SPLIT_MODE_MISMATCH',
          message:
            'This bill is already split another way (mode or number of parts).',
        });
      case 'SPLIT_ALREADY_PAID':
        return new ConflictException({
          code: 'SPLIT_ALREADY_PAID',
          message: 'Every share of this bill is already paid.',
        });
      case 'SPLIT_LINES_INVALID':
        return new UnprocessableEntityException({
          code: 'SPLIT_LINES_INVALID',
          message:
            'Choose lines on this order that are still unpaid, at most what is left of each.',
        });
      default:
        return new ConflictException({
          code: 'SPLIT_BALANCE_MISMATCH',
          message:
            'The bill changed since this split was worked out. Check the split again.',
        });
    }
  }

  /**
   * `POST …/payments/split/preview`: where the order's split stands and,
   * when a split is given, the share the next payment would cover (the same
   * computation the payment runs under the lock). Reads only.
   */
  async previewSplit(
    businessId: string,
    dto: {
      orderId: string;
      split?: {
        mode: string;
        parts?: number;
        lines?: { lineId: string; quantity: number }[];
      };
    },
  ): Promise<{
    state: SplitState;
    share: SplitShare | null;
    refusal: SplitRefusal | null;
  }> {
    const order = await this.prisma.order.findFirst({
      where: { id: dto.orderId, businessId, deletedAt: null },
      select: { items: true, pricing: true, balanceDue: true },
    });
    if (!order) throw new NotFoundException('Order not found');
    const input = PaymentService.splitOrderInput(order);
    const prior = await PaymentService.splitPriorPayments(
      this.prisma,
      businessId,
      dto.orderId,
    );
    const state = splitState(input, prior);
    if (!dto.split) return { state, share: null, refusal: null };
    const outcome = computeSplitShare(
      input,
      prior,
      PaymentService.splitRequestOf(dto.split),
    );
    return 'code' in outcome
      ? { state, share: null, refusal: outcome.code }
      : { state, share: outcome.share, refusal: null };
  }

  private async lockAndReadOrder(
    tx: Prisma.TransactionClient,
    orderId: string,
    businessId: string,
  ) {
    const locked = await lockOrderForPayment(tx, orderId, businessId);
    const order = locked
      ? await tx.order.findFirst({
          where: { id: orderId, businessId, deletedAt: null },
        })
      : null;
    if (!order) throw new NotFoundException('Order not found');
    return order;
  }

  async createPayment(
    businessId: string,
    staffId: string,
    dto: CreatePaymentDto,
    context?: PaymentRequestContext,
    /**
     * OFF-03a: a payment replayed from a device (built by the sync endpoint
     * from a verified command, never from a body): the device's payment id,
     * its capture time, the per-device cash cap, and the `sync_commands` row
     * written in the payment transaction.
     */
    offline?: OfflineContext,
  ) {
    // Idempotent retry (offline-write-brief F2, OFF-03a): a key already used
    // replays the payment it recorded, as order creation does; the same key
    // with another body is a 409 IDEMPOTENCY_KEY_REUSED. The fast path for
    // serial retries; the DB unique constraint on (businessId,
    // idempotencyKey) is the authoritative guard against concurrent sends —
    // see the try/catch around the transaction.
    // RX-48: never a plain hash of a voucher code in the fingerprint.
    const fingerprint = paymentFingerprint(
      withoutVoucherCodes(businessId, dto),
    );
    const existingPayment = await this.prisma.payment.findFirst({
      where: {
        businessId,
        idempotencyKey: dto.idempotencyKey,
      },
    });
    if (existingPayment) {
      return this.replayPayment(businessId, existingPayment, fingerprint);
    }
    // OFF-03a: a client-minted payment id (UUIDv7) is the primary key on the
    // sync path; taken already (anywhere) is one generic answer.
    if (offline?.fields.paymentId) {
      const taken = await this.prisma.payment.findUnique({
        where: { id: offline.fields.paymentId },
        select: { id: true },
      });
      if (taken) throw PaymentService.offlineIdConflict();
    }

    // Fast-path validation on a plain read; re-validated under the row lock.
    const preview = await this.prisma.order.findFirst({
      where: { id: dto.orderId, businessId, deletedAt: null },
    });
    if (!preview) {
      throw new NotFoundException('Order not found');
    }
    // OFF-03a/OFF-06: money a till took offline (cash in the drawer, a card
    // on the terminal, UPI on the QR) was really taken: it is always
    // recorded (never refused for the balance), see offlineCashPayability.
    // Every other payment is checked as before.
    const offlineMoney =
      !!offline &&
      !offline.online &&
      (OFFLINE_SYNC_TENDERS as readonly string[]).includes(dto.method);
    const offlineCash = offlineMoney && dto.method === 'cash';
    if (!offlineMoney) {
      try {
        PaymentService.assertPayable(preview, dto.amount);
      } catch (refusal) {
        // QA-5: the same key committed between the key check and this read
        // (a rider's queue resending): replay it, don't refuse it.
        const committed = await this.prisma.payment.findFirst({
          where: {
            businessId,
            idempotencyKey: dto.idempotencyKey,
          },
        });
        if (committed) {
          return this.replayPayment(businessId, committed, fingerprint);
        }
        throw refusal;
      }
    }

    PaymentService.assertManualMethod(dto.method);
    PaymentService.assertCreditTender(dto, offline);
    PaymentService.assertOnAccountTender(dto, offline);
    // RX-48: store credit and vouchers are server-held, whole paise, no tip.
    assertStoredValueTenderShape(dto, offline);

    // QA P0-5: the tip rides beside the payment, never in `amount`.
    const tip = tipFromRequest(dto.tipAmount);

    // Calculate change for cash payments (a cash tip comes out of what was
    // handed over).
    let change = 0;
    if (dto.method === 'cash' && dto.cashReceived) {
      change = roundMoney(dto.cashReceived - dto.amount - tip);
      if (change < 0) {
        throw new BadRequestException(
          'Cash received is less than payment amount',
        );
      }
    }
    // QA P0-3: cash taken online needs an open drawer (fast path; the
    // transaction re-checks under the drawer lock).
    // QA-5: a rider's cash is money already taken: never refused here.
    const rider = context?.riderCollection;
    if (dto.method === 'cash' && !offline && !rider) {
      await this.assertDrawerReadyForCash(businessId, dto.lateCash, context);
    }

    const paymentNumber = generatePaymentNumber();

    let outcome: PaymentTxOutcome;
    try {
      outcome = await this.prisma.$transaction((tx) =>
        this.applyPaymentTx(tx, {
          businessId,
          staffId,
          dto,
          context,
          offline,
          fingerprint,
          paymentNumber,
          change,
          tip,
          offlineMoney,
          offlineCash,
          paymentId: offline?.fields.paymentId,
          tender: offline?.tender,
        }),
      );
    } catch (error) {
      if (error instanceof IdempotentReplay) {
        return this.replayPayment(businessId, error.payment, fingerprint);
      }
      if (this.isIdempotencyConflict(error)) {
        // Lost a race with a concurrent send of the same key: replay the
        // winner's payment (or 409 when the bodies differ).
        const winner = await this.prisma.payment.findFirst({
          where: {
            businessId,
            idempotencyKey: dto.idempotencyKey,
          },
        });
        if (winner) return this.replayPayment(businessId, winner, fingerprint);
        if (offline) throw PaymentService.offlineIdConflict();
        throw new ConflictException(
          'Duplicate payment: this request has already been processed',
        );
      }
      throw error;
    }

    const result = outcome.payment;
    this.notifyOrderChanged(businessId, { orderId: dto.orderId }, 'payment');
    const drawerWarning = await this.drawerWarningFor(
      businessId,
      outcome.drawerRecorded,
      'payment',
    );

    return {
      message: 'Payment processed successfully',
      payment: result,
      change: change > 0 ? change : undefined,
      orderPaymentStatus: outcome.newPaymentStatus,
      remainingBalance: outcome.newBalance,
      ...(outcome.drawerRecorded !== undefined && {
        drawerRecorded: outcome.drawerRecorded,
      }),
      // QA P0-3: a manager's cash recorded late into the last session.
      ...(outcome.lateCashSessionId && {
        lateCash: { sessionId: outcome.lateCashSessionId },
      }),
      ...(drawerWarning && { drawerWarning }),
    };
  }

  /**
   * QA-5: the money a delivery rider collected at the door ("Collected ₹X —
   * Cash / UPI" on the rider link), as a real payment through
   * {@link createPayment}: re-validated against the order's balance under
   * its lock, invoiced when it settles the bill, the loyalty earn and the
   * `order.money_changed` close like any till payment. Idempotent per
   * collection: the key is namespaced by the delivery, so the rider page's
   * offline queue resending it replays the same payment (no second drawer
   * entry, no second invoice number). Cash: the open drawer, else late cash
   * in the most recent session, else no drawer (see `riderCollection`).
   */
  async recordDeliveryCollection(
    businessId: string,
    input: DeliveryCollectionInput,
    /** Where the rider's request came from (audit). */
    origin?: { ipAddress?: string; userAgent?: string },
  ) {
    return this.createPayment(
      businessId,
      '',
      {
        orderId: input.orderId,
        amount: roundMoney(input.amount),
        method: input.method,
        idempotencyKey: PaymentService.deliveryCollectionKey(
          input.deliveryId,
          input.idempotencyKey,
        ),
      } as CreatePaymentDto,
      {
        ...origin,
        riderCollection: {
          deliveryId: input.deliveryId,
          driverId: input.driverId,
        },
      },
    );
  }

  /** The stored key of a rider's collection: per delivery, never a bare client key. */
  static deliveryCollectionKey(deliveryId: string, key: string): string {
    return `delivery:${deliveryId}:${key}`;
  }

  /** QA-5: the payment a rider's collection key already recorded, if any. */
  async findDeliveryCollection(
    businessId: string,
    deliveryId: string,
    key: string,
  ) {
    return this.prisma.payment.findFirst({
      where: {
        businessId,
        idempotencyKey: PaymentService.deliveryCollectionKey(deliveryId, key),
        deletedAt: null,
      },
      select: { id: true, orderId: true, amount: true, method: true },
    });
  }

  // ── Payments › UPI to verify (OFF-06, brief §8.2, BE-OFF-11) ─────────

  /**
   * UPI payments a till recorded offline, newest first (200): by default
   * the unverified ones a manager still has to check against the bank or
   * the soundbox. MANAGER+ (the rows carry amounts).
   */
  async listUpiToVerify(
    businessId: string,
    status: UpiVerificationFilter = 'unverified',
  ): Promise<UpiVerificationListResponseDto> {
    const [rows, openCount] = await Promise.all([
      this.prisma.payment.findMany({
        where: {
          businessId,
          deletedAt: null,
          method: 'upi',
          verification: status,
        },
        orderBy: { createdAt: 'desc' },
        take: 200,
        select: {
          id: true,
          orderId: true,
          orderNumber: true,
          amount: true,
          currency: true,
          clientCapturedAt: true,
          createdAt: true,
          receipt: true,
          verification: true,
          order: {
            select: { offlineRef: true, offlineDeviceId: true },
          },
        },
      }),
      this.prisma.payment.count({
        where: {
          businessId,
          deletedAt: null,
          method: 'upi',
          verification: 'unverified',
        },
      }),
    ]);
    const deviceIds = [
      ...new Set(
        rows
          .map((r) => r.order?.offlineDeviceId)
          .filter((v): v is string => !!v),
      ),
    ];
    const devices = deviceIds.length
      ? await this.prisma.device.findMany({
          where: { id: { in: deviceIds }, businessId },
          select: { id: true, name: true },
        })
      : [];
    const deviceName = new Map(devices.map((d) => [d.id, d.name]));
    return {
      openCount,
      items: rows.map((r) => {
        const receipt = (r.receipt ?? {}) as { upiReference?: unknown };
        return {
          paymentId: r.id,
          orderId: r.orderId,
          orderNumber: r.orderNumber,
          offlineRef: r.order?.offlineRef ?? null,
          amount: roundMoney(Number(r.amount) || 0),
          currency: r.currency,
          capturedAt: r.clientCapturedAt?.toISOString() ?? null,
          recordedAt: r.createdAt.toISOString(),
          upiReference:
            typeof receipt.upiReference === 'string'
              ? receipt.upiReference
              : null,
          verification: r.verification as UpiVerificationFilter,
          deviceName: r.order?.offlineDeviceId
            ? (deviceName.get(r.order.offlineDeviceId) ?? null)
            : null,
        };
      }),
    };
  }

  /**
   * The UPI arrived: `unverified` → `verified`, audited. When no other
   * unverified UPI is left on the order, its `upi_unverified` review flag is
   * acknowledged with it. 409 `UPI_VERIFICATION_NOT_PENDING` when another
   * manager decided first (or it was never an unverified UPI payment).
   */
  async confirmUpiPayment(
    businessId: string,
    paymentId: string,
    userId: string,
  ): Promise<UpiVerificationResultDto> {
    const result = await this.prisma.$transaction(async (tx) => {
      const payment = await tx.payment.findFirst({
        where: { id: paymentId, businessId, deletedAt: null },
        select: { id: true, orderId: true, amount: true, verification: true },
      });
      if (!payment) throw new NotFoundException('Payment not found');
      const order = await this.lockAndReadOrder(
        tx,
        payment.orderId,
        businessId,
      );
      const moved = await tx.payment.updateMany({
        where: {
          id: paymentId,
          businessId,
          method: 'upi',
          verification: 'unverified',
        },
        data: { verification: 'verified' },
      });
      if (moved.count === 0) throw PaymentService.upiNotPending();
      const stillOpen = await tx.payment.count({
        where: {
          businessId,
          orderId: payment.orderId,
          deletedAt: null,
          method: 'upi',
          verification: 'unverified',
        },
      });
      const flagged = order.offlineFlags ?? [];
      const reviewed = order.offlineReviewedFlags ?? [];
      if (
        stillOpen === 0 &&
        flagged.includes('upi_unverified') &&
        !reviewed.includes('upi_unverified')
      ) {
        await tx.order.updateMany({
          where: { id: order.id, businessId },
          data: {
            offlineReviewedFlags: [...reviewed, 'upi_unverified'],
            offlineReviewedAt: new Date(),
            offlineReviewedBy: userId,
          },
        });
      }
      await tx.auditLog.create({
        data: {
          businessId,
          userId,
          action: 'payment.upi_verified',
          resource: 'payment',
          resourceId: paymentId,
          details: {
            orderId: payment.orderId,
            amount: Number(payment.amount),
          },
        },
      });
      return {
        orderId: order.id,
        balanceDue: roundMoney(Number(order.balanceDue) || 0),
        paymentStatus: order.paymentStatus,
      };
    });
    this.notifyOrderChanged(
      businessId,
      { orderId: result.orderId, paymentId },
      'payment',
    );
    return { paymentId, verification: 'verified', ...result };
  }

  /**
   * The UPI never arrived: `unverified` → `disputed`. The payment stops
   * counting toward the order, so its balance is due again (a receivable,
   * `paymentStatus: partial`) and the order is flagged `upi_disputed` for
   * the review queue. The tax invoice stands: GST has no bad-debt relief
   * and a credit note can't be issued for non-payment (§18.2a item 5).
   */
  async disputeUpiPayment(
    businessId: string,
    paymentId: string,
    userId: string,
    note?: string,
  ): Promise<UpiVerificationResultDto> {
    const result = await this.prisma.$transaction(async (tx) => {
      const payment = await tx.payment.findFirst({
        where: { id: paymentId, businessId, deletedAt: null },
        select: { id: true, orderId: true, amount: true, refunds: true },
      });
      if (!payment) throw new NotFoundException('Payment not found');
      // Money already refunded from it was real: confirm it instead.
      if (refundedOn(payment as never) > 0.005)
        throw PaymentService.upiNotPending();
      const order = await this.lockAndReadOrder(
        tx,
        payment.orderId,
        businessId,
      );
      const moved = await tx.payment.updateMany({
        where: {
          id: paymentId,
          businessId,
          method: 'upi',
          verification: 'unverified',
        },
        data: { verification: 'disputed' },
      });
      if (moved.count === 0) throw PaymentService.upiNotPending();
      const flags = [
        ...new Set([...(order.offlineFlags ?? []), 'upi_disputed']),
      ].sort();
      const auditTrail =
        (order.auditTrail as unknown as Array<Record<string, unknown>>) || [];
      // The note stays in the manager-only audit log, not on the order.
      auditTrail.push({
        action: 'order.upi_disputed',
        performedBy: userId,
        performedAt: new Date().toISOString(),
        details: { paymentId, amount: Number(payment.amount) },
      });
      const state = await recomputeOrderPaymentState(
        tx,
        {
          id: order.id,
          businessId,
          pricing: order.pricing,
          invoicedAt: order.invoicedAt,
        },
        () => ({
          offlineFlags: flags,
          auditTrail: auditTrail as unknown as object[],
        }),
      );
      await tx.auditLog.create({
        data: {
          businessId,
          userId,
          action: 'payment.upi_disputed',
          resource: 'payment',
          resourceId: paymentId,
          details: {
            orderId: order.id,
            amount: Number(payment.amount),
            balanceDue: state.balanceDue,
            ...(note?.trim() && { note: note.trim() }),
          },
        },
      });
      return {
        orderId: order.id,
        balanceDue: state.balanceDue,
        paymentStatus: state.paymentStatus,
      };
    });
    this.notifyOrderChanged(
      businessId,
      { orderId: result.orderId, paymentId },
      'payment',
    );
    return { paymentId, verification: 'disputed', ...result };
  }

  private static upiNotPending(): ConflictException {
    return new ConflictException({
      code: 'UPI_VERIFICATION_NOT_PENDING',
      message:
        'This UPI payment was already checked by someone else. Refresh the list.',
    });
  }

  /** OFF-03a: a client-minted payment id already taken (deliberately generic). */
  static offlineIdConflict(): ConflictException {
    return new ConflictException({
      code: 'OFFLINE_ID_CONFLICT',
      message: 'This id is already in use. Record the payment again.',
    });
  }

  /**
   * The answer to a retried payment (F2): the payment the key recorded and
   * the order's balance now, flagged `idempotentReplay`. A key reused with a
   * different body is a 409 `IDEMPOTENCY_KEY_REUSED` (rows from before the
   * fingerprint existed are accepted). Nothing is written: no second drawer
   * entry, no second invoice number.
   */
  // ── Instant sale (ORD-3) ─────────────────────────────────────────────

  /**
   * ORD-3: the instant sale's checks before its transaction opens: each
   * tender is a method staff may record (never a gateway or the app), cash
   * handed over covers its amount and tip, the offline-only card and UPI
   * details ride only an offline sync command, a client-minted payment id is
   * not taken, and (online) cash has a drawer to go into. The transaction
   * re-checks the balance under the order's lock.
   */
  async prepareInstantSale(
    businessId: string,
    settle: InstantSaleSettle,
    context?: PaymentRequestContext,
    offline?: OfflineContext,
  ): Promise<void> {
    const offlineCapture = !!offline && !offline.online;
    // ORD-5: one return credit per sale (two credit locks taken in tender
    // order could deadlock against a sale naming them the other way round).
    if (
      settle.payments.filter((t) => t.method === RETURN_CREDIT_TENDER).length >
      1
    ) {
      throw new BadRequestException({
        code: 'RETURN_CREDIT_TENDER_INVALID',
        message: 'Take one return credit per sale.',
      });
    }
    // RX-48: one wallet spend and one voucher per sale (each is locked once,
    // before any tender, in a fixed order).
    for (const [method, code] of [
      [STORE_CREDIT_TENDER, 'WALLET_TENDER_INVALID'],
      [GIFT_VOUCHER_TENDER, 'VOUCHER_TENDER_INVALID'],
    ] as const) {
      if (
        settle.payments.filter((t) => (t.method as string) === method).length >
        1
      ) {
        throw new BadRequestException({
          code,
          message:
            method === STORE_CREDIT_TENDER
              ? 'Take store credit once per sale.'
              : 'Take one gift voucher per sale.',
        });
      }
    }
    for (const t of settle.payments) {
      PaymentService.assertManualMethod(t.method);
      PaymentService.assertCreditTender(t, offline);
      PaymentService.assertOnAccountTender(t, offline);
      assertStoredValueTenderShape(t, offline);
      if (
        t.method === 'cash' &&
        t.cashReceived !== undefined &&
        t.cashReceived !== null &&
        roundMoney(t.cashReceived - t.amount - tipFromRequest(t.tipAmount)) < 0
      ) {
        throw new BadRequestException(
          'Cash received is less than payment amount',
        );
      }
      if (
        !offlineCapture &&
        (t.cardLast4 !== undefined ||
          t.approvalCode !== undefined ||
          t.upiReference !== undefined)
      ) {
        throw new BadRequestException(
          'Card terminal and UPI details are recorded only with an offline sale.',
        );
      }
    }
    const ids = offline?.fields.paymentIds ?? [];
    if (ids.length > 0) {
      const taken = await this.prisma.payment.findFirst({
        where: { id: { in: ids } },
        select: { id: true },
      });
      if (taken) throw PaymentService.offlineIdConflict();
    }
    // QA P0-3, as `createPayment`: cash taken online needs an open drawer
    // (a synced command is money already taken: never refused here).
    if (!offline && settle.payments.some((t) => t.method === 'cash')) {
      await this.assertDrawerReadyForCash(businessId, settle.lateCash, context);
    }
  }

  /**
   * ORD-3: record an instant sale's tenders **inside the order's create
   * transaction**, each through the same body as `createPayment`
   * ({@link applyPaymentTx}): re-validated against the locked order's
   * balance, cash into the open drawer (offline: the session open at
   * capture, late cash otherwise), the invoice number with the tender that
   * settles the bill (`invoicedAt` and `suppliedAt` stamped by
   * `invoicedAtStamp`/`supplyTimeStamp`), the rollup, the loyalty earn and
   * the audit rows. A failure rolls the whole sale back, order included.
   * Payment rows are keyed `sale:<orderId>:<n>`: the order's own idempotency
   * key guards a retry, so a replay never reaches here.
   */
  async recordInstantSaleTx(
    tx: Prisma.TransactionClient,
    p: {
      businessId: string;
      staffId: string;
      orderId: string;
      settle: InstantSaleSettle;
      context?: PaymentRequestContext;
      offline?: OfflineContext;
    },
  ): Promise<InstantSaleTenders> {
    const { businessId, staffId, orderId, settle, context, offline } = p;
    const outcomes: PaymentTxOutcome[] = [];
    let change = 0;
    let drawerRecorded: boolean | undefined;
    let lateCashSessionId: string | undefined;
    // RX-31: an on-account tender locks the customer; take that lock before
    // any tender (a cash one locks the drawer), in the order a receipt into
    // the drawer takes them (customer, then drawer), so the two never deadlock.
    if (
      settle.payments.some((t) => (t.method as string) === ON_ACCOUNT_TENDER)
    ) {
      const o = await tx.order.findFirst({
        where: { id: orderId, businessId },
        select: { customerId: true },
      });
      if (o?.customerId) {
        await lockCustomerForCredit(tx, businessId, o.customerId);
      }
    }
    // RX-48: lock the wallet and the voucher before any tender too (a cash
    // tender locks the drawer; a top-up or voucher sale locks the wallet or
    // voucher, then the drawer), so the two never deadlock. The tender's own
    // lock below is then a no-op re-lock in this transaction.
    await this.preLockStoredValueTx(tx, businessId, orderId, settle.payments);
    for (const [i, t] of settle.payments.entries()) {
      const dto: CreatePaymentDto = {
        orderId,
        amount: t.amount,
        method: t.method,
        idempotencyKey: `sale:${orderId}:${i}`,
        ...(t.cashReceived !== undefined && { cashReceived: t.cashReceived }),
        ...(t.tipAmount !== undefined && { tipAmount: t.tipAmount }),
        ...(t.transactionReference && {
          transactionReference: t.transactionReference,
        }),
        ...(t.returnCreditId && { returnCreditId: t.returnCreditId }),
        ...(t.voucherCode && { voucherCode: t.voucherCode }),
        ...(settle.lateCash !== undefined && { lateCash: settle.lateCash }),
      };
      const tip = tipFromRequest(t.tipAmount);
      const tenderChange =
        t.method === 'cash' && t.cashReceived
          ? roundMoney(t.cashReceived - t.amount - tip)
          : 0;
      if (tenderChange < 0) {
        throw new BadRequestException(
          'Cash received is less than payment amount',
        );
      }
      const offlineMoney =
        !!offline &&
        !offline.online &&
        (OFFLINE_SYNC_TENDERS as readonly string[]).includes(t.method);
      const outcome = await this.applyPaymentTx(tx, {
        businessId,
        staffId,
        dto,
        context,
        offline,
        fingerprint: paymentFingerprint(withoutVoucherCodes(businessId, dto)),
        paymentNumber: generatePaymentNumber(),
        change: tenderChange,
        tip,
        offlineMoney,
        offlineCash: offlineMoney && t.method === 'cash',
        paymentId: offline?.fields.paymentIds?.[i],
        tender: {
          ...(t.cardLast4 && { cardLast4: t.cardLast4 }),
          ...(t.approvalCode && { approvalCode: t.approvalCode }),
          ...(t.upiReference && { upiReference: t.upiReference }),
        },
        embedded: true,
      });
      outcomes.push(outcome);
      change = roundMoney(change + tenderChange);
      if (outcome.drawerRecorded !== undefined) {
        drawerRecorded = (drawerRecorded ?? true) && outcome.drawerRecorded;
      }
      lateCashSessionId ??= outcome.lateCashSessionId;
    }
    return {
      outcomes,
      change,
      ...(drawerRecorded !== undefined && { drawerRecorded }),
      ...(lateCashSessionId && { lateCashSessionId }),
    };
  }

  /**
   * ORD-3: after the instant sale committed: open screens hear the money
   * change, and the cashier gets the warning when cash reached no drawer.
   * Never throws.
   */
  async afterInstantSale(
    businessId: string,
    orderId: string,
    drawerRecorded: boolean | undefined,
  ): Promise<DrawerWarning | undefined> {
    this.notifyOrderChanged(businessId, { orderId }, 'payment');
    return this.drawerWarningFor(businessId, drawerRecorded, 'payment');
  }

  /**
   * The payment transaction's body (`createPayment`): lock and re-read the
   * order, write the payment, invoice the order when it settles (number,
   * `invoicedAt`, `suppliedAt`), the rollup, the loyalty earn, the audit row,
   * cash into the drawer (offline: the session open at capture) and the
   * offline caps. ORD-3 runs it once per tender of an instant sale inside the
   * order's own create transaction (`embedded`): the order is new there, so
   * the idempotency, gateway-attempt and self-report reads are skipped, and
   * the offline command is committed once by the create, not per tender.
   */
  private async applyPaymentTx(
    tx: Prisma.TransactionClient,
    a: {
      businessId: string;
      staffId: string;
      dto: CreatePaymentDto;
      context?: PaymentRequestContext;
      offline?: OfflineContext;
      fingerprint: string;
      paymentNumber: string;
      change: number;
      tip: number;
      offlineMoney: boolean;
      offlineCash: boolean;
      /** The client-minted payment id (sync path). */
      paymentId?: string;
      /** OFF-06: the offline card/UPI details, already checked. */
      tender?: OfflineContext['tender'];
      /** ORD-3: a tender of an instant sale, in the order's create transaction. */
      embedded?: boolean;
    },
  ): Promise<PaymentTxOutcome> {
    const {
      businessId,
      staffId,
      dto,
      context,
      offline,
      fingerprint,
      paymentNumber,
      change,
      tip,
      offlineMoney,
      offlineCash,
    } = a;
    const embedded = a.embedded === true;
    const rider = context?.riderCollection;
    let order = await this.lockAndReadOrder(tx, dto.orderId, businessId);
    // QA-5: the same key committed while we waited for the lock (a
    // rider's queue resending after a timeout): replay it.
    if (dto.idempotencyKey && !embedded) {
      const committed = await tx.payment.findFirst({
        where: {
          businessId,
          idempotencyKey: dto.idempotencyKey,
        },
      });
      if (committed) throw new IdempotentReplay(committed);
    }
    // OFF-06 (§4.1): the write-off of a re-priced bill commits with the
    // payment (same transaction, order already locked); re-read after.
    if (offline?.beforePayment) {
      await offline.beforePayment(tx);
      order = await this.lockAndReadOrder(tx, dto.orderId, businessId);
    }
    let balanceDue: number;
    let applied = dto.amount;
    let touchOrder = true;
    if (offlineMoney) {
      const p = PaymentService.offlineCashPayability(order, dto.amount);
      balanceDue = p.balanceDue;
      applied = p.applied;
      touchOrder = p.touchOrder;
      if (p.excess > 0.005) {
        // More cash than the server's bill (re-priced, paid twice by two
        // tills, voided meanwhile): the excess is owed back, flagged.
        offline!.flags.add('overpaid_offline');
        offline!.notes.overpaid = {
          amount: dto.amount,
          applied,
          excess: p.excess,
        };
      }
    } else {
      balanceDue = PaymentService.assertPayable(order, dto.amount);
    }
    // QA P2-1: one guest's share of a split bill. Worked out here, on
    // the locked order and the money already on it; the amount must be
    // exactly that share (never the client's figure).
    let split: SplitShare | null = null;
    if (dto.split) {
      if (offline) throw PaymentService.splitRefused('SPLIT_NOT_AVAILABLE');
      const outcome = computeSplitShare(
        PaymentService.splitOrderInput(order),
        await PaymentService.splitPriorPayments(tx, businessId, dto.orderId),
        PaymentService.splitRequestOf(dto.split),
      );
      if ('code' in outcome) throw PaymentService.splitRefused(outcome.code);
      if (Math.abs(outcome.share.total - dto.amount) > 0.005) {
        throw new ConflictException({
          code: 'SPLIT_BALANCE_MISMATCH',
          message: `This split's share is ${outcome.share.total}, not ${dto.amount}.`,
          details: { expected: outcome.share.total },
        });
      }
      split = outcome.share;
    }
    // A gateway charge that may have taken money guards the order
    // (BE-POS-06): don't let a second payment land on top of it.
    // ORD-3: an instant sale's order was created in this transaction: no
    // gateway attempt or self-report can be on it yet.
    if (!embedded) {
      await assertNoArmedGatewayAttempt(tx, businessId, dto.orderId);
    }
    const newBalance = roundMoney(balanceDue - applied);
    const newPaymentStatus = newBalance <= 0 ? 'paid' : 'partial';
    const taxDetails = PaymentService.taxDetailsFor(order.pricing);

    // OFF-06 (§8.1, §8.2): a card on a standalone terminal is checked
    // against the terminal's settlement (`manual`); UPI on a static QR
    // counts toward the order until a manager confirms it (`unverified`).
    // QA-5: UPI a rider took at the door (to the restaurant's QR) is
    // checked by a manager the same way.
    const verification = offlineMoney
      ? dto.method === 'card'
        ? 'manual'
        : dto.method === 'upi'
          ? 'unverified'
          : null
      : rider && dto.method === 'upi'
        ? 'unverified'
        : null;
    if (verification === 'unverified' && offline) {
      offline.flags.add('upi_unverified');
    }
    // RX-31: putting the bill on the customer's account is checked against
    // their credit limit under the customer's row lock (after the order's,
    // the order every money writer takes), in this transaction. Online only.
    let onAccount: OnAccountOutcome | null = null;
    if ((dto.method as string) === ON_ACCOUNT_TENDER) {
      if (offline) throw onAccountOfflineRefused();
      // The rest of the bill goes on account, never a part of it: the bill is
      // invoiced by this payment, so its Debtors debit (the books) and the
      // customer's receivable start together.
      if (newBalance > 0.004) {
        throw new BadRequestException({
          code: 'ON_ACCOUNT_TENDER_INVALID',
          message:
            'Put the whole balance on account, or take the rest another way first.',
        });
      }
      const biz = await tx.business.findUnique({
        where: { id: businessId },
        select: { timezone: true },
      });
      onAccount = await chargeOnAccountTx(tx, {
        currency: order.currency,
        businessId,
        orderId: dto.orderId,
        customerId: order.customerId,
        amount: dto.amount,
        existingDueDate: order.dueDate ?? null,
        timeZone: tzOrUtc(biz?.timezone),
        role: context?.actorRole ?? null,
      });
    }
    // RX-48: spend store credit or a gift voucher under its row lock, in this
    // transaction (after the order's lock): refused here rolls the payment
    // back. Server-held, so never from a synced command. The payment's id is
    // minted first so the spend entry names it.
    let storedValue: StoredValueSpend | null = null;
    let storedValuePaymentId: string | undefined;
    if (isStoredValueTender(dto.method)) {
      assertStoredValueTenderShape(dto, offline);
      storedValuePaymentId = randomUUID();
      storedValue = await this.spendStoredValueTx(tx, {
        businessId,
        staffId,
        dto,
        paymentId: storedValuePaymentId,
        customerId: order.customerId,
        currency: order.currency,
      });
    }
    const tender = offlineMoney ? a.tender : undefined;
    const payment = await tx.payment.create({
      data: {
        ...(storedValuePaymentId && { id: storedValuePaymentId }),
        ...(verification && { verification }),
        ...(offline && {
          ...(a.paymentId && { id: a.paymentId }),
          // OFF-05a: the capture time dates the supply (tax period) only
          // when the money was taken offline and the device clock is
          // trusted (inside the grant window: no `clock_suspect`). A
          // command captured online, or with a suspect clock, keeps its
          // capture time in `sync_commands` and the audit row only.
          ...(!offline.online &&
            !offline.flags.has('clock_suspect') && {
              clientCapturedAt: offline.capturedAt,
            }),
        }),
        idempotencyHash: fingerprint,
        paymentNumber,
        businessId,
        orderId: dto.orderId,
        orderNumber: order.orderNumber,
        // Always inherit the order's currency. Re-reading the outlet here
        // would mislabel payments against orders placed before a currency
        // change.
        currency: order.currency,
        amount: dto.amount,
        // QA P0-5: its own column, outside the bill, sales and GST.
        tipAmount: tip,
        method: dto.method,
        status: 'completed',
        customerInfo: sealContact(dto.customerInfo, {
          untrusted: true,
        }) as object,
        // A JSON string (the envelope) in the Json column (PR-2).
        billingAddress:
          sealJson(dto.billingAddress, { untrusted: true }) ?? undefined,
        taxDetails: taxDetails as object,
        idempotencyKey: dto.idempotencyKey,
        // QA-5: a rider's collection has no staff user.
        processedBy: staffId || null,
        processedAt: new Date(),
        receipt: {
          ...(rider && {
            collectedBy: 'rider',
            deliveryId: rider.deliveryId,
          }),
          receiptNumber: generateReceiptNumber(),
          generatedAt: new Date().toISOString(),
          paymentMethod: dto.method,
          amountPaid: dto.amount,
          change: change > 0 ? change : undefined,
          ...(tip > 0 && { tipAmount: tip }),
          transactionReference:
            dto.transactionReference ?? tender?.approvalCode,
          // OFF-06: only the last 4 and the approval code, never more.
          ...(tender?.cardLast4 && { cardLast4: tender.cardLast4 }),
          ...(tender?.approvalCode && {
            approvalCode: tender.approvalCode,
          }),
          ...(tender?.upiReference && {
            upiReference: tender.upiReference,
          }),
          ...(dto.idempotencyKey && { idempotencyKey: dto.idempotencyKey }),
          // ORD-5: the return credit this payment spent.
          ...(dto.returnCreditId && { returnCreditId: dto.returnCreditId }),
          // RX-48: the wallet or voucher this payment spent (ids and the
          // balance left; never the voucher's code).
          ...(storedValue && { storedValue: storedValue as unknown as object }),
          // QA P2-1: the share this payment covers (its own receipt).
          ...(split && { split: split as unknown as object }),
        },
      },
    });

    // ORD-5: spend the return credit under its row lock, in this
    // transaction (after the order's lock): refused here rolls the payment
    // back. Credits are server-held, so never from a synced command.
    let creditBalanceAfter: number | undefined;
    if (dto.method === RETURN_CREDIT_TENDER) {
      PaymentService.assertCreditTender(dto, offline);
      const redeemed = await redeemReturnCreditTx(tx, {
        businessId,
        creditId: dto.returnCreditId!,
        paymentId: payment.id,
        orderId: dto.orderId,
        amount: dto.amount,
        currency: order.currency,
        staffId,
      });
      creditBalanceAfter = redeemed.balanceAfter;
    }

    // Invoice number when the order becomes fully paid (tax enabled),
    // inside this transaction.
    const invoiceNumber =
      touchOrder && newPaymentStatus === 'paid'
        ? await this.assignInvoiceNumber(tx, businessId, order)
        : undefined;

    // Build updated audit trail before the single order update
    const existingAuditTrail =
      (order.auditTrail as unknown as Array<Record<string, unknown>>) || [];
    existingAuditTrail.push({
      action: 'order.payment_received',
      performedBy: staffId || 'rider',
      performedAt: new Date().toISOString(),
      details: {
        paymentNumber,
        amount: dto.amount,
        method: dto.method,
        newPaymentStatus,
        remainingBalance: newBalance,
        ...(invoiceNumber && { invoiceNumber }),
        ...(split && {
          split: { mode: split.mode, part: split.part, parts: split.parts },
        }),
      },
    });

    // Single atomic order update (balance + status + audit trail). An
    // offline cash payment on an order already settled or cancelled
    // leaves its state alone (the excess is flagged for a refund).
    // OFF-05a: an order invoiced now whose money a device took offline
    // earlier keeps that capture as its time of supply (tax period).
    const invoiced = touchOrder ? invoicedAtStamp(newPaymentStatus, order) : {};
    const supplied = await supplyTimeStamp(
      tx,
      { id: dto.orderId, businessId },
      invoiced,
    );
    await tx.order.updateMany({
      where: { id: dto.orderId, businessId },
      data: touchOrder
        ? {
            balanceDue: newBalance,
            paymentStatus: newPaymentStatus,
            auditTrail: existingAuditTrail as unknown as object[],
            ...(invoiceNumber && { invoiceNumber }),
            ...invoiced,
            ...supplied,
            // RX-31: the bill's due date on account (first tender only).
            ...(onAccount?.dueDate && { dueDate: onAccount.dueDate }),
          }
        : { auditTrail: existingAuditTrail as unknown as object[] },
    });
    // The rollup (BE-ANA-10): this bill may have been invoiced now. Same
    // transaction, one statement (perf PR 2): a staff payment that fails
    // here is refused and retried; nothing was captured by a gateway.
    await markOrderSalesDays(tx, businessId, [dto.orderId], new Date(), {
      savepoint: false,
    });

    // A paid order can't also have an open "I paid" self-report, or an
    // unarmed gateway attempt left from a charge that never ran.
    if (touchOrder && newPaymentStatus === 'paid') {
      if (!embedded) {
        await supersedePendingSelfReport(tx, businessId, dto.orderId);
        await clearGatewayAttempts(tx, businessId, dto.orderId);
      }
      // QA P2-8: the settling payment earns the loyalty points.
      await this.earnOnSettlementTx(tx, businessId, order);
    }

    await tx.auditLog.create({
      data: {
        businessId,
        userId: staffId || null,
        action: 'payment.create',
        resource: 'payment',
        resourceId: payment.id,
        details: {
          paymentNumber,
          orderNumber: order.orderNumber,
          amount: dto.amount,
          method: dto.method,
          change,
          ...(rider && {
            via: 'rider_link',
            deliveryId: rider.deliveryId,
            driverId: rider.driverId,
            ...(verification && { verification }),
          }),
          ...(tip > 0 && { tipAmount: tip }),
          ...(invoiceNumber && { invoiceNumber }),
          ...(dto.returnCreditId && {
            returnCreditId: dto.returnCreditId,
            creditBalanceAfter,
          }),
          // RX-48: ids and the balance left only.
          ...(storedValue && { storedValue }),
          // RX-31: ids only (the customer, never their details).
          ...(onAccount && {
            onAccount: true,
            customerId: order.customerId,
          }),
        },
        ipAddress: context?.ipAddress,
        userAgent: context?.userAgent,
      },
    });

    // Cash goes into the open drawer in the same transaction (ORD-21).
    // BE-FIN-24: say when there was no drawer to put it in.
    let drawerRecorded: boolean | undefined;
    let lateCashSessionId: string | undefined;
    if (offlineCash && !offline!.flags.has('clock_suspect')) {
      // OFF-06 (brief §8.3, BE-OFF-10): cash taken offline goes to the
      // session that was open when it was taken; a session closed since
      // gets it as late cash (its expected amount and variance
      // recomputed); none open then = in no drawer. Both are flagged.
      // A suspect device clock can't choose a session (it could rewrite
      // an old count): that cash goes to the session open now, flagged.
      const landed = await this.cashDrawerService.recordOfflineCash(
        businessId,
        {
          id: payment.id,
          type: 'payment',
          // QA P0-5: a cash tip is in the drawer too (reported apart).
          amount: roundMoney(dto.amount + tip),
          ...(tip > 0 && { tip }),
          orderId: dto.orderId,
          orderNumber: order.orderNumber,
          paymentId: payment.id,
          description: `Cash payment for order ${order.orderNumber}`,
          performedBy: staffId,
          performedAt: offline!.capturedAt.toISOString(),
        },
        offline!.capturedAt,
        tx,
      );
      drawerRecorded = landed.outcome !== 'none';
      if (landed.outcome !== 'open') {
        offline!.flags.add('late_cash');
        offline!.notes.lateCash = {
          outcome: landed.outcome,
          ...(landed.sessionId && { sessionId: landed.sessionId }),
        };
      }
    } else if (dto.method === 'cash') {
      if (offlineCash) offline!.flags.add('late_cash');
      const entry: CashTransaction = {
        id: payment.id,
        type: 'payment',
        // QA P0-5: a cash tip is in the drawer too (reported apart).
        amount: roundMoney(dto.amount + tip),
        ...(tip > 0 && { tip }),
        orderId: dto.orderId,
        orderNumber: order.orderNumber,
        paymentId: payment.id,
        description: rider
          ? `Cash collected by the rider for order ${order.orderNumber}`
          : `Cash payment for order ${order.orderNumber}`,
        performedBy: staffId || 'rider',
        performedAt: (offline?.capturedAt ?? new Date()).toISOString(),
      };
      if (offline) {
        // A synced command is money already taken: never refused.
        drawerRecorded = await this.cashDrawerService.recordTransaction(
          businessId,
          entry,
          tx,
        );
      } else {
        const landed = await this.cashIntoDrawer(
          tx,
          businessId,
          entry,
          dto.lateCash,
          context,
        );
        drawerRecorded = landed.recorded;
        lateCashSessionId = landed.lateSessionId;
      }
    }

    // OFF-03a/OFF-06 (§8.1): money taken offline (cash + card + UPI)
    // counts against the device's cap for this offline period (the grant
    // in force), and a UPI payment against the per-payment cap. Above a
    // cap the money is still recorded (the guest paid): a MANAGER on the
    // device (their grant entry may approve) or a valid offline approval
    // covers it; otherwise the manager sees a flag.
    if (offlineMoney) {
      const o = offline!;
      const limits = o.grant?.claims.limits;
      // ORD-3: an instant sale's earlier tenders count too (they ride the
      // same command, whose row is written once, at the end). Its row holds
      // one cap: a discount above STAFF keeps `cap_*`, and the takings ride
      // `result.takings`, which `offlineCapUsed` adds to the cash bucket.
      const discountHoldsCap = !!o.cap && o.cap.bucket !== 'cash';
      const running = discountHoldsCap
        ? (o.takings ?? 0)
        : o.cap?.bucket === 'cash'
          ? o.cap.amount
          : 0;
      const used = roundMoney(
        (await offlineCapUsed(tx, businessId, o, 'cash')) + running,
      );
      const caps = offlineTenderCapCheck({
        method: dto.method,
        amount: dto.amount,
        usedThisPeriod: used,
        limits: {
          cashPerPeriod: limits?.cashPerPeriod ?? 0,
          upiPerTxn: limits?.upiPerTxn ?? 0,
        },
      });
      const authorisedBy = o.approver
        ? o.approver.userId
        : o.grantStaff?.caps.approveOffline
          ? o.actor.userId
          : null;
      if (caps.overPeriod) {
        o.notes.cashOverCap = {
          cap: limits?.cashPerPeriod ?? 0,
          usedThisPeriod: used,
          ...(authorisedBy && { approvedBy: authorisedBy }),
        };
        if (!authorisedBy) o.flags.add('cash_over_offline_cap');
      }
      if (caps.overUpiTxn) {
        o.notes.upiOverCap = {
          cap: limits?.upiPerTxn ?? 0,
          ...(authorisedBy && { approvedBy: authorisedBy }),
        };
        if (!authorisedBy) o.flags.add('upi_over_offline_cap');
      }
      if (discountHoldsCap) o.takings = roundMoney(running + dto.amount);
      else o.cap = { bucket: 'cash', amount: roundMoney(running + dto.amount) };
    }
    if (offline && !embedded) {
      await offline.commit(tx, {
        orderId: dto.orderId,
        paymentId: payment.id,
      });
    }

    return {
      payment,
      orderNumber: order.orderNumber,
      newBalance,
      newPaymentStatus,
      drawerRecorded,
      lateCashSessionId,
      invoiceNumber,
    };
  }

  private async replayPayment(
    businessId: string,
    payment: Payment & { idempotencyHash?: string | null },
    fingerprint: string,
  ) {
    // A row from before fingerprints (no hash) or a deleted payment can't
    // prove the retry is the same request: refuse as before (409), so an old
    // key can't read back someone else's payment (its contact details).
    if (!payment.idempotencyHash || payment.deletedAt) {
      throw new ConflictException(
        'Duplicate payment: this request has already been processed',
      );
    }
    assertSamePaymentRequest(payment.idempotencyHash, fingerprint);
    const order = await this.prisma.order.findFirst({
      where: { id: payment.orderId, businessId },
      select: { paymentStatus: true, balanceDue: true },
    });
    const change = Number(
      (payment.receipt as { change?: unknown } | null)?.change ?? 0,
    );
    return {
      message: 'Payment processed successfully',
      payment,
      change: change > 0 ? change : undefined,
      orderPaymentStatus: order?.paymentStatus ?? 'paid',
      remainingBalance: Number(order?.balanceDue ?? 0),
      idempotentReplay: true as const,
    };
  }

  /**
   * The cashier-facing warning for cash that reached no drawer (load
   * benchmark #5). Only asked when the drawer append returned false; runs
   * after the commit and never throws, so it can't fail a recorded payment.
   */
  /**
   * QA P0-3: refuse cash taken online when the business keeps drawers and
   * none is open, before anything is written. A MANAGER+ asking for late cash
   * passes (the transaction puts it in the most recent session); a STAFF
   * asking for it is refused. A business that has never opened a drawer
   * takes cash with no drawer, as before.
   */
  private async assertDrawerReadyForCash(
    businessId: string,
    lateCash: boolean | undefined,
    context?: PaymentRequestContext,
  ): Promise<void> {
    const manager = PaymentService.isManager(context?.actorRole);
    if (lateCash && !manager) throw PaymentService.lateCashNeedsManager();
    if (lateCash) return;
    if (await this.cashDrawerService.hasOpenSession(businessId)) return;
    if (!(await this.cashDrawerService.usesDrawers(businessId))) return;
    throw PaymentService.drawerClosedForCash(manager);
  }

  /**
   * QA P0-3: put a cash payment in the open drawer, in the payment's
   * transaction (under the drawer lock, so a close can't slip between). With
   * none open: a business that never used drawers records no drawer (as
   * before); otherwise a MANAGER+ asking for `lateCash` gets it recorded as
   * late cash in the most recent session (OFF-06's path: its expected amount
   * and variance recomputed), and anyone else is refused (409
   * `CASH_DRAWER_CLOSED`), which rolls the payment back.
   */
  private async cashIntoDrawer(
    tx: Prisma.TransactionClient,
    businessId: string,
    entry: CashTransaction,
    lateCash: boolean | undefined,
    context?: PaymentRequestContext,
  ): Promise<{ recorded: boolean; lateSessionId?: string }> {
    if (await this.cashDrawerService.recordTransaction(businessId, entry, tx)) {
      return { recorded: true };
    }
    if (!(await this.cashDrawerService.usesDrawers(businessId, tx))) {
      return { recorded: false };
    }
    const manager = PaymentService.isManager(context?.actorRole);
    // QA-5: a rider's collection lands as late cash like a manager's (money
    // already taken; the LATE_CASH audit row names the session).
    if ((lateCash && manager) || context?.riderCollection) {
      const landed = await this.cashDrawerService.recordLateCash(
        businessId,
        entry,
        tx,
      );
      if (landed.outcome === 'open') return { recorded: true };
      if (landed.outcome === 'late') {
        return { recorded: true, lateSessionId: landed.sessionId };
      }
      if (context?.riderCollection) return { recorded: false };
    }
    if (lateCash && !manager) throw PaymentService.lateCashNeedsManager();
    throw PaymentService.drawerClosedForCash(manager);
  }

  private static isManager(role: string | null | undefined): boolean {
    return getRoleRank(role ?? '') >= getRoleRank(USER_ROLES.MANAGER);
  }

  /** QA P0-3: cash with no drawer open (a business that keeps drawers). */
  static drawerClosedForCash(canRecordLate: boolean): ConflictException {
    return new ConflictException({
      code: 'CASH_DRAWER_CLOSED',
      message:
        'No cash drawer is open. Open the drawer, then take the cash, so it is in the count.',
      details: { canRecordLate },
    });
  }

  /** QA P0-3: only MANAGER+ may record cash into a drawer already closed. */
  static lateCashNeedsManager(): ForbiddenException {
    return new ForbiddenException({
      code: 'LATE_CASH_REQUIRES_MANAGER',
      message:
        'Only a manager can record cash into a drawer that is already closed.',
    });
  }

  private async drawerWarningFor(
    businessId: string,
    drawerRecorded: boolean | undefined,
    kind: 'payment' | 'refund',
  ): Promise<DrawerWarning | undefined> {
    if (drawerRecorded !== false) return undefined;
    try {
      return await this.cashDrawerService.unrecordedCashWarning(
        businessId,
        kind,
      );
    } catch {
      // The money is already recorded. A 500 here would invite a retry that
      // only 409s as a duplicate, so the flag alone has to do.
      return undefined;
    }
  }

  /**
   * Razorpay / Stripe payments are only ever recorded by their settlement
   * (checkout verify, POS confirm, webhook) from what the gateway actually
   * received — never typed in by staff, where the amount and the gateway's
   * own record could disagree.
   */
  private static assertManualMethod(method: string): void {
    // AG-02: "Paid to the app" is written by the app order's own create
    // transaction, for its whole total, and nowhere else.
    if (method === 'aggregator') {
      throw new BadRequestException({
        code: 'AGGREGATOR_PAYMENT_NOT_MANUAL',
        message:
          'Payments to Swiggy or Zomato are recorded when the app order is placed. Choose how this customer paid instead.',
      });
    }
    if (method === 'razorpay' || method === 'stripe') {
      throw new BadRequestException({
        code: 'GATEWAY_METHOD_NOT_MANUAL',
        message: `${method === 'razorpay' ? 'Razorpay' : 'Stripe'} payments are recorded automatically when the gateway confirms them. Take the payment through the ${method === 'razorpay' ? 'Razorpay' : 'Stripe'} option instead of recording it manually.`,
      });
    }
  }

  /**
   * ORD-5: a `return_credit` tender names its credit (and only it may), no
   * tip or cash rides it, and it is never taken from a synced command:
   * credits are held by the server (`OFFLINE_RETURN_CREDIT_NOT_ALLOWED`).
   */
  static assertCreditTender(
    t: {
      method: string;
      returnCreditId?: string | null;
      tipAmount?: number | null;
      cashReceived?: number | null;
      amount?: number;
    },
    offline?: unknown,
  ): void {
    assertCreditReference(t.method, t.returnCreditId);
    if (t.method !== RETURN_CREDIT_TENDER) return;
    if (offline) {
      throw new BadRequestException({
        code: 'OFFLINE_RETURN_CREDIT_NOT_ALLOWED',
        message:
          'Return credit is checked by the server. Take it once this device is online.',
      });
    }
    // Whole paise only: the redemption and the payment row must agree to
    // the paisa (a Decimal(12,2) column would round 10.005 up, JS down).
    const amount = t.amount;
    if (
      typeof amount === 'number' &&
      Math.abs(Math.round(amount * 100) - amount * 100) > 1e-6
    ) {
      throw new BadRequestException({
        code: 'RETURN_CREDIT_TENDER_INVALID',
        message: 'A return-credit payment is in whole paise.',
      });
    }
    if ((t.tipAmount ?? 0) > 0 || (t.cashReceived ?? 0) > 0) {
      throw new BadRequestException({
        code: 'RETURN_CREDIT_TENDER_INVALID',
        message: 'A return-credit payment carries no tip or cash.',
      });
    }
  }

  /**
   * RX-31: an `on_account` tender is online only (`ON_ACCOUNT_OFFLINE_NOT_ALLOWED`)
   * and carries no tip, cash handed over or split share. The customer, the
   * limit and the due date are checked in the transaction (`chargeOnAccountTx`).
   */
  static assertOnAccountTender(
    t: {
      method: string;
      tipAmount?: number | null;
      cashReceived?: number | null;
      split?: unknown;
    },
    offline?: unknown,
  ): void {
    if (t.method !== ON_ACCOUNT_TENDER) return;
    if (offline) throw onAccountOfflineRefused();
    assertOnAccountTenderShape(t);
  }

  /**
   * RX-48: an instant sale's wallet and voucher locks, taken before any
   * tender (order → customer → wallet → voucher → drawer). Nothing is
   * checked here: each tender checks its balance under the same lock.
   */
  private async preLockStoredValueTx(
    tx: Prisma.TransactionClient,
    businessId: string,
    orderId: string,
    tenders: ReadonlyArray<{ method: string; voucherCode?: string }>,
  ): Promise<void> {
    if (tenders.some((t) => t.method === STORE_CREDIT_TENDER)) {
      const o = await tx.order.findFirst({
        where: { id: orderId, businessId },
        select: { customerId: true, currency: true },
      });
      if (o?.customerId) {
        await lockWallet(tx, {
          businessId,
          customerId: o.customerId,
          currency: o.currency,
          open: false,
        });
      }
    }
    const voucher = tenders.find((t) => t.method === GIFT_VOUCHER_TENDER);
    if (voucher?.voucherCode) {
      await lockVoucher(tx, businessId, {
        codeHash: voucherHashOf(businessId, voucher.voucherCode),
      });
    }
  }

  /** RX-48: spend the wallet or voucher a payment names (in its transaction). */
  private async spendStoredValueTx(
    tx: Prisma.TransactionClient,
    p: {
      businessId: string;
      staffId: string;
      dto: CreatePaymentDto;
      paymentId: string;
      customerId: string | null;
      currency: string;
    },
  ): Promise<StoredValueSpend> {
    if ((p.dto.method as string) === STORE_CREDIT_TENDER) {
      const spent = await spendWalletTx(tx, {
        businessId: p.businessId,
        customerId: p.customerId,
        paymentId: p.paymentId,
        orderId: p.dto.orderId,
        amount: p.dto.amount,
        currency: p.currency,
        staffId: p.staffId,
      });
      return {
        kind: 'wallet',
        walletId: spent.walletId,
        balanceAfter: spent.balanceAfter,
      };
    }
    const redeemed = await redeemVoucherTx(tx, {
      businessId: p.businessId,
      voucherCode: p.dto.voucherCode ?? '',
      paymentId: p.paymentId,
      orderId: p.dto.orderId,
      amount: p.dto.amount,
      currency: p.currency,
      staffId: p.staffId,
    });
    return {
      kind: 'voucher',
      voucherId: redeemed.voucherId,
      voucherNumber: formatVoucherNumber(redeemed.number),
      balanceAfter: redeemed.balanceAfter,
    };
  }

  /**
   * RX-48: stored value is never turned into money. A `store_credit`
   * payment is refunded only back onto the wallet and a `gift_voucher`
   * payment onto its voucher; and only such a payment can be refunded that
   * way.
   */
  static assertStoredValueRefund(
    paymentMethod: string,
    refundMethod: string,
  ): void {
    const wallet = STORE_CREDIT_TENDER as string;
    const voucher = GIFT_VOUCHER_TENDER as string;
    if (paymentMethod === wallet && refundMethod !== wallet) {
      throw new BadRequestException({
        code: 'WALLET_REFUND_TO_WALLET',
        message:
          'This was paid with store credit. Refund it back to the customer’s store credit.',
      });
    }
    // A voucher payment goes back onto its voucher, or (a voucher closed or
    // past its expiry since) to the bill's customer's store credit.
    if (
      paymentMethod === voucher &&
      refundMethod !== voucher &&
      refundMethod !== wallet
    ) {
      throw new BadRequestException({
        code: 'VOUCHER_REFUND_TO_VOUCHER',
        message:
          'This was paid with a gift voucher. Refund it back onto the voucher, or to the customer’s store credit.',
      });
    }
    if (paymentMethod !== voucher && refundMethod === voucher) {
      throw new BadRequestException({
        code: 'VOUCHER_REFUND_TO_VOUCHER',
        message: 'Only a gift voucher payment is refunded onto a voucher.',
      });
    }
    if (
      paymentMethod !== wallet &&
      paymentMethod !== voucher &&
      refundMethod === wallet
    ) {
      throw new BadRequestException({
        code: 'WALLET_REFUND_TO_WALLET',
        message:
          'Only a store credit or gift voucher payment is refunded to store credit. Make a return to the wallet instead.',
      });
    }
  }

  /**
   * AG-02: money paid to the app goes back through the app (the app refunds
   * its customer and pays the restaurant less), so a refund of an
   * `aggregator` payment is method `aggregator`, never cash out of the
   * drawer, a card or a gateway; and only such a payment can be refunded
   * that way.
   */
  static assertRefundMethod(paymentMethod: string, refundMethod: string): void {
    // RX-31: a bill put on account is refunded back onto the account (a
    // credit note that lowers the receivable), never in money: no money came.
    if (
      (paymentMethod === ON_ACCOUNT_TENDER) !==
      (refundMethod === ON_ACCOUNT_TENDER)
    ) {
      throw new BadRequestException({
        code: 'ON_ACCOUNT_REFUND_TO_ACCOUNT',
        message:
          paymentMethod === ON_ACCOUNT_TENDER
            ? "This bill is on the customer's account. Refund it back onto the account."
            : "Only a bill put on the customer's account is refunded onto it.",
      });
    }
    if ((paymentMethod === 'aggregator') !== (refundMethod === 'aggregator')) {
      throw new BadRequestException({
        code: 'AGGREGATOR_PAYMENT_NOT_MANUAL',
        message:
          paymentMethod === 'aggregator'
            ? 'This order was paid to the app. Refund it back to the app.'
            : 'Only an app order is refunded back to the app.',
      });
    }
  }

  /**
   * Validate an order can take `amount` and return its current balance due.
   * Used both as a fast pre-check and, authoritatively, under the row lock.
   */
  /**
   * OFF-03a: how an offline cash payment lands. The cash is in the drawer, so
   * it is always recorded: up to the balance it pays the bill; above it (or
   * on an order already settled or cancelled) the excess is owed back and
   * flagged. App orders still take no till money.
   */
  static offlineCashPayability(
    order: {
      paymentStatus: string;
      status: string;
      balanceDue: unknown;
      orderSource?: string | null;
    },
    amount: number,
  ): {
    balanceDue: number;
    applied: number;
    excess: number;
    touchOrder: boolean;
  } {
    if (order.orderSource === 'aggregator') {
      PaymentService.assertPayable(order, amount);
    }
    if (
      order.status === 'cancelled' ||
      SETTLED_ORDER_STATUSES.includes(order.paymentStatus)
    ) {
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

  private static assertPayable(
    order: {
      paymentStatus: string;
      status: string;
      balanceDue: unknown;
      orderSource?: string | null;
    },
    amount: number,
  ): number {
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
    const balanceDue = Number(order.balanceDue);
    if (amount > balanceDue + 0.001) {
      throw new BadRequestException(
        `Payment amount (${amount}) exceeds balance due (${balanceDue})`,
      );
    }
    return balanceDue;
  }

  private static taxDetailsFor(rawPricing: unknown): TaxDetails {
    const pricing = rawPricing as {
      subtotal: number;
      taxRate: number;
      taxAmount: number;
      total: number;
      taxBreakdown?: {
        regime: string;
        componentTotals: Record<string, number>;
        totalTax: number;
      };
    };
    return {
      subtotal: pricing.subtotal,
      taxRate: pricing.taxRate,
      taxAmount: pricing.taxAmount,
      total: pricing.total,
      ...(pricing.taxBreakdown && {
        taxBreakdown: {
          regime: pricing.taxBreakdown.regime,
          componentTotals: pricing.taxBreakdown.componentTotals,
          totalTax: pricing.taxBreakdown.totalTax,
        },
      }),
    };
  }

  async createSplitPayment(
    businessId: string,
    staffId: string,
    dto: CreateSplitPaymentDto,
    context?: PaymentRequestContext,
  ) {
    // Idempotency pre-check (see createPayment). The unique constraint is
    // carried by the first row of the split; a retry collides there and the
    // whole transaction rolls back, so no partial split is ever duplicated.
    const existingSplitPayment = await this.prisma.payment.findFirst({
      where: {
        businessId,
        idempotencyKey: dto.idempotencyKey,
      },
    });
    if (existingSplitPayment) {
      throw new ConflictException(
        'Duplicate payment: this request has already been processed',
      );
    }

    if (!Array.isArray(dto.payments) || dto.payments.length === 0) {
      throw new BadRequestException('A split payment needs at least one part');
    }
    // Same per-row invariants as a single payment (ORD-18).
    for (const p of dto.payments) {
      PaymentService.assertManualMethod(p.method);
      // RX-31: on account is taken on its own (its limit check needs the
      // customer's lock), never as a part of a split.
      if ((p.method as string) === ON_ACCOUNT_TENDER) {
        throw new BadRequestException({
          code: 'ON_ACCOUNT_TENDER_INVALID',
          message:
            'Put the bill on account as its own payment, then split the rest.',
        });
      }
      // ORD-5: return credit is spent one payment at a time (POST payments).
      if (p.method === RETURN_CREDIT_TENDER) {
        throw new BadRequestException({
          code: 'RETURN_CREDIT_TENDER_INVALID',
          message:
            'Take return credit as its own payment, then split the rest.',
        });
      }
      // RX-48: stored value is spent one payment at a time too.
      if ((p.method as string) === STORE_CREDIT_TENDER) {
        throw new BadRequestException({
          code: 'WALLET_TENDER_INVALID',
          message: 'Take store credit as its own payment, then split the rest.',
        });
      }
      if ((p.method as string) === GIFT_VOUCHER_TENDER) {
        throw new BadRequestException({
          code: 'VOUCHER_TENDER_INVALID',
          message: 'Take the voucher as its own payment, then split the rest.',
        });
      }
      if (p.amount < 0.01) {
        throw new BadRequestException(
          'Each split payment must be at least 0.01',
        );
      }
      if (
        p.method === 'cash' &&
        p.cashReceived !== undefined &&
        p.cashReceived !== null &&
        p.cashReceived < p.amount
      ) {
        throw new BadRequestException(
          'Cash received is less than payment amount',
        );
      }
    }

    const totalPaymentAmount = roundMoney(
      dto.payments.reduce((sum, p) => sum + p.amount, 0),
    );

    // Fast-path validation on a plain read; re-validated under the row lock.
    const preview = await this.prisma.order.findFirst({
      where: { id: dto.orderId, businessId, deletedAt: null },
    });
    if (!preview) {
      throw new NotFoundException('Order not found');
    }
    PaymentService.assertPayable(preview, totalPaymentAmount);
    // QA P0-3: cash portions need an open drawer, as a cash payment does.
    if (dto.payments.some((p) => p.method === 'cash')) {
      await this.assertDrawerReadyForCash(businessId, dto.lateCash, context);
    }

    let outcome: {
      payments: Payment[];
      newBalance: number;
      newPaymentStatus: 'paid' | 'partial';
      drawerRecorded?: boolean;
      lateCashSessionId?: string;
    };
    try {
      outcome = await this.prisma.$transaction(async (tx) => {
        const order = await this.lockAndReadOrder(tx, dto.orderId, businessId);
        const balanceDue = PaymentService.assertPayable(
          order,
          totalPaymentAmount,
        );
        await assertNoArmedGatewayAttempt(tx, businessId, dto.orderId);
        const newBalance = roundMoney(balanceDue - totalPaymentAmount);
        const newPaymentStatus = newBalance <= 0 ? 'paid' : 'partial';
        const taxDetails = PaymentService.taxDetailsFor(order.pricing);

        const createdPayments: Awaited<
          ReturnType<typeof this.prisma.payment.create>
        >[] = [];
        let drawerRecorded: boolean | undefined;
        let lateCashSessionId: string | undefined;
        for (const p of dto.payments) {
          const paymentNumber = generatePaymentNumber();

          let change = 0;
          if (p.method === 'cash' && p.cashReceived) {
            change = p.cashReceived - p.amount;
          }

          const payment = await tx.payment.create({
            data: {
              paymentNumber,
              businessId,
              orderId: dto.orderId,
              orderNumber: order.orderNumber,
              currency: order.currency,
              amount: p.amount,
              method: p.method,
              status: 'completed',
              customerInfo: sealContact(dto.customerInfo, {
                untrusted: true,
              }) as object,
              taxDetails: taxDetails as object,
              // Carry the idempotency key on the first row only; the unique
              // constraint on that row guards the whole split (retries roll back).
              idempotencyKey:
                createdPayments.length === 0 ? dto.idempotencyKey : null,
              processedBy: staffId,
              processedAt: new Date(),
              receipt: {
                receiptNumber: generateReceiptNumber(),
                generatedAt: new Date().toISOString(),
                paymentMethod: p.method,
                amountPaid: p.amount,
                change: change > 0 ? change : undefined,
                transactionReference: p.transactionReference,
                ...(dto.idempotencyKey && {
                  idempotencyKey: dto.idempotencyKey,
                }),
              },
            },
          });
          createdPayments.push(payment);

          // Cash portions reach the drawer, inside this transaction (ORD-18).
          if (p.method === 'cash') {
            const landed = await this.cashIntoDrawer(
              tx,
              businessId,
              {
                id: payment.id,
                type: 'payment',
                amount: p.amount,
                orderId: dto.orderId,
                orderNumber: order.orderNumber,
                paymentId: payment.id,
                description: `Cash (split) payment for order ${order.orderNumber}`,
                split: true,
                performedBy: staffId,
                performedAt: new Date().toISOString(),
              },
              dto.lateCash,
              context,
            );
            drawerRecorded = (drawerRecorded ?? true) && landed.recorded;
            lateCashSessionId ??= landed.lateSessionId;
          }
        }

        const invoiceNumber =
          newPaymentStatus === 'paid'
            ? await this.assignInvoiceNumber(tx, businessId, order)
            : undefined;

        // Add audit trail entry for split payment status change on the order
        const existingAuditTrail =
          (order.auditTrail as unknown as Array<Record<string, unknown>>) || [];
        existingAuditTrail.push({
          action: 'order.payment_received',
          performedBy: staffId,
          performedAt: new Date().toISOString(),
          details: {
            type: 'split',
            paymentCount: createdPayments.length,
            totalAmount: totalPaymentAmount,
            methods: dto.payments.map((p) => p.method),
            newPaymentStatus,
            remainingBalance: newBalance,
            ...(invoiceNumber && { invoiceNumber }),
          },
        });
        const invoiced = invoicedAtStamp(newPaymentStatus, order);
        await tx.order.updateMany({
          where: { id: dto.orderId, businessId },
          data: {
            balanceDue: newBalance,
            paymentStatus: newPaymentStatus,
            auditTrail: existingAuditTrail as unknown as object[],
            ...(invoiceNumber && { invoiceNumber }),
            ...invoiced,
            // OFF-05a: an earlier offline payment dates the supply.
            ...(await supplyTimeStamp(
              tx,
              { id: dto.orderId, businessId },
              invoiced,
            )),
          },
        });
        // The rollup (BE-ANA-10): this bill may have been invoiced now. Same
        // transaction, savepointed: never blocks the payment.
        await markOrderSalesDays(tx, businessId, [dto.orderId]);

        if (newPaymentStatus === 'paid') {
          await supersedePendingSelfReport(tx, businessId, dto.orderId);
          await clearGatewayAttempts(tx, businessId, dto.orderId);
          // QA P2-8: the settling split earns the loyalty points.
          await this.earnOnSettlementTx(tx, businessId, order);
        }

        await tx.auditLog.create({
          data: {
            businessId,
            userId: staffId,
            action: 'payment.split',
            resource: 'payment',
            resourceId: dto.orderId,
            details: {
              orderNumber: order.orderNumber,
              paymentCount: createdPayments.length,
              totalAmount: totalPaymentAmount,
              methods: dto.payments.map((p) => p.method),
            },
            ipAddress: context?.ipAddress,
            userAgent: context?.userAgent,
          },
        });

        return {
          payments: createdPayments,
          newBalance,
          newPaymentStatus,
          drawerRecorded,
          lateCashSessionId,
        };
      });
    } catch (error) {
      if (this.isIdempotencyConflict(error)) {
        throw new ConflictException(
          'Duplicate payment: this request has already been processed',
        );
      }
      throw error;
    }
    this.notifyOrderChanged(businessId, { orderId: dto.orderId }, 'payment');
    const drawerWarning = await this.drawerWarningFor(
      businessId,
      outcome.drawerRecorded,
      'payment',
    );

    return {
      message: 'Split payment processed successfully',
      payments: outcome.payments,
      orderPaymentStatus: outcome.newPaymentStatus,
      remainingBalance: outcome.newBalance,
      ...(outcome.drawerRecorded !== undefined && {
        drawerRecorded: outcome.drawerRecorded,
      }),
      // QA P0-3: a manager's cash part recorded late into the last session.
      ...(outcome.lateCashSessionId && {
        lateCash: { sessionId: outcome.lateCashSessionId },
      }),
      ...(drawerWarning && { drawerWarning }),
    };
  }

  /**
   * A gateway payment that took more than was due carries
   * settlementInfo.refundRequired (see the Razorpay settlement). Refunds count
   * against that excess first; once it is covered the flag clears so the
   * staff "Refund ₹X" badge goes away. Returns {} when there is nothing to do.
   */
  private static settleFlaggedExcess(
    settlementInfo: unknown,
    refundAmount: number,
  ): { settlementInfo?: Prisma.InputJsonObject } {
    const info = (settlementInfo ?? null) as Record<string, unknown> | null;
    if (!info || info.refundRequired !== true) return {};
    const excess = Number(info.excessAmount ?? 0);
    const refunded = roundMoney(
      Number(info.excessRefundedAmount ?? 0) + refundAmount,
    );
    return {
      settlementInfo: {
        ...(info as Prisma.InputJsonObject),
        excessRefundedAmount: Math.min(refunded, excess),
        refundRequired: refunded + 0.001 < excess,
      },
    };
  }

  /** Net money held by these payments: settled rows only, minus refunds. */
  private static netSettled(
    payments: Array<{ status: string; amount: unknown; refunds: unknown }>,
  ): number {
    return netSettled(payments);
  }

  /**
   * The gateway a refund must go back through, or null for a local refund.
   * A Razorpay / Stripe payment that we settled (it carries the gateway's
   * payment id) is refunded through that gateway with the business's own
   * keys — unless staff hand the money back another way: `cash` (out of the
   * drawer) or `other` (already refunded outside the system, e.g. in the
   * gateway dashboard). Manually recorded "razorpay"/"stripe" payments have no
   * gateway id and stay local.
   */
  private static gatewayFor(
    payment: {
      gateway?: string | null;
      gatewayType?: string | null;
      gatewayPaymentId?: string | null;
    },
    refundMethod: string,
  ): GatewayName | null {
    const gateway = payment.gateway ?? payment.gatewayType ?? null;
    if (gateway !== 'razorpay' && gateway !== 'stripe') return null;
    if (!payment.gatewayPaymentId) return null;
    if (refundMethod === 'cash' || refundMethod === 'other') return null;
    // RX-48: credit to the wallet or back onto a voucher never reaches a gateway.
    if (isStoredValueTender(refundMethod)) return null;
    return gateway;
  }

  /**
   * Take the order lock, then the payment lock (same order as every payment
   * writer), and re-read the payment with its order inside the transaction.
   */
  private async lockPaymentForRefund(
    tx: Prisma.TransactionClient,
    businessId: string,
    paymentId: string,
    orderId: string,
  ) {
    // Lock the order: its balance is derived from every payment on it, so a
    // concurrent createPayment / refund on a sibling payment must wait.
    const orderLocked = await lockOrderForPayment(tx, orderId, businessId);
    if (!orderLocked) throw new NotFoundException('Payment not found');

    const lockedRows = await tx.$queryRawUnsafe<Array<{ id: string }>>(
      `SELECT "id" FROM "payments" WHERE "id" = $1 AND "business_id" = $2 AND "deleted_at" IS NULL FOR UPDATE`,
      paymentId,
      businessId,
    );
    if (!lockedRows || lockedRows.length === 0) {
      throw new NotFoundException('Payment not found');
    }

    const payment = await tx.payment.findFirst({
      where: { id: paymentId, businessId, deletedAt: null },
      include: { order: true },
    });
    if (!payment || payment.orderId !== orderId) {
      throw new NotFoundException('Payment not found');
    }
    // RX-31: a refund onto the account changes what the bill owes: it waits
    // for (and holds off) the customer's receipts, so an allocation never
    // reads a stale outstanding.
    if (payment.method === ON_ACCOUNT_TENDER && payment.order.customerId) {
      await lockCustomerForCredit(tx, businessId, payment.order.customerId);
    }
    return payment;
  }

  /** Validate a refund of `amount` against what the payment still holds. */
  private static assertRefundable(
    payment: { status: string; amount: unknown; refunds: unknown },
    pendingAmount: number,
    amount: number,
  ): void {
    if (payment.status === 'refunded') {
      throw new BadRequestException('Payment is already fully refunded');
    }
    // Only money we actually hold can be refunded — never a pending
    // self-report, a failed attempt or a cancelled row.
    if (
      !(SETTLED_PAYMENT_STATUSES as readonly string[]).includes(payment.status)
    ) {
      throw new BadRequestException(
        `Cannot refund a payment with status "${payment.status}"`,
      );
    }
    const refunded = ((payment.refunds as unknown as RefundEntry[]) || [])
      .map((r) => r.amount)
      .reduce((sum, a) => sum + a, 0);
    const refundable = roundMoney(
      Math.max(0, Number(payment.amount) - refunded - pendingAmount),
    );
    if (amount > refundable + 0.001) {
      // ORD-4 / R13: the one way a refund request fails on its amount. The
      // status and message stay what the refund dialog already handles.
      throw new BadRequestException({
        code: 'REFUND_EXCEEDS_REFUNDABLE',
        message: `Refund amount (${amount}) exceeds refundable amount (${refundable})`,
        details: { requested: amount, refundable },
      });
    }
  }

  /**
   * ORD-4 (foundations plan §4, R13): the refund body's `amount` is a request,
   * not a fact. The server keeps the old body but re-derives the amount it
   * records: rounded to the paisa here, then checked under the order and
   * payment locks against what the payment still holds (`assertRefundable`:
   * amount − refunds − pending gateway refunds); only an over-refund fails.
   * The credit-note part is the server's too (`applyRefund`).
   */
  static normaliseRefundAmount(amount: unknown): number {
    const value = roundMoney(Number(amount));
    if (!Number.isFinite(value) || value < 0.01) {
      throw new BadRequestException('A refund must be at least 0.01.');
    }
    return value;
  }

  private static async pendingRefundTotal(
    tx: Prisma.TransactionClient,
    businessId: string,
    paymentId: string,
  ): Promise<number> {
    const pending = await tx.refund.findMany({
      where: { paymentId, businessId, status: 'pending' },
      select: { amount: true },
    });
    return roundMoney(pending.reduce((s, r) => s + Number(r.amount), 0));
  }

  /**
   * Record a refund that has happened (local, or confirmed by the gateway) on
   * the payment, then re-derive the order. Inside the caller's transaction,
   * after lockPaymentForRefund.
   *
   * A refund never re-opens the order's balance (product rule). The part of a
   * refund that returns an order-level overpayment (the total dropped below
   * what was paid) is tagged `overpaymentAmount`, so the order stays exactly
   * settled; the rest makes it `partially_refunded` / `refunded`.
   */
  private async applyRefund(
    tx: Prisma.TransactionClient,
    businessId: string,
    payment: Payment & {
      order: {
        id: string;
        businessId: string;
        pricing: unknown;
        invoiceNumber?: string | null;
      };
    },
    entry: RefundEntry,
    staffId: string,
    context?: { ipAddress?: string; userAgent?: string },
    auditDetails?: Record<string, unknown>,
    /**
     * ORD-4: a line return's refund. Its whole amount is the returned goods'
     * value (computed from the stored pricing), so it is all credit note:
     * no overpayment or gateway-surplus part, and the surplus flag is left
     * alone.
     */
    opts: {
      asReturn?: boolean;
      /**
       * QA-F1 (RCP-5): the value this refund's credit note covers, when it
       * isn't the refund's own amount. A return refunded over several
       * payments issues ONE credit note for the whole return: its first
       * refund carries the return's value, the others 0 (no note, no number).
       */
      creditNoteBase?: number;
    } = {},
  ) {
    const order = payment.order;
    const orderPayments = await loadOrderPayments(tx, order);
    const invoiceTotal = Number(
      (order.pricing as { total?: unknown } | null)?.total ?? 0,
    );
    const before = deriveOrderPaymentState(invoiceTotal, orderPayments);
    const overpaymentAmount = opts.asReturn
      ? 0
      : overpaymentPortionOfRefund(payment, entry.amount, before.excess);
    // The credit note (GST) is the part that reverses invoiced value: not the
    // gateway surplus (never applied) nor an order-level overpayment (the
    // invoice total already went down when the items were removed).
    const surplus = Math.max(
      0,
      Number(
        (payment.settlementInfo as Record<string, unknown> | null)
          ?.excessAmount ?? 0,
      ),
    );
    const refundedBefore = ((payment.refunds as unknown as RefundEntry[]) || [])
      .map((r) => r.amount)
      .reduce((a, b) => a + b, 0);
    const surplusPortion = opts.asReturn
      ? 0
      : Math.min(entry.amount, Math.max(0, surplus - refundedBefore));
    // ORD-4: never credit more than the invoice has left to credit (its total
    // less every credit note already issued on the order), whatever the
    // refund's amount.
    const creditedBefore = orderPayments.reduce(
      (sum, p) =>
        sum +
        ((p.refunds as unknown as RefundEntry[]) || []).reduce(
          (s, r) => s + Number(r.creditNoteAmount ?? r.amount ?? 0),
          0,
        ),
      0,
    );
    const creditNoteBase = opts.creditNoteBase ?? entry.amount;
    const creditNoteAmount = roundMoney(
      Math.min(
        Math.max(0, creditNoteBase - surplusPortion - overpaymentAmount),
        Math.max(0, invoiceTotal - creditedBefore),
      ),
    );
    // CGST Rule 53: the credit note's own number, from the note series of the
    // FY the refund falls in, issued here so it commits (or rolls back) with
    // the refund. Only for an invoiced order and a refund with a credit-note
    // value; this runs once per refund (local create, or the gateway row's
    // single pending → completed flip), so a replay never issues another.
    const creditNote = await assignCreditNoteNumberInTx(tx, businessId, {
      invoiceNumber: order.invoiceNumber,
      creditNoteAmount,
      at: new Date(entry.refundedAt),
    });
    const refundEntry: RefundEntry = {
      ...entry,
      ...(overpaymentAmount > 0 && { overpaymentAmount }),
      creditNoteAmount,
      ...(creditNote && { creditNoteNumber: creditNote.number }),
    };

    const existingRefunds = (payment.refunds as unknown as RefundEntry[]) || [];
    const newTotalRefunded = roundMoney(
      existingRefunds.reduce((sum, r) => sum + r.amount, 0) + entry.amount,
    );
    const newStatus =
      newTotalRefunded + 0.001 >= Number(payment.amount)
        ? 'refunded'
        : 'partially_refunded';

    const updated = await tx.payment.update({
      where: { id: payment.id },
      data: {
        status: newStatus,
        refunds: [...existingRefunds, refundEntry] as object[],
        ...(opts.asReturn
          ? {}
          : PaymentService.settleFlaggedExcess(
              payment.settlementInfo,
              entry.amount,
            )),
      },
    });

    const state = await recomputeOrderPaymentState(tx, order);

    await tx.auditLog.create({
      data: {
        businessId,
        userId: staffId,
        action: 'payment.refund',
        resource: 'payment',
        resourceId: payment.id,
        details: {
          paymentNumber: payment.paymentNumber,
          refundAmount: entry.amount,
          reason: entry.reason,
          refundMethod: entry.method,
          orderPaymentStatus: state.paymentStatus,
          ...(overpaymentAmount > 0 && { overpaymentAmount }),
          ...(creditNote && {
            creditNoteNumber: creditNote.number,
            invoiceNumber: order.invoiceNumber,
          }),
          ...auditDetails,
        },
        ipAddress: context?.ipAddress,
        userAgent: context?.userAgent,
      },
    });

    return { updated, state, creditNoteAmount, creditNote };
  }

  /**
   * Refund a payment.
   *
   * Local refunds (cash, other, and payments that never went through a
   * gateway) are recorded in one transaction under the order and payment
   * locks; a cash refund leaves the drawer in the same transaction.
   *
   * Razorpay / Stripe payments are refunded through the gateway (ORD-05):
   *   1. reserve — a `pending` Refund row with a deterministic idempotency key
   *      (`refund:<paymentId>:<attempt>`) is committed under the locks;
   *   2. the gateway is called outside any transaction with that key (Stripe
   *      Idempotency-Key; Razorpay `notes.refund_key`, looked up first);
   *   3. finalise — the row becomes `completed` with the gateway refund id and
   *      the refund is applied to the payment and order.
   * A definitive gateway refusal marks the row `failed`, applies nothing and
   * returns 422 GATEWAY_REFUND_FAILED. An unknown outcome (timeout, 5xx)
   * leaves the row `pending` and returns 503 GATEWAY_REFUND_PENDING; the next
   * refund request on that payment finishes it with the same key instead of
   * refunding twice — which also covers a crash between steps 2 and 3.
   */
  async processRefund(
    businessId: string,
    paymentId: string,
    staffId: string,
    body: ProcessRefundDto,
    context?: { ipAddress?: string; userAgent?: string },
  ) {
    // ORD-4 / R13: the old body still works, but the amount recorded is the
    // server's (rounded here, checked against the refundable balance under
    // the locks below).
    const dto: ProcessRefundDto = {
      ...body,
      amount: PaymentService.normaliseRefundAmount(body.amount),
    };
    // orderId never changes, so it is safe to read before the transaction; we
    // need it to take the ORDER lock first (same lock order as every payment
    // writer: order, then payment).
    const target = await this.prisma.payment.findFirst({
      where: { id: paymentId, businessId, deletedAt: null },
      select: {
        orderId: true,
        method: true,
        gateway: true,
        gatewayType: true,
        gatewayPaymentId: true,
        verification: true,
      },
    });
    if (!target) throw new NotFoundException('Payment not found');
    // OFF-06: a UPI payment marked not received took no money to give back.
    if (target.verification === 'disputed') {
      throw new ConflictException({
        code: 'REFUND_NOT_ALLOWED',
        message:
          'This UPI payment was marked not received, so there is nothing to refund.',
      });
    }
    PaymentService.assertRefundMethod(target.method, dto.refundMethod);
    // ORD-5: return credit is never turned into money. A `return_credit`
    // payment is refunded only back onto its credit (method `return_credit`,
    // restored in the transaction below), and only such a payment can be.
    if (
      (target.method === RETURN_CREDIT_TENDER) !==
      ((dto.refundMethod as string) === RETURN_CREDIT_TENDER)
    ) {
      throw PaymentService.creditRefundAsCredit();
    }
    // RX-48: store credit and vouchers go back where they came from.
    PaymentService.assertStoredValueRefund(target.method, dto.refundMethod);
    // QA P2-13: card / UPI money handed back in cash leaves the drawer for a
    // sale that never put cash in it. Allowed (refunds are MANAGER+), with a
    // reason on record, and the response warns.
    const cashForNonCash = PaymentService.isCashRefundOfNonCash(
      target.method,
      dto.refundMethod,
    );
    if (cashForNonCash && !dto.reason?.trim()) {
      throw new BadRequestException({
        code: 'REFUND_CASH_REASON_REQUIRED',
        message:
          'This payment was not made in cash. Give a reason to refund it in cash.',
        details: { paidBy: target.method },
      });
    }

    // Idempotent retry (BE-ORD-06): a request whose key already recorded a
    // refund gets that refund back, never a second one.
    const clientKey = {
      key: dto.idempotencyKey,
      hash: refundFingerprint(paymentId, dto),
    };
    const prior = await this.findRefundByClientKey(businessId, clientKey.key);
    if (prior) {
      return this.replayRefund(
        businessId,
        prior,
        paymentId,
        clientKey.hash,
        staffId,
        context,
      );
    }

    const gateway = PaymentService.gatewayFor(target, dto.refundMethod);
    if (gateway) {
      return this.processGatewayRefund(
        businessId,
        paymentId,
        target.orderId,
        gateway,
        staffId,
        dto,
        context,
        clientKey,
      );
    }

    let outcome: Awaited<ReturnType<PaymentService['applyRefund']>> & {
      drawerRecorded?: boolean;
      stockStates?: CatalogStockStateChange[];
    };
    try {
      outcome = await this.prisma.$transaction(async (tx) => {
        const payment = await this.lockPaymentForRefund(
          tx,
          businessId,
          paymentId,
          target.orderId,
        );
        // D4 / BE-FIN-09: while a gateway refund on this payment is pending
        // (its outcome unknown), no other refund may be made on it, cash
        // included: if the gateway does complete, the customer would be
        // refunded twice.
        const pendingRefunds = await tx.refund.count({
          where: { paymentId, businessId, status: 'pending' },
        });
        if (pendingRefunds > 0) {
          throw new ConflictException({
            code: 'REFUND_IN_PROGRESS',
            message:
              "A gateway refund on this payment is still pending. Don't refund it another way; check again once it completes or fails.",
          });
        }
        PaymentService.assertRefundable(payment, 0, dto.amount);

        const entry: RefundEntry = {
          id: randomUUID(),
          amount: dto.amount,
          reason: dto.reason,
          refundedBy: staffId,
          refundedAt: new Date().toISOString(),
          method: dto.refundMethod,
        };
        const applied = await this.applyRefund(
          tx,
          businessId,
          payment,
          entry,
          staffId,
          context,
          // QA P2-13: on record when card / UPI money went back in cash.
          cashForNonCash ? { cashForNonCash: { paidBy: target.method } } : {},
        );
        await tx.refund.create({
          data: {
            id: entry.id,
            paymentId,
            businessId,
            amount: dto.amount,
            reason: dto.reason ?? '',
            method: dto.refundMethod,
            refundedBy: staffId,
            status: 'completed',
            // The credit note's date: the same instant its FY was read from.
            refundedAt: new Date(entry.refundedAt),
            creditNoteAmount: applied.creditNoteAmount,
            ...(applied.creditNote && {
              creditNoteNumber: applied.creditNote.number,
              creditNoteFinancialYear: applied.creditNote.financialYear,
            }),
            clientKey: clientKey.key,
            clientKeyHash: clientKey.hash,
            ...(dto.restock?.length && {
              restock: dto.restock.map((r) => ({
                orderLineId: r.orderLineId,
                qty: r.qty,
              })) as object[],
            }),
          },
        });
        // ORD-5: back onto the credit it was spent from, same transaction.
        if (payment.method === RETURN_CREDIT_TENDER) {
          await restoreReturnCreditTx(tx, {
            businessId,
            paymentId,
            amount: dto.amount,
          });
        }
        // RX-48: back onto the wallet or voucher it was spent from.
        if ((payment.method as string) === STORE_CREDIT_TENDER) {
          await restoreWalletTx(tx, {
            businessId,
            paymentId,
            refundId: entry.id,
            orderId: payment.orderId,
            amount: dto.amount,
            staffId,
          });
        } else if (
          (payment.method as string) === GIFT_VOUCHER_TENDER &&
          (dto.refundMethod as string) === STORE_CREDIT_TENDER
        ) {
          // The voucher can't take it back (closed or expired): the bill's
          // customer's store credit does.
          await creditRefundToWalletTx(tx, {
            businessId,
            customerId: payment.order.customerId,
            paymentId,
            refundId: entry.id,
            orderId: payment.orderId,
            amount: dto.amount,
            currency: payment.order.currency,
            staffId,
          });
        } else if ((payment.method as string) === GIFT_VOUCHER_TENDER) {
          await restoreVoucherTx(tx, {
            businessId,
            paymentId,
            refundId: entry.id,
            orderId: payment.orderId,
            amount: dto.amount,
            staffId,
          });
        }
        // Return to stock in the same transaction (BE-INV-19).
        const stockStates = await this.postRestock(tx, businessId, {
          orderId: payment.orderId,
          orderNumber: payment.orderNumber,
          refundId: entry.id,
          requests: dto.restock ?? [],
          performedById: staffId,
        });
        // Points and coupon, same transaction (BE-CUS-21).
        await this.settleRefundPromotionsTx(
          tx,
          businessId,
          payment.order,
          applied.state.paymentStatus,
        );

        // Money handed back in cash leaves the drawer — keyed on how it was
        // refunded, not how it was paid (ORD-21) — in the same transaction.
        // BE-FIN-24: say when there was no drawer to take it from.
        let drawerRecorded: boolean | undefined;
        if (dto.refundMethod === 'cash') {
          drawerRecorded = await this.cashDrawerService.recordTransaction(
            businessId,
            {
              id: entry.id,
              type: 'refund',
              amount: Number(dto.amount),
              orderId: payment.orderId,
              orderNumber: payment.orderNumber,
              paymentId: payment.id,
              description: `Cash refund for order ${payment.orderNumber}`,
              performedBy: staffId,
              performedAt: new Date().toISOString(),
            },
            tx,
          );
        }
        return { ...applied, drawerRecorded, stockStates };
      });
    } catch (error) {
      // A concurrent send of the same key committed first (it held the order
      // and payment locks); this one's refund, balance change and drawer entry
      // rolled back. Return the winner's.
      if (isUniqueViolation(error)) {
        const raced = await this.findRefundByClientKey(
          businessId,
          clientKey.key,
        );
        if (raced) {
          return this.replayRefund(
            businessId,
            raced,
            paymentId,
            clientKey.hash,
            staffId,
            context,
          );
        }
      }
      throw error;
    }
    this.notifyOrderChanged(businessId, { orderId: target.orderId }, 'refund');
    if (outcome.stockStates?.length) {
      this.restock?.emit(businessId, outcome.stockStates);
    }

    const drawerWarning = await this.drawerWarningFor(
      businessId,
      outcome.drawerRecorded,
      'refund',
    );

    return {
      message: 'Refund processed successfully',
      payment: outcome.updated,
      refundAmount: dto.amount,
      orderPaymentStatus: outcome.state.paymentStatus,
      balanceDue: outcome.state.balanceDue,
      ...(outcome.drawerRecorded !== undefined && {
        drawerRecorded: outcome.drawerRecorded,
      }),
      ...(drawerWarning && { drawerWarning }),
      ...(cashForNonCash && {
        refundWarning: PaymentService.cashForNonCashWarning(target.method),
      }),
    };
  }

  // ── ORD-4: line returns (the RETURN_REFUNDS port) ──────────────────────

  /**
   * A return refund's credit-note taxable value and tax: the returned lines'
   * own, scaled by credit-note value ÷ refund amount when the invoice had
   * less left to credit (the tax rounded first, the taxable value the rest,
   * so they always add up to the note's value).
   */
  static creditNoteSplit(
    creditNoteAmount: number,
    amount: number,
    taxable: number,
    tax: number,
  ): { creditNoteTaxable: number; creditNoteTax: number } {
    if (!(amount > 0) || creditNoteAmount + 0.001 >= amount) {
      return { creditNoteTaxable: taxable, creditNoteTax: tax };
    }
    const creditNoteTax = roundMoney((tax * creditNoteAmount) / amount);
    return {
      creditNoteTaxable: roundMoney(creditNoteAmount - creditNoteTax),
      creditNoteTax,
    };
  }

  /**
   * Give back a return's server-computed value: spread over the order's
   * payments largest holding first, one completed refund per payment touched,
   * and ONE GST credit note for the whole return on the first of them (QA-F1
   * RCP-5; `applyRefund`, the note series of the
   * FY the return falls in); cash refunds leave the drawer; the returned
   * lines' stock goes back (sourced by the return, so it never posts twice);
   * loyalty and coupons settle once. All in `tx`, under the caller's order
   * lock. Gateway payments can't be refunded here (the gateway call can't run
   * inside the transaction): 422 `RETURN_GATEWAY_REFUND_UNSUPPORTED`, unless
   * the money goes back in cash or another way.
   */
  async refundReturnTx(
    tx: Prisma.TransactionClient,
    req: ReturnRefundRequest,
  ): Promise<ReturnRefundOutcome> {
    const { businessId, orderId, order } = req;
    // Each payment is refunded at most once per return, so the rows read
    // here stay current for the whole loop (the order lock keeps every other
    // writer out); the order is the caller's locked read.
    const payments = (
      await tx.payment.findMany({
        where: { orderId, businessId, deletedAt: null },
        orderBy: { id: 'asc' },
      })
    ).map((p) => ({ ...p, order }));
    const pending = await tx.refund.count({
      where: {
        businessId,
        status: 'pending',
        paymentId: { in: payments.map((p) => p.id) },
      },
    });
    if (pending > 0) throw PaymentService.refundInProgress();

    const held = payments.map((p) => ({
      id: p.id,
      held: paymentBreakdown(p).held,
    }));
    // Back to the original tenders: payments refundable in this transaction
    // first, so an online gateway payment is only reached (and refused) when
    // the others can't cover the return.
    const viaGateway = new Set(
      payments
        .filter((p) => PaymentService.gatewayFor(p, p.method))
        .map((p) => p.id),
    );
    // ORD-5: a payment made with return credit can only give credit back.
    // Back in cash or another way, money payments go first, so credit is
    // only reached (and refused) when they can't cover the return.
    // RX-48: so is stored value (wallet, voucher).
    const creditPaid = new Set(
      payments
        .filter(
          (p) =>
            p.method === RETURN_CREDIT_TENDER || isStoredValueTender(p.method),
        )
        .map((p) => p.id),
    );
    // RX-31: what was put on the customer's account goes back first (the
    // receivable goes down before any money leaves the drawer), under the
    // customer's lock (after the order's, as the payment path takes it).
    const onAccountPaid = new Set(
      payments.filter((p) => p.method === ON_ACCOUNT_TENDER).map((p) => p.id),
    );
    let fromAccount = 0;
    let accountAllocation: Array<{ paymentId: string; amount: number }> | null =
      [];
    if (onAccountPaid.size > 0) {
      const o = await tx.order.findFirst({
        where: { id: orderId, businessId },
        select: { customerId: true },
      });
      if (o?.customerId) {
        await lockCustomerForCredit(tx, businessId, o.customerId);
      }
      const accountHeld = held.filter((p) => onAccountPaid.has(p.id));
      fromAccount = roundMoney(
        Math.min(
          req.amount,
          accountHeld.reduce((s, p) => s + Math.max(0, p.held), 0),
        ),
      );
      accountAllocation =
        fromAccount > 0 ? allocateReturnRefund(fromAccount, accountHeld) : [];
    }
    const restAmount = roundMoney(req.amount - fromAccount);
    const others = held.filter((p) => !onAccountPaid.has(p.id));
    const restAllocation =
      restAmount <= 0.004
        ? []
        : req.refundMethod === 'original'
          ? allocateReturnRefundPreferring(
              restAmount,
              others.filter((p) => !viaGateway.has(p.id)),
              others.filter((p) => viaGateway.has(p.id)),
            )
          : req.refundMethod === EXCHANGE_CREDIT_METHOD ||
              (req.refundMethod as string) === STORE_CREDIT_TENDER
            ? allocateReturnRefund(restAmount, others)
            : allocateReturnRefundPreferring(
                restAmount,
                others.filter((p) => !creditPaid.has(p.id)),
                others.filter((p) => creditPaid.has(p.id)),
              );
    const allocation =
      accountAllocation && restAllocation
        ? [...accountAllocation, ...restAllocation]
        : null;
    if (!allocation) {
      throw new ConflictException({
        code: 'RETURN_EXCEEDS_REFUNDABLE',
        message:
          'This return is worth more than the payments on the bill still hold, because part of it was refunded already.',
        details: {
          value: req.amount,
          refundable: roundMoney(held.reduce((s, p) => s + p.held, 0)),
        },
      });
    }

    const byId = new Map(payments.map((p) => [p.id, p]));
    const plan = allocation.map((a) => {
      const payment = byId.get(a.paymentId)!;
      const method = PaymentService.returnRefundMethodFor(
        payment.method,
        req.refundMethod,
      );
      PaymentService.assertRefundMethod(payment.method, method);
      if (
        method !== EXCHANGE_CREDIT_METHOD &&
        PaymentService.gatewayFor(payment, method)
      ) {
        throw new UnprocessableEntityException({
          code: 'RETURN_GATEWAY_REFUND_UNSUPPORTED',
          message:
            'Part of this bill was paid online. Give that money back in cash, or refund that payment on its own.',
          details: { paymentId: payment.id, paidBy: payment.method },
        });
      }
      return {
        payment,
        amount: a.amount,
        method,
        cashForNonCash: PaymentService.isCashRefundOfNonCash(
          payment.method,
          method,
        ),
      };
    });
    const cashForNonCash = plan.some((p) => p.cashForNonCash);
    if (cashForNonCash && !req.reason?.trim()) {
      throw new BadRequestException({
        code: 'REFUND_CASH_REASON_REQUIRED',
        message:
          'Part of this bill was not paid in cash. Give a reason to refund it in cash.',
        details: {
          paidBy: plan.find((p) => p.cashForNonCash)!.payment.method,
        },
      });
    }

    const refunds: ReturnRefundRecord[] = [];
    let drawerRecorded: boolean | undefined;
    let orderPaymentStatus = order.paymentStatus;
    let creditAmount = 0;
    // RX-48: Σ money payments settled to the bill's customer's wallet.
    let walletAmount = 0;
    if (
      (req.refundMethod as string) === STORE_CREDIT_TENDER &&
      plan.some((p) => (p.payment.method as string) !== STORE_CREDIT_TENDER)
    ) {
      // A return to the wallet needs the bill's customer (checked before any
      // refund is written; the credit below checks again).
      const o = await tx.order.findFirst({
        where: { id: orderId, businessId },
        select: { customerId: true },
      });
      if (!o?.customerId) throw walletCustomerRequired();
    }
    await this.preLockReturnStoredValueTx(tx, businessId, orderId, plan);
    // QA-F1 (RCP-5, CGST s.34 / Rule 53): one return is one GST credit note,
    // however many payments it is refunded over. The first refund carries
    // the note (the whole return's value, taxable value and tax, and the one
    // number from the series); the others only settle money (credit-note
    // value 0, no number). Each refund still goes back to its own tender.
    // The ledger books the note on the first refund and the other refunds
    // against Debtors, so every voucher balances and the series stays
    // gapless (one number per return).
    for (const [i, step] of plan.entries()) {
      const payment = step.payment;
      const carriesNote = i === 0;
      const entry: RefundEntry = {
        id: randomUUID(),
        amount: step.amount,
        reason: req.reason,
        refundedBy: req.staffId,
        refundedAt: new Date().toISOString(),
        method: step.method as PaymentMethod,
      };
      const applied = await this.applyRefund(
        tx,
        businessId,
        payment,
        entry,
        req.staffId,
        req.context,
        {
          salesReturnId: req.returnId,
          ...(step.cashForNonCash && {
            cashForNonCash: { paidBy: payment.method },
          }),
        },
        { asReturn: true, creditNoteBase: carriesNote ? req.amount : 0 },
      );
      await tx.refund.create({
        data: {
          id: entry.id,
          paymentId: payment.id,
          businessId,
          amount: step.amount,
          reason: req.reason ?? '',
          method: step.method,
          refundedBy: req.staffId,
          status: 'completed',
          refundedAt: new Date(entry.refundedAt),
          creditNoteAmount: applied.creditNoteAmount,
          // The note's own taxable value and tax: the returned lines', scaled
          // down only if the invoice had less left to credit; 0 on a refund
          // that carries no note.
          ...PaymentService.creditNoteSplit(
            applied.creditNoteAmount,
            req.amount,
            carriesNote ? req.taxable : 0,
            carriesNote ? req.tax : 0,
          ),
          ...(applied.creditNote && {
            creditNoteNumber: applied.creditNote.number,
            creditNoteFinancialYear: applied.creditNote.financialYear,
          }),
        },
      });
      if (step.method === 'cash') {
        const recorded = await this.cashDrawerService.recordTransaction(
          businessId,
          {
            id: entry.id,
            type: 'refund',
            amount: step.amount,
            orderId,
            orderNumber: payment.orderNumber,
            paymentId: payment.id,
            description: `Cash refund for return on order ${payment.orderNumber}`,
            performedBy: req.staffId,
            performedAt: entry.refundedAt,
          },
          tx,
        );
        drawerRecorded = (drawerRecorded ?? true) && recorded;
      }
      if (step.method === EXCHANGE_CREDIT_METHOD) {
        creditAmount = roundMoney(creditAmount + step.amount);
      }
      // RX-48: a wallet payment goes back to the wallet it came from, a
      // voucher payment onto its voucher; any other payment settled to the
      // wallet is added up and credited to the bill's customer below.
      if ((step.method as string) === STORE_CREDIT_TENDER) {
        if ((payment.method as string) === STORE_CREDIT_TENDER) {
          await restoreWalletTx(tx, {
            businessId,
            paymentId: payment.id,
            refundId: entry.id,
            orderId,
            amount: step.amount,
            staffId: req.staffId,
          });
        } else {
          walletAmount = roundMoney(walletAmount + step.amount);
        }
      } else if ((step.method as string) === GIFT_VOUCHER_TENDER) {
        await restoreVoucherTx(tx, {
          businessId,
          paymentId: payment.id,
          refundId: entry.id,
          orderId,
          amount: step.amount,
          staffId: req.staffId,
        });
      }
      orderPaymentStatus = applied.state.paymentStatus;
      refunds.push({
        refundId: entry.id,
        paymentId: payment.id,
        amount: step.amount,
        method: step.method,
        creditNoteNumber: applied.creditNote?.number ?? null,
        creditNoteFinancialYear: applied.creditNote?.financialYear ?? null,
      });
    }

    // RX-48: the part settled to the wallet, credited to the bill's customer
    // as one statement line naming the return.
    let walletBalanceAfter: number | undefined;
    if (walletAmount > 0.004) {
      const o = await tx.order.findFirst({
        where: { id: orderId, businessId },
        select: { customerId: true, currency: true },
      });
      const credited = await creditReturnToWalletTx(tx, {
        businessId,
        customerId: o?.customerId ?? null,
        returnId: req.returnId,
        orderId,
        amount: walletAmount,
        currency: o?.currency ?? '',
        staffId: req.staffId,
      });
      walletBalanceAfter = credited.balanceAfter;
    }

    // Back on the shelf, keyed by the return: lines with no stock item, or
    // with stock an earlier refund already put back, are skipped and audited
    // (the return itself stands: damaged goods are returned too).
    const stockStates = await this.postRestock(tx, businessId, {
      orderId,
      orderNumber: order.orderNumber,
      refundId: req.returnId,
      requests: req.restock,
      performedById: req.staffId,
      lenient: true,
    });
    await this.settleRefundPromotionsTx(
      tx,
      businessId,
      order,
      orderPaymentStatus,
    );
    return {
      refunds,
      orderPaymentStatus,
      ...(drawerRecorded !== undefined && { drawerRecorded }),
      cashForNonCash:
        plan.find((p) => p.cashForNonCash)?.payment.method ?? null,
      stockStates,
      creditAmount,
      walletAmount: roundMoney(
        plan
          .filter((p) => (p.method as string) === STORE_CREDIT_TENDER)
          .reduce((s, p) => s + p.amount, 0),
      ),
      ...(walletBalanceAfter !== undefined && { walletBalanceAfter }),
    };
  }

  /**
   * RX-48: a return's wallet and voucher locks, taken before its first
   * refund (a cash refund locks the drawer; a top-up or a voucher sale
   * locks the wallet or voucher, then the drawer), in a fixed order.
   */
  private async preLockReturnStoredValueTx(
    tx: Prisma.TransactionClient,
    businessId: string,
    orderId: string,
    plan: ReadonlyArray<{
      method: string;
      payment: { id: string; method: string };
    }>,
  ): Promise<void> {
    const walletSteps = plan.filter((p) => p.method === STORE_CREDIT_TENDER);
    const voucherSteps = plan.filter((p) => p.method === GIFT_VOUCHER_TENDER);
    if (!walletSteps.length && !voucherSteps.length) return;
    const paymentIds = [...walletSteps, ...voucherSteps]
      .filter((p) => isStoredValueTender(p.payment.method))
      .map((p) => p.payment.id);
    // customer id → open the wallet (a new credit lands there) in this currency.
    const customers = new Map<string, string | null>();
    if (walletSteps.some((p) => p.payment.method !== STORE_CREDIT_TENDER)) {
      const o = await tx.order.findFirst({
        where: { id: orderId, businessId },
        select: { customerId: true, currency: true },
      });
      if (o?.customerId) {
        customers.set(
          await walletOwnerOf(tx, businessId, o.customerId),
          o.currency,
        );
      }
    }
    const vouchers = new Set<string>();
    if (paymentIds.length) {
      const walletSpends = await tx.walletEntry.findMany({
        where: { businessId, paymentId: { in: paymentIds }, kind: 'spend' },
        select: { customerId: true, currency: true },
      });
      const voucherSpends = await tx.giftVoucherEntry.findMany({
        where: { businessId, paymentId: { in: paymentIds }, kind: 'redeem' },
        select: { voucherId: true },
      });
      for (const w of walletSpends) {
        // A refund lands on the customer a merged spender was merged into.
        const owner = await walletOwnerOf(tx, businessId, w.customerId);
        if (!customers.has(owner)) customers.set(owner, w.currency);
      }
      for (const v of voucherSpends) vouchers.add(v.voucherId);
    }
    for (const customerId of [...customers.keys()].sort()) {
      const openIn = customers.get(customerId);
      await lockWallet(tx, {
        businessId,
        customerId,
        currency: openIn ?? '',
        open: !!openIn,
      });
    }
    for (const id of [...vouchers].sort()) {
      await lockVoucher(tx, businessId, { id });
    }
  }

  /**
   * ORD-5: the refund method one payment of a return takes. `original` gives
   * a payment back its own method, except that return credit comes back as
   * return credit (`exchange_credit`); `exchange_credit` is credit for every
   * payment. Credit can never be turned into money: a `return_credit`
   * payment refunded in cash or another way is 422
   * `RETURN_CREDIT_REFUND_AS_CREDIT`.
   */
  static returnRefundMethodFor(
    paymentMethod: string,
    refundMethod: string,
  ): string {
    // RX-31: what was put on account goes back onto the account, whatever
    // the return asked for (no money came in for it).
    if (paymentMethod === ON_ACCOUNT_TENDER) return ON_ACCOUNT_TENDER;
    // RX-48: store credit always goes back to the wallet it came from; a
    // return settled to the wallet credits every other payment there too.
    if (paymentMethod === STORE_CREDIT_TENDER) return STORE_CREDIT_TENDER;
    if (refundMethod === STORE_CREDIT_TENDER) return STORE_CREDIT_TENDER;
    if (refundMethod === EXCHANGE_CREDIT_METHOD) return EXCHANGE_CREDIT_METHOD;
    // RX-48: a voucher payment goes back onto its voucher (`original`), or as
    // credit (above); never as money.
    if (paymentMethod === GIFT_VOUCHER_TENDER) {
      if (refundMethod === 'original') return GIFT_VOUCHER_TENDER;
      throw new BadRequestException({
        code: 'VOUCHER_REFUND_TO_VOUCHER',
        message:
          'Part of this bill was paid with a gift voucher. Give it back to the voucher (original payment), to the customer’s store credit, or as exchange credit.',
      });
    }
    if (paymentMethod === RETURN_CREDIT_TENDER) {
      if (refundMethod === 'original') return EXCHANGE_CREDIT_METHOD;
      throw PaymentService.creditRefundAsCredit();
    }
    return refundMethod === 'original' ? paymentMethod : refundMethod;
  }

  /** ORD-5: return credit goes back as credit, never as money. */
  static creditRefundAsCredit(): UnprocessableEntityException {
    return new UnprocessableEntityException({
      code: 'RETURN_CREDIT_REFUND_AS_CREDIT',
      message:
        'Part of this bill was paid with return credit. Give it back as return credit (a return to the original payment or as exchange credit, or a refund of that payment back onto its credit).',
    });
  }

  /** After a return committed: order screens, stock, the drawer warning. */
  async afterReturn(
    businessId: string,
    orderId: string,
    outcome: ReturnRefundOutcome,
  ): Promise<DrawerWarning | undefined> {
    this.notifyOrderChanged(businessId, { orderId }, 'refund');
    if (outcome.stockStates.length) {
      this.restock?.emit(businessId, outcome.stockStates);
    }
    return this.drawerWarningFor(businessId, outcome.drawerRecorded, 'refund');
  }

  /**
   * QA P2-13: a refund handed back in cash for a payment that took no cash
   * (card, UPI, wallet, a gateway…). App orders are refunded to the app.
   */
  static isCashRefundOfNonCash(
    paymentMethod: string,
    refundMethod: string,
  ): boolean {
    return (
      refundMethod === 'cash' &&
      paymentMethod !== 'cash' &&
      paymentMethod !== 'aggregator'
    );
  }

  /** QA P2-13: the warning a cash refund of a non-cash payment returns. */
  static cashForNonCashWarning(paidBy: string): {
    code: 'REFUND_CASH_FOR_NON_CASH';
    message: string;
    paidBy: string;
  } {
    return {
      code: 'REFUND_CASH_FOR_NON_CASH',
      message:
        'This payment was not made in cash, but the refund was given in cash. It is taken out of the drawer count.',
      paidBy,
    };
  }

  private findRefundByClientKey(businessId: string, clientKey: string) {
    return this.prisma.refund.findUnique({
      where: {
        businessId_clientKey: { businessId, clientKey },
      },
    });
  }

  /**
   * Answer a retried refund request from the refund its key already wrote:
   * completed: the current payment and order state; failed: the same 422;
   * pending (gateway outcome unknown): finish it with its own gateway key if
   * the lease is free, else REFUND_IN_PROGRESS. Nothing is refunded twice.
   */
  private async replayRefund(
    businessId: string,
    prior: Refund,
    paymentId: string,
    fingerprint: string,
    staffId: string,
    context?: { ipAddress?: string; userAgent?: string },
  ) {
    if (prior.paymentId !== paymentId) throw idempotencyKeyReused();
    assertSameRequest(prior.clientKeyHash, fingerprint);

    if (prior.status === 'failed') {
      const why = prior.failureReason ? `: ${prior.failureReason}` : '';
      throw new UnprocessableEntityException({
        code: 'GATEWAY_REFUND_FAILED',
        message: `This refund was already refused${why}. Nothing was refunded.`,
      });
    }
    if (prior.status === 'pending') {
      if (!(await this.claimRefundLease(businessId, prior.id))) {
        throw PaymentService.refundInProgress();
      }
      const resumed = await this.completeGatewayRefund(
        businessId,
        prior,
        prior.gateway as GatewayName,
        staffId,
        context,
        { resume: true },
      );
      return { ...resumed, idempotentReplay: true };
    }

    const payment = await this.prisma.payment.findFirst({
      where: { id: paymentId, businessId },
    });
    if (!payment) throw new NotFoundException('Payment not found');
    const order = await this.prisma.order.findFirst({
      where: { id: payment.orderId, businessId },
      select: { paymentStatus: true, balanceDue: true },
    });
    return {
      message: 'Refund processed successfully',
      payment,
      refundAmount: Number(prior.amount),
      ...(order && {
        orderPaymentStatus: order.paymentStatus,
        balanceDue: Number(order.balanceDue),
      }),
      ...(prior.gateway && {
        gateway: prior.gateway as GatewayName,
        ...(prior.gatewayRefundId && {
          gatewayRefundId: prior.gatewayRefundId,
        }),
      }),
      idempotentReplay: true,
    };
  }

  private static refundInProgress(): ConflictException {
    return new ConflictException({
      code: 'REFUND_IN_PROGRESS',
      message:
        'A refund on this payment is already being processed. Check again in a few minutes.',
    });
  }

  /**
   * Take the lease on a pending gateway refund: a conditional update that only
   * succeeds when nobody holds it (never set, or expired). Exactly one request
   * or reconciler run wins and may call the gateway for that row.
   */
  private async claimRefundLease(
    businessId: string,
    refundId: string,
  ): Promise<boolean> {
    const now = new Date();
    const claimed = await this.prisma.refund.updateMany({
      where: {
        id: refundId,
        businessId,
        status: 'pending',
        OR: [{ resumeLeaseUntil: null }, { resumeLeaseUntil: { lt: now } }],
      },
      data: {
        resumeLeaseUntil: new Date(now.getTime() + REFUND_LEASE_MS),
      },
    });
    return claimed.count === 1;
  }

  private async processGatewayRefund(
    businessId: string,
    paymentId: string,
    orderId: string,
    gateway: GatewayName,
    staffId: string,
    dto: ProcessRefundDto,
    context: { ipAddress?: string; userAgent?: string } | undefined,
    clientKey: { key: string; hash: string },
  ) {
    if (
      (gateway === 'razorpay' && !this.razorpayService) ||
      (gateway === 'stripe' && !this.stripeGateway)
    ) {
      throw new ServiceUnavailableException(
        `${gateway} refunds are not available right now. Nothing was refunded.`,
      );
    }

    // A refund on this payment that was sent but never confirmed (unknown
    // gateway outcome, or a crash before we recorded it) is finished first,
    // with its original key — and only once its lease has run out, so the
    // request that owns it (or one still waiting on the gateway) can't be
    // raced. Never start a second one alongside it.
    const pending = await this.prisma.refund.findFirst({
      where: { paymentId, businessId, status: 'pending' },
    });
    if (pending) {
      if (!(await this.claimRefundLease(businessId, pending.id))) {
        throw PaymentService.refundInProgress();
      }
      const resumed = await this.completeGatewayRefund(
        businessId,
        pending,
        gateway,
        staffId,
        context,
        { resume: true },
      );
      return {
        ...resumed,
        resumedPendingRefund: true,
        refundAmount: Number(pending.amount),
        message: `A previous refund of ${Number(pending.amount)} on this payment had not been confirmed; it is now complete. Submit again if a further refund is needed.`,
      };
    }

    let reserved: Refund;
    try {
      reserved = await this.prisma.$transaction(async (tx) => {
        const payment = await this.lockPaymentForRefund(
          tx,
          businessId,
          paymentId,
          orderId,
        );
        const pendingAmount = await PaymentService.pendingRefundTotal(
          tx,
          businessId,
          paymentId,
        );
        if (pendingAmount > 0) throw PaymentService.refundInProgress();
        PaymentService.assertRefundable(payment, 0, dto.amount);
        // Refuse a bad restock before anything goes to the gateway; it is
        // posted when the refund completes.
        if (dto.restock?.length) {
          if (!this.restock) {
            throw new ServiceUnavailableException(
              'Stock returns are not available right now. Nothing was refunded.',
            );
          }
          await this.restock.plan(tx, businessId, orderId, dto.restock);
        }

        // Deterministic per attempt; failed attempts keep their row, so a
        // retry after a refusal gets a fresh key (Stripe caches the refusal
        // under the old one).
        const attempts = await tx.refund.count({
          where: { paymentId, businessId },
        });
        const idempotencyKey = `refund:${paymentId}:${attempts + 1}`;

        const row = await tx.refund.create({
          data: {
            paymentId,
            businessId,
            amount: dto.amount,
            reason: dto.reason ?? '',
            method: dto.refundMethod,
            refundedBy: staffId,
            status: 'pending',
            gateway,
            idempotencyKey,
            clientKey: clientKey.key,
            clientKeyHash: clientKey.hash,
            ...(dto.restock?.length && {
              restock: dto.restock.map((r) => ({
                orderLineId: r.orderLineId,
                qty: r.qty,
              })) as object[],
            }),
            // This request holds the lease while it calls the gateway.
            resumeLeaseUntil: new Date(Date.now() + REFUND_LEASE_MS),
          },
        });

        await tx.auditLog.create({
          data: {
            businessId,
            userId: staffId,
            action: 'payment.refund_requested',
            resource: 'payment',
            resourceId: paymentId,
            details: {
              paymentNumber: payment.paymentNumber,
              refundAmount: dto.amount,
              gateway,
              idempotencyKey,
            },
            ipAddress: context?.ipAddress,
            userAgent: context?.userAgent,
          },
        });
        return row;
      });
    } catch (error) {
      if (this.isIdempotencyConflict(error)) {
        // Our own client key racing a concurrent send: answer from its row.
        const raced = await this.findRefundByClientKey(
          businessId,
          clientKey.key,
        );
        if (raced) {
          return this.replayRefund(
            businessId,
            raced,
            paymentId,
            clientKey.hash,
            staffId,
            context,
          );
        }
        throw PaymentService.refundInProgress();
      }
      throw error;
    }

    const result = await this.completeGatewayRefund(
      businessId,
      reserved,
      gateway,
      staffId,
      context,
      { resume: false },
    );
    return { ...result, refundAmount: dto.amount };
  }

  /**
   * Refund reconciler: finish gateway refunds left `pending` whose lease has
   * expired (unknown gateway outcome, or the process died between the gateway
   * call and the commit). Each row is claimed with the lease first, so this
   * never races a live request or another instance; the gateway is asked for
   * the existing refund before anything is created.
   */
  @Cron(CronExpression.EVERY_10_MINUTES)
  @CronLock('payments:refund-reconciler', { ttlMs: 9 * 60 * 1000 })
  async reconcilePendingRefunds(): Promise<{
    completed: number;
    failed: number;
    skipped: number;
  }> {
    const now = new Date();
    const stale = await this.prisma.refund.findMany({
      where: {
        status: 'pending',
        gateway: { in: ['razorpay', 'stripe'] },
        OR: [{ resumeLeaseUntil: null }, { resumeLeaseUntil: { lt: now } }],
      },
      take: 50,
    });
    let completed = 0;
    let failed = 0;
    let skipped = 0;
    for (const row of stale) {
      if (!(await this.claimRefundLease(row.businessId, row.id))) {
        skipped += 1;
        continue;
      }
      try {
        await this.completeGatewayRefund(
          row.businessId,
          row,
          row.gateway as GatewayName,
          row.refundedBy,
          undefined,
          { resume: true },
        );
        completed += 1;
      } catch (error) {
        failed += 1;
        this.logger.warn(
          `Refund reconciler: ${row.idempotencyKey} not finished: ${gatewayErrorMessage(error)}`,
        );
      }
    }
    if (stale.length > 0) {
      this.logger.log(
        `Refund reconciler: ${completed} completed, ${failed} not finished, ${skipped} skipped`,
      );
    }
    return { completed, failed, skipped };
  }

  /**
   * Steps 2 + 3 of a gateway refund: call the gateway, then finalise. The
   * caller holds the row's lease. On a resume, the gateway is always asked
   * for an existing refund with this key first.
   */
  /**
   * Every branch of a gateway refund (completed, refused, outcome unknown)
   * changes what the order's refunds read shows, so the order is announced
   * whichever way it ends (BE-ORD-03).
   */
  private async completeGatewayRefund(
    businessId: string,
    refund: Refund,
    gateway: GatewayName,
    staffId: string,
    context: { ipAddress?: string; userAgent?: string } | undefined,
    opts: { resume: boolean },
  ) {
    try {
      return await this.finishGatewayRefund(
        businessId,
        refund,
        gateway,
        staffId,
        context,
        opts,
      );
    } finally {
      this.notifyOrderChanged(
        businessId,
        { paymentId: refund.paymentId },
        'refund',
      );
    }
  }

  private async finishGatewayRefund(
    businessId: string,
    refund: Refund,
    gateway: GatewayName,
    staffId: string,
    context: { ipAddress?: string; userAgent?: string } | undefined,
    opts: { resume: boolean },
  ) {
    const label = gateway === 'razorpay' ? 'Razorpay' : 'Stripe';
    const payment = await this.prisma.payment.findFirst({
      where: { id: refund.paymentId, businessId },
      select: { gatewayPaymentId: true, orderId: true, currency: true },
    });
    if (!payment?.gatewayPaymentId) {
      throw new NotFoundException('Payment not found');
    }

    let gatewayRefund: { id: string; status: string };
    try {
      gatewayRefund = await this.sendGatewayRefund(
        businessId,
        gateway,
        {
          gatewayPaymentId: payment.gatewayPaymentId,
          currency: payment.currency,
        },
        refund,
        opts.resume,
      );
    } catch (error) {
      // Keys removed while a refund was in flight: we can no longer ask the
      // gateway whether it happened, so this is NOT a refusal. Keep the row
      // pending (outcome unknown) and raise a persisted alert.
      const credentialsGone =
        opts.resume && error instanceof GatewayCredentialsMissingException;
      if (credentialsGone) {
        this.logger.error(
          `GATEWAY REFUND UNVERIFIABLE: ${label} credentials missing while resuming refund ${refund.idempotencyKey} (${Number(refund.amount)}) on payment ${refund.paymentId}`,
        );
        await this.prisma.auditLog
          .create({
            data: {
              businessId,
              userId: null,
              action: 'payment.refund_unverifiable',
              resource: 'refund',
              resourceId: refund.id,
              details: {
                gateway,
                paymentId: refund.paymentId,
                amount: Number(refund.amount),
                idempotencyKey: refund.idempotencyKey,
                reason: 'credentials_missing',
              },
            },
          })
          .catch(() => undefined);
      }
      if (!credentialsGone && isDefinitiveGatewayRejection(error)) {
        const reason = gatewayErrorMessage(error);
        await this.prisma.refund.updateMany({
          where: { id: refund.id, businessId, status: 'pending' },
          data: {
            status: 'failed',
            failureReason: reason.slice(0, 500),
            resumeLeaseUntil: null,
          },
        });
        this.logger.warn(
          `${label} refused refund ${refund.idempotencyKey} (${Number(refund.amount)}): ${reason}`,
        );
        throw new UnprocessableEntityException({
          code: 'GATEWAY_REFUND_FAILED',
          message: `${label} refused the refund: ${reason}. Nothing was refunded.`,
        });
      }
      // Outcome unknown: keep the row pending and hold it for the whole wait
      // window — nobody (staff retry or reconciler) touches it before then.
      await this.prisma.refund.updateMany({
        where: { id: refund.id, businessId, status: 'pending' },
        data: {
          failureReason: 'unconfirmed',
          resumeLeaseUntil: new Date(Date.now() + REFUND_LEASE_MS),
        },
      });
      this.logger.error(
        `GATEWAY REFUND UNCONFIRMED: ${label} refund ${refund.idempotencyKey} (${Number(refund.amount)}) on payment ${refund.paymentId}: ${gatewayErrorMessage(error)}`,
      );
      throw new ServiceUnavailableException({
        code: 'GATEWAY_REFUND_PENDING',
        message: `We couldn't confirm the refund with ${label} yet, so nothing has been recorded here. We'll check with ${label} and finish it automatically within about ${Math.round(REFUND_LEASE_MS / 60000)} minutes. Please don't refund this payment another way in the meantime.`,
      });
    }

    if (gatewayRefund.status === 'failed') {
      await this.prisma.refund.updateMany({
        where: { id: refund.id, businessId, status: 'pending' },
        data: {
          status: 'failed',
          gatewayRefundId: gatewayRefund.id,
          failureReason: 'gateway reported failed',
          resumeLeaseUntil: null,
        },
      });
      throw new UnprocessableEntityException({
        code: 'GATEWAY_REFUND_FAILED',
        message: `${label} reported the refund as failed. Nothing was refunded.`,
      });
    }

    const outcome = await this.prisma.$transaction(async (tx) => {
      const locked = await this.lockPaymentForRefund(
        tx,
        businessId,
        refund.paymentId,
        payment.orderId,
      );
      // One instant for the row, the payment's entry and the credit note's FY.
      const completedAt = new Date();
      const flipped = await tx.refund.updateMany({
        where: { id: refund.id, businessId, status: 'pending' },
        data: {
          status: 'completed',
          gatewayRefundId: gatewayRefund.id,
          failureReason: null,
          resumeLeaseUntil: null,
          refundedAt: completedAt,
        },
      });
      if (flipped.count !== 1) {
        // Finalised by someone else: nothing more to apply.
        return { updated: locked, state: null, alreadyFinalised: true };
      }

      const entry: RefundEntry = {
        id: refund.id,
        amount: Number(refund.amount),
        reason: refund.reason || undefined,
        refundedBy: refund.refundedBy,
        refundedAt: completedAt.toISOString(),
        method: refund.method as RefundEntry['method'],
        gateway,
        gatewayRefundId: gatewayRefund.id,
      };
      const applied = await this.applyRefund(
        tx,
        businessId,
        locked,
        entry,
        staffId,
        context,
        {
          gateway,
          gatewayRefundId: gatewayRefund.id,
          gatewayRefundStatus: gatewayRefund.status,
        },
      );
      await tx.refund.updateMany({
        where: { id: refund.id, businessId },
        data: {
          creditNoteAmount: applied.creditNoteAmount,
          ...(applied.creditNote && {
            creditNoteNumber: applied.creditNote.number,
            creditNoteFinancialYear: applied.creditNote.financialYear,
          }),
        },
      });
      // The stock this refund returns, now that the money has gone back.
      const stockStates = await this.postRestock(tx, businessId, {
        orderId: payment.orderId,
        orderNumber: locked.orderNumber,
        refundId: refund.id,
        requests: restockOf(refund.restock),
        performedById: refund.refundedBy,
        // The money has gone back: stock never vetoes recording it.
        lenient: true,
      });
      // Points and coupon, same transaction (BE-CUS-21).
      await this.settleRefundPromotionsTx(
        tx,
        businessId,
        locked.order,
        applied.state.paymentStatus,
        { lenient: true },
      );
      return { ...applied, alreadyFinalised: false, stockStates };
    });
    if ('stockStates' in outcome && outcome.stockStates?.length) {
      this.restock?.emit(businessId, outcome.stockStates);
    }

    return {
      message: 'Refund processed successfully',
      payment: outcome.updated,
      refundAmount: Number(refund.amount),
      gateway,
      gatewayRefundId: gatewayRefund.id,
      gatewayRefundStatus: gatewayRefund.status,
      ...(outcome.state && {
        orderPaymentStatus: outcome.state.paymentStatus,
        balanceDue: outcome.state.balanceDue,
      }),
    };
  }

  /**
   * One gateway refund call for a refund row. Razorpay has no idempotency
   * header on refunds, so it is always looked up by `notes.refund_key` first.
   * On a resume, Stripe is looked up by `metadata.refund_key` too — its
   * Idempotency-Key expires after 24h, so it can't be the only guard.
   *
   * CH-1c: the amount goes out in the smallest unit of the payment's own
   * currency (the one it was charged in), so a refund and its charge agree.
   */
  private async sendGatewayRefund(
    businessId: string,
    gateway: GatewayName,
    charge: { gatewayPaymentId: string; currency: string | null },
    refund: Refund,
    resume: boolean,
  ): Promise<{ id: string; status: string }> {
    const key = refund.idempotencyKey ?? `refund:${refund.id}`;
    const amount = Number(refund.amount);
    const { gatewayPaymentId } = charge;
    const currency = charge.currency || 'INR';
    if (gateway === 'razorpay') {
      const rzp = this.razorpayService!;
      const existing = await withGatewayTimeout(
        rzp.findRefundByKeyForBusiness(businessId, gatewayPaymentId, key),
        'Razorpay refund lookup',
      );
      const created =
        existing ??
        (await withGatewayTimeout(
          rzp.createRefundForBusiness(
            businessId,
            gatewayPaymentId,
            { amount, currency },
            { refund_key: key, refund_id: refund.id },
          ),
          'Razorpay refund',
        ));
      return { id: String(created.id), status: String(created.status ?? '') };
    }
    const stripe = this.stripeGateway!;
    if (resume) {
      const existing = await withGatewayTimeout(
        stripe.findRefundByKeyForBusiness(businessId, gatewayPaymentId, key),
        'Stripe refund lookup',
      );
      if (existing) return { id: existing.refundId, status: existing.status };
    }
    const result = await withGatewayTimeout(
      stripe.refundForBusiness(businessId, {
        paymentIntentId: gatewayPaymentId,
        amount: toGatewayMinorUnits('stripe', amount, currency),
        idempotencyKey: key,
        metadata: { refund_key: key, refund_id: refund.id },
      }),
      'Stripe refund',
    );
    return { id: result.refundId, status: result.status };
  }

  /**
   * Load an open customer self-report for staff action. Only rows carrying the
   * self-report key are eligible — other pending rows (gateway attempts) are
   * not something staff can "confirm" by eye.
   */
  private async findSelfReport(businessId: string, paymentId: string) {
    const payment = await this.prisma.payment.findFirst({
      where: { id: paymentId, businessId, deletedAt: null },
    });
    if (
      !payment ||
      payment.idempotencyKey !== selfReportIdempotencyKey(payment.orderId)
    ) {
      throw new NotFoundException('Self-reported payment not found');
    }
    if (payment.status !== 'pending') {
      throw new BadRequestException(
        'Only pending self-reported payments can be confirmed or rejected',
      );
    }
    return payment;
  }

  private static parseExpectedUpdatedAt(expectedUpdatedAt: string): Date {
    const at = new Date(expectedUpdatedAt);
    if (Number.isNaN(at.getTime())) {
      throw new BadRequestException('expectedUpdatedAt must be a timestamp');
    }
    return at;
  }

  /**
   * Staff confirmation of a customer's self-reported payment (order-tracking
   * page). A self-report never settles the order on its own; this does.
   *
   * `expectedUpdatedAt` pins the version of the report staff looked at: if the
   * customer edited it (new reference/amount) in the meantime, the conditional
   * flip matches nothing and staff get a 409 to re-check. Inside the
   * transaction the order row is locked and re-read, so a concurrent gateway
   * payment, staff payment or second confirm can't push money past the total.
   */
  async confirmSelfReportedPayment(
    businessId: string,
    paymentId: string,
    staffId: string,
    expectedUpdatedAt: string,
    context?: { ipAddress?: string; userAgent?: string },
  ) {
    const expectedAt = PaymentService.parseExpectedUpdatedAt(expectedUpdatedAt);
    const report = await this.findSelfReport(businessId, paymentId);

    const outcome = await this.prisma.$transaction(async (tx) => {
      const order = await this.lockAndReadOrder(tx, report.orderId, businessId);

      // Fresh read of the report under the order lock (customer edits change
      // the amount, and are pinned below by updatedAt).
      const current = await tx.payment.findFirst({
        where: { id: paymentId, businessId, deletedAt: null },
      });
      if (!current || current.status !== 'pending') {
        throw new ConflictException('Payment has already been processed');
      }
      const amount = Number(current.amount);
      const balanceDue = PaymentService.assertPayable(order, amount);
      const newBalance = roundMoney(balanceDue - amount);
      const newPaymentStatus = newBalance <= 0 ? 'paid' : 'partial';

      const flipped = await tx.payment.updateMany({
        where: {
          id: paymentId,
          businessId,
          status: 'pending',
          idempotencyKey: selfReportIdempotencyKey(report.orderId),
          updatedAt: expectedAt,
        },
        data: {
          status: 'completed',
          processedBy: staffId,
          processedAt: new Date(),
        },
      });
      if (flipped.count !== 1) {
        throw new ConflictException(
          'This payment changed or was already processed. Refresh and check it again.',
        );
      }

      const invoiceNumber =
        newPaymentStatus === 'paid'
          ? await this.assignInvoiceNumber(tx, businessId, order)
          : undefined;

      const auditTrail =
        (order.auditTrail as unknown as Array<Record<string, unknown>>) || [];
      auditTrail.push({
        action: 'order.payment_received',
        performedBy: staffId,
        performedAt: new Date().toISOString(),
        details: {
          paymentNumber: current.paymentNumber,
          amount,
          method: current.method,
          confirmedSelfReport: true,
          transactionReference: current.gatewayTransactionId,
          newPaymentStatus,
          remainingBalance: newBalance,
          ...(invoiceNumber && { invoiceNumber }),
        },
      });

      const invoiced = invoicedAtStamp(newPaymentStatus, order);
      await tx.order.updateMany({
        where: { id: order.id, businessId },
        data: {
          balanceDue: newBalance,
          paymentStatus: newPaymentStatus,
          auditTrail: auditTrail as unknown as object[],
          ...(invoiceNumber && { invoiceNumber }),
          ...invoiced,
          // OFF-05a: an earlier offline payment dates the supply.
          ...(await supplyTimeStamp(
            tx,
            { id: order.id, businessId },
            invoiced,
          )),
        },
      });
      // The rollup (BE-ANA-10): this bill may have been invoiced now. Same
      // transaction, savepointed: never blocks the payment.
      await markOrderSalesDays(tx, businessId, [order.id]);
      // QA P2-8: the confirmed payment that settles the bill earns.
      if (newPaymentStatus === 'paid') {
        await this.earnOnSettlementTx(tx, businessId, order);
      }

      await tx.auditLog.create({
        data: {
          businessId,
          userId: staffId,
          action: 'payment.self_report_confirm',
          resource: 'payment',
          resourceId: paymentId,
          details: {
            paymentNumber: current.paymentNumber,
            orderNumber: order.orderNumber,
            amount,
            method: current.method,
            transactionReference: current.gatewayTransactionId,
            ...(invoiceNumber && { invoiceNumber }),
          },
          ipAddress: context?.ipAddress,
          userAgent: context?.userAgent,
        },
      });

      const payment = await tx.payment.findFirst({
        where: { id: paymentId, businessId },
      });
      return { payment, newBalance, newPaymentStatus };
    });

    this.notifyOrderChanged(
      businessId,
      { orderId: report.orderId },
      'self_report',
    );

    return {
      message: 'Payment confirmed',
      payment: outcome.payment,
      orderPaymentStatus: outcome.newPaymentStatus,
      remainingBalance: outcome.newBalance,
    };
  }

  /**
   * Staff rejection of a customer's self-reported payment (no money arrived).
   * The row is kept for the record as `cancelled`, and its live key is freed so
   * the customer can report again. The order is not touched.
   */
  async rejectSelfReportedPayment(
    businessId: string,
    paymentId: string,
    staffId: string,
    expectedUpdatedAt: string,
    reason?: string,
    context?: { ipAddress?: string; userAgent?: string },
  ) {
    const expectedAt = PaymentService.parseExpectedUpdatedAt(expectedUpdatedAt);
    const report = await this.findSelfReport(businessId, paymentId);

    const payment = await this.prisma.$transaction(async (tx) => {
      const rejected = await tx.payment.updateMany({
        where: {
          id: paymentId,
          businessId,
          status: 'pending',
          idempotencyKey: selfReportIdempotencyKey(report.orderId),
          updatedAt: expectedAt,
        },
        data: {
          status: 'cancelled',
          idempotencyKey: closedSelfReportIdempotencyKey(report.orderId),
          processedBy: staffId,
          processedAt: new Date(),
          settlementInfo: {
            closedReason: 'rejected',
            rejectedBy: staffId,
            rejectedAt: new Date().toISOString(),
            ...(reason && { reason }),
          },
        },
      });
      if (rejected.count !== 1) {
        throw new ConflictException(
          'This payment changed or was already processed. Refresh and check it again.',
        );
      }

      await tx.auditLog.create({
        data: {
          businessId,
          userId: staffId,
          action: 'payment.self_report_reject',
          resource: 'payment',
          resourceId: paymentId,
          details: {
            paymentNumber: report.paymentNumber,
            orderNumber: report.orderNumber,
            amount: Number(report.amount),
            method: report.method,
            transactionReference: report.gatewayTransactionId,
            ...(reason && { reason }),
          },
          ipAddress: context?.ipAddress,
          userAgent: context?.userAgent,
        },
      });

      return tx.payment.findFirst({
        where: { id: paymentId, businessId },
      });
    });

    this.notifyOrderChanged(
      businessId,
      { orderId: report.orderId },
      'self_report',
    );

    return { message: 'Payment rejected', payment };
  }

  /**
   * Refund figures per payment from the `Refund` rows (BE-FIN-25): completed,
   * pending (gateway outcome unknown), and what may still be refunded. One
   * grouped query for the whole page, tenant-scoped.
   */
  private async refundFigures(
    businessId: string,
    payments: ReadonlyArray<{ id: string; amount: unknown; status: string }>,
  ): Promise<Map<string, RefundFigures>> {
    const ids = payments.map((p) => p.id);
    const grouped = ids.length
      ? await this.prisma.refund.groupBy({
          by: ['paymentId', 'status'],
          where: {
            businessId,
            paymentId: { in: ids },
            status: { in: ['completed', 'pending'] },
          },
          _sum: { amount: true },
        })
      : [];
    const minor = new Map<string, { done: number; pending: number }>();
    for (const g of grouped) {
      const cur = minor.get(g.paymentId) ?? { done: 0, pending: 0 };
      const m = toMinorUnits(g._sum.amount);
      if (g.status === 'pending') cur.pending += m;
      else cur.done += m;
      minor.set(g.paymentId, cur);
    }
    const out = new Map<string, RefundFigures>();
    for (const p of payments) {
      const m = minor.get(p.id) ?? { done: 0, pending: 0 };
      const holds = (SETTLED_PAYMENT_STATUSES as readonly string[]).includes(
        p.status,
      );
      const refundable = holds
        ? Math.max(0, toMinorUnits(p.amount) - m.done - m.pending)
        : 0;
      out.set(p.id, {
        refundedAmount: m.done / 100,
        pendingRefundAmount: m.pending / 100,
        // D4: a pending gateway refund blocks every other refund on it.
        refundableAmount: m.pending > 0 ? 0 : refundable / 100,
      });
    }
    return out;
  }

  /**
   * `customerInfo` as a member may see it: the name only unless they can see
   * revenue (MANAGER+, ACCOUNTANT). Payment rows carry whatever the till
   * typed, phone and email included; STAFF reading a payment for the order
   * page don't need them (PII audit on finance phase A).
   */
  private static withContact<T extends { customerInfo: unknown }>(
    payment: T,
    revealContact: boolean,
  ): T {
    if (revealContact) return payment;
    const info = (payment.customerInfo ?? {}) as { name?: unknown };
    return {
      ...payment,
      customerInfo: typeof info.name === 'string' ? { name: info.name } : {},
    };
  }

  async getPaymentsByOrder(
    businessId: string,
    orderId: string,
    options: { revealContact?: boolean } = {},
  ) {
    const payments = await this.prisma.payment.findMany({
      where: { businessId, orderId, deletedAt: null },
      orderBy: { createdAt: 'desc' },
    });

    // Only money actually held counts — a pending self-report is not paid.
    const totalPaid = PaymentService.netSettled(payments);
    const figures = await this.refundFigures(businessId, payments);

    return {
      payments: payments.map((p) => ({
        ...PaymentService.withContact(p, options.revealContact ?? false),
        ...figures.get(p.id),
      })),
      totalPaid,
    };
  }

  async getPaymentById(
    businessId: string,
    paymentId: string,
    options: { revealContact?: boolean } = {},
  ) {
    const payment = await this.prisma.payment.findFirst({
      where: { id: paymentId, businessId, deletedAt: null },
      include: {
        order: {
          select: {
            id: true,
            orderNumber: true,
            items: true,
            pricing: true,
            status: true,
          },
        },
        processor: { select: { id: true, name: true } },
      },
    });

    if (!payment) {
      throw new NotFoundException('Payment not found');
    }
    const figures = await this.refundFigures(businessId, [payment]);

    return {
      payment: {
        ...PaymentService.withContact(payment, options.revealContact ?? false),
        ...figures.get(payment.id),
      },
    };
  }

  /**
   * The STAFF own-shift window (D12, PRD 03 POS-FR-74): from the caller's
   * open clock-in, else the business day.
   */
  private async ownShiftWindow(
    businessId: string,
    userId: string,
    timeZone: string,
  ): Promise<ListWindow> {
    const shift = await this.prisma.staffShift.findFirst({
      where: { businessId, userId, status: 'active' },
      orderBy: { clockInAt: 'desc' },
      select: { clockInAt: true },
    });
    if (shift) return { start: shift.clockInAt, end: null, source: 'shift' };
    const day = financeDayRange(timeZone);
    return { start: day.start, end: day.end, source: 'business_day' };
  }

  /** Initials only ("Rohit Kushwaha" → "R. K."), for the STAFF view. */
  static maskName(name: unknown): string | null {
    if (typeof name !== 'string' || !name.trim()) return null;
    return name
      .trim()
      .split(/\s+/)
      .slice(0, 3)
      .map((w) => `${Array.from(w)[0]?.toUpperCase() ?? ''}.`)
      .join(' ');
  }

  /**
   * Payment list for the finance page (BE-FIN-04, -05, -25). The range is two
   * inclusive business-timezone dates; `scope: 'own_shift'` forces the
   * caller's own payments in their shift window and masks customers.
   */
  async getPayments(
    businessId: string,
    options: {
      method?: string;
      status?: string;
      from?: string;
      to?: string;
      limit?: number;
      offset?: number;
      scope?: 'own_shift';
      actorId?: string;
    } = {},
  ): Promise<PaymentListResponseDto> {
    const { timeZone, currency } = await businessFinanceContext(
      this.prisma,
      businessId,
    );
    const base: Prisma.PaymentWhereInput = {
      businessId,
      deletedAt: null,
    };
    let window: ListWindow | undefined;
    if (options.scope === 'own_shift') {
      if (!options.actorId) {
        throw new BadRequestException('own_shift needs a signed-in member');
      }
      window = await this.ownShiftWindow(businessId, options.actorId, timeZone);
      base.processedBy = options.actorId;
      base.createdAt = {
        gte: window.start,
        ...(window.end && { lt: window.end }),
      };
    } else {
      const range = parseOptionalFinanceRange(
        options.from,
        options.to,
        timeZone,
      );
      if (range) base.createdAt = { gte: range.start, lt: range.end };
    }
    if (options.method) base.method = options.method;
    const where: Prisma.PaymentWhereInput = options.status
      ? { ...base, status: options.status }
      : base;

    const [rows, total, byStatus] = await Promise.all([
      this.prisma.payment.findMany({
        where,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        take: options.limit || 50,
        skip: options.offset || 0,
        select: {
          id: true,
          orderId: true,
          orderNumber: true,
          paymentNumber: true,
          amount: true,
          currency: true,
          method: true,
          status: true,
          gateway: true,
          gatewayPaymentId: true,
          idempotencyKey: true,
          customerInfo: true,
          receipt: true,
          tipAmount: true,
          processedAt: true,
          createdAt: true,
          processor: { select: { id: true, name: true } },
        },
      }),
      this.prisma.payment.count({ where }),
      this.prisma.payment.groupBy({
        by: ['status'],
        where: base,
        _count: { _all: true },
      }),
    ]);

    const figures = await this.refundFigures(businessId, rows);
    const masked = options.scope === 'own_shift';
    const counts = {
      all: 0,
      pending: 0,
      completed: 0,
      failed: 0,
      refunded: 0,
      partially_refunded: 0,
      cancelled: 0,
    };
    for (const g of byStatus) {
      const n = g._count._all;
      counts.all += n;
      if (g.status in counts) counts[g.status as keyof typeof counts] += n;
    }

    const payments = rows.map((p) => {
      const info = (p.customerInfo ?? {}) as { name?: unknown };
      const receipt = (p.receipt ?? {}) as { transactionReference?: unknown };
      const name =
        typeof info.name === 'string' && info.name.trim()
          ? info.name.trim()
          : null;
      return {
        id: p.id,
        orderId: p.orderId,
        orderNumber: p.orderNumber,
        paymentNumber: p.paymentNumber,
        amount: toMinorUnits(p.amount) / 100,
        // QA P0-5: the tip on top, never in `amount`.
        tipAmount: paymentTip(p),
        currency: p.currency,
        method: p.method,
        status: p.status as PaymentRowStatus,
        selfReport:
          typeof p.idempotencyKey === 'string' &&
          p.idempotencyKey.startsWith('self-report:'),
        gateway: p.gateway ?? null,
        gatewayPaymentId: masked ? null : (p.gatewayPaymentId ?? null),
        transactionReference:
          !masked && typeof receipt.transactionReference === 'string'
            ? receipt.transactionReference
            : null,
        customerName: masked ? PaymentService.maskName(name) : name,
        processedBy: p.processor
          ? { id: p.processor.id, name: p.processor.name ?? null }
          : null,
        processedAt: p.processedAt ?? null,
        createdAt: p.createdAt,
        ...(figures.get(p.id) ?? NO_REFUNDS),
      };
    });

    return {
      payments,
      total,
      counts,
      currency,
      ...(options.scope && { scope: options.scope }),
      ...(window && { window }),
    };
  }

  /** One audit row for a finance export (BE-FIN-30). */
  recordExport(e: FinanceExportAudit): Promise<void> {
    return recordExportAudit(this.prisma, e);
  }

  /**
   * Every payment matching an export's filters, read in pages (BE-FIN-16), up
   * to `FINANCE_EXPORT_MAX_ROWS`; above that 413 `EXPORT_TOO_LARGE` instead
   * of a silently cut file. Rows carry what the CSV needs and nothing more.
   */
  async exportPayments(
    businessId: string,
    options: { method?: string; status?: string; from?: string; to?: string },
  ) {
    const { timeZone, currency } = await businessFinanceContext(
      this.prisma,
      businessId,
    );
    const range = parseOptionalFinanceRange(options.from, options.to, timeZone);
    const where: Prisma.PaymentWhereInput = {
      businessId,
      deletedAt: null,
      ...(range && { createdAt: { gte: range.start, lt: range.end } }),
      ...(options.method && { method: options.method }),
      ...(options.status && { status: options.status }),
    };
    const rowCount = await this.prisma.payment.count({ where });
    if (rowCount > FINANCE_EXPORT_MAX_ROWS) {
      throw new PayloadTooLargeException({
        code: 'EXPORT_TOO_LARGE',
        message: `This export has ${rowCount} payments, more than the ${FINANCE_EXPORT_MAX_ROWS} one file can hold. Narrow the range.`,
        details: { limit: FINANCE_EXPORT_MAX_ROWS, rows: rowCount },
      });
    }

    const rows: PaymentExportRow[] = [];
    const PAGE = 1000;
    let cursor: string | undefined;
    for (;;) {
      const page = await this.prisma.payment.findMany({
        where,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        take: PAGE,
        ...(cursor && { skip: 1, cursor: { id: cursor } }),
        select: {
          id: true,
          paymentNumber: true,
          orderNumber: true,
          createdAt: true,
          customerInfo: true,
          method: true,
          status: true,
          currency: true,
          amount: true,
          tipAmount: true,
          receipt: true,
          order: { select: { orderType: true } },
        },
      });
      // Refunded = completed refunds, whatever the row's status now is.
      const figures = await this.refundFigures(
        businessId,
        page.map((p) => ({ id: p.id, amount: p.amount, status: 'completed' })),
      );
      for (const p of page) {
        // A failed attempt, a pending or cancelled self-report took no money:
        // its Net is 0 so a summed Net column is what was actually held.
        const received = (
          RECEIVED_PAYMENT_STATUSES as readonly string[]
        ).includes(p.status);
        const amountMinor = toMinorUnits(p.amount);
        const refundedMinor = Math.round(
          (figures.get(p.id)?.refundedAmount ?? 0) * 100,
        );
        const info = (p.customerInfo ?? {}) as { name?: unknown };
        rows.push({
          paymentNumber: p.paymentNumber,
          orderNumber: p.orderNumber,
          orderType: p.order?.orderType ?? null,
          createdAt: p.createdAt,
          customerName: typeof info.name === 'string' ? info.name : '',
          method: p.method,
          status: p.status,
          currency: p.currency || currency,
          amount: amountMinor / 100,
          // QA P0-5: tips in their own column, outside Amount and Net.
          tipAmount: received ? paymentTip(p) : 0,
          refundedAmount: refundedMinor / 100,
          netAmount: received ? (amountMinor - refundedMinor) / 100 : 0,
        });
      }
      if (page.length < PAGE) break;
      cursor = page[page.length - 1].id;
    }
    return { rows, timeZone, range };
  }

  /**
   * Resolve the summary window: `from`/`to` (the web app, D14), else the
   * legacy `date` (one day) or rolling `period`, else today — always in the
   * business timezone.
   */
  static summaryRange(
    query: { from?: string; to?: string; date?: string; period?: string },
    timeZone: string,
    now: Date = new Date(),
  ): { from: string; to: string; start: Date; end: Date } {
    if (query.from || query.to) {
      return parseFinanceRange(query.from, query.to, timeZone);
    }
    if (query.date) return parseFinanceRange(query.date, query.date, timeZone);
    if (query.period && query.period !== 'today') {
      const r = rangeForPeriod(query.period as DayPeriod, timeZone, now);
      return {
        from: formatDateOnlyInTz(r.start, timeZone),
        // `end` is the next day's midnight; the last whole day is the one before.
        to: formatDateOnlyInTz(new Date(r.end.getTime() - 1), timeZone),
        start: r.start,
        end: r.end,
      };
    }
    return financeDayRange(timeZone, now);
  }

  /**
   * Cash-basis payment summary (BE-FIN-10, D2), from SQL aggregates:
   *  - gross: money received by payments taken in the window (completed, and
   *    those refunded since: the refund is counted on its own day);
   *  - refunded: completed refunds whose `refundedAt` is in the window,
   *    whatever day the sale was;
   *  - net = gross − refunded (can be negative);
   *  - pending self-reports separately (never in gross), failed as a count.
   * Per method: payments by `Payment.method`, refunds by `Refund.method`;
   * unrecognised methods land in `other`. Minor units throughout.
   */
  async getPaymentSummary(
    businessId: string,
    query: { from?: string; to?: string; date?: string; period?: string } = {},
  ): Promise<{ summary: PaymentSummary }> {
    const { timeZone, currency } = await businessFinanceContext(
      this.prisma,
      businessId,
    );
    const range = PaymentService.summaryRange(query, timeZone);
    const window = { gte: range.start, lt: range.end };
    // One figure is money in one currency: rows taken in another (an order
    // placed before the business changed currency) are left out, not added.
    const inCurrency = { currency };

    const [paymentGroups, refundGroups, selfReports, pendingRefunds] =
      await Promise.all([
        this.prisma.payment.groupBy({
          by: ['method', 'status'],
          where: {
            businessId,
            deletedAt: null,
            createdAt: window,
            ...inCurrency,
            // OFF-06: a UPI payment marked not received took no money.
            OR: [{ verification: null }, { verification: { not: 'disputed' } }],
          },
          _count: { _all: true },
          _sum: { amount: true, tipAmount: true },
        }),
        this.prisma.refund.groupBy({
          by: ['method'],
          where: {
            businessId,
            status: 'completed',
            refundedAt: window,
            payment: {
              businessId,
              deletedAt: null,
              ...inCurrency,
            },
          },
          _count: { _all: true },
          _sum: { amount: true },
        }),
        this.prisma.payment.aggregate({
          where: {
            businessId,
            deletedAt: null,
            status: 'pending',
            idempotencyKey: { startsWith: 'self-report:' },
            createdAt: window,
            ...inCurrency,
          },
          _count: { _all: true },
          _sum: { amount: true },
        }),
        // Pending gateway refunds are a state, not an event: every one still
        // waiting now, whenever it was started.
        this.prisma.refund.aggregate({
          where: {
            businessId,
            status: 'pending',
            payment: {
              businessId,
              deletedAt: null,
              ...inCurrency,
            },
          },
          _sum: { amount: true },
        }),
      ]);

    return {
      summary: foldPaymentSummary({
        from: range.from,
        to: range.to,
        timeZone,
        currency,
        asOf: new Date().toISOString(),
        payments: paymentGroups.map((g) => ({
          method: g.method,
          status: g.status,
          count: g._count._all,
          amountMinor: toMinorUnits(g._sum.amount),
          tipsMinor: toMinorUnits(g._sum.tipAmount),
        })),
        refunds: refundGroups.map((g) => ({
          method: g.method,
          count: g._count._all,
          amountMinor: toMinorUnits(g._sum.amount),
        })),
        selfReport: {
          count: selfReports._count._all,
          amountMinor: toMinorUnits(selfReports._sum.amount),
        },
        pendingRefundMinor: toMinorUnits(pendingRefunds._sum.amount),
      }),
    };
  }

  async generateReceipt(businessId: string, paymentId: string) {
    const payment = await this.prisma.payment.findFirst({
      where: { id: paymentId, businessId, deletedAt: null },
      include: {
        order: true,
        business: {
          select: { name: true, address: true, contact: true },
        },
      },
    });

    if (!payment) {
      throw new NotFoundException('Payment not found');
    }

    const orderItems = payment.order.items as Array<{
      name: string;
      quantity: number;
      basePrice: number;
      totalPrice: number;
    }>;
    const pricing = payment.order.pricing as {
      subtotal: number;
      taxAmount: number;
      discountAmount: number;
      total: number;
    };

    const receipt: Receipt = {
      receiptNumber:
        (payment.receipt as { receiptNumber?: string })?.receiptNumber ||
        generateReceiptNumber(),
      generatedAt: new Date().toISOString(),
      items: orderItems.map((item) => ({
        name: item.name,
        quantity: item.quantity,
        price: item.basePrice,
        total: item.totalPrice,
      })),
      subtotal: pricing.subtotal,
      tax: pricing.taxAmount,
      discount: pricing.discountAmount,
      total: pricing.total,
      paymentMethod: payment.method as PaymentMethod,
      amountPaid: Number(payment.amount),
      change: (payment.receipt as { change?: number })?.change,
    };

    return {
      receipt,
      business: payment.business,
      orderNumber: payment.orderNumber,
      paymentNumber: payment.paymentNumber,
    };
  }

  /**
   * Soft-delete a payment row.
   *
   * A payment that still holds money (completed / partially refunded) cannot
   * be deleted: that would leave the order "paid" with the money — and any
   * cash in the drawer — gone from every summary (ORD-17). Refund it instead,
   * which records the reversal (and the drawer cash-out). Rows that hold
   * nothing (fully refunded, cancelled, failed) may be deleted; the order's
   * balance and status are then re-derived under its lock.
   */
  async softDelete(
    businessId: string,
    paymentId: string,
    staffId: string,
    context?: { ipAddress?: string; userAgent?: string },
  ) {
    const payment = await this.prisma.payment.findFirst({
      where: { id: paymentId, businessId, deletedAt: null },
    });

    if (!payment) {
      throw new NotFoundException('Payment not found');
    }

    if (payment.status === 'pending') {
      throw new BadRequestException(
        'Cannot delete a pending payment. Cancel it first.',
      );
    }
    // AG-02: the payment to the app is the record of a 9(5) supply; it stays
    // (refunded or not) so the order can never reopen for till money.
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

    const updated = await this.prisma.$transaction(async (tx) => {
      const order = await this.lockAndReadOrder(
        tx,
        payment.orderId,
        businessId,
      );
      // RX-31: receipts paid this bill's account: it stays on the books.
      // Checked under the customer's lock (receipts allocate under it).
      if (payment.method === ON_ACCOUNT_TENDER) {
        if (order.customerId) {
          await lockCustomerForCredit(tx, businessId, order.customerId);
        }
        // RX-31b: a voided receipt's allocations no longer hold the bill.
        const allocated = await tx.customerReceiptAllocation.count({
          where: {
            businessId,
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
    });

    this.notifyOrderChanged(
      businessId,
      { orderId: payment.orderId },
      'payment_void',
    );

    return { message: 'Payment deleted successfully', payment: updated };
  }

  async getRefunds(
    businessId: string,
    paymentId: string,
    options?: { limit?: number; offset?: number },
  ): Promise<PaymentRefundListResponseDto> {
    const payment = await this.prisma.payment.findFirst({
      where: { id: paymentId, businessId, deletedAt: null },
      select: {
        id: true,
        currency: true,
        order: { select: { invoiceNumber: true } },
      },
    });

    if (!payment) {
      throw new NotFoundException('Payment not found');
    }

    const [rows, total] = await Promise.all([
      this.prisma.refund.findMany({
        where: { paymentId, businessId },
        orderBy: { refundedAt: 'desc' },
        take: options?.limit || 50,
        skip: options?.offset || 0,
        select: {
          id: true,
          paymentId: true,
          amount: true,
          reason: true,
          method: true,
          status: true,
          gateway: true,
          failureReason: true,
          refundedBy: true,
          refundedAt: true,
          createdAt: true,
          creditNoteNumber: true,
        },
      }),
      this.prisma.refund.count({
        where: { paymentId, businessId },
      }),
    ]);

    // Who refunded, by name (FIN-FR-13: "14:20 by Asha"). The ids come from
    // this business's own refund rows.
    const ids = [...new Set(rows.map((r) => r.refundedBy).filter(Boolean))];
    const users = ids.length
      ? await this.prisma.user.findMany({
          where: { id: { in: ids } },
          select: { id: true, name: true },
        })
      : [];
    const names = new Map(users.map((u) => [u.id, u.name ?? null]));

    return {
      refunds: rows.map((r) => ({
        ...r,
        status: r.status as RefundStatus,
        amount: toMinorUnits(r.amount) / 100,
        refundedByName: names.get(r.refundedBy) ?? null,
        creditNoteNumber: r.creditNoteNumber ?? null,
        invoiceNumber: r.creditNoteNumber
          ? (payment.order?.invoiceNumber ?? null)
          : null,
      })),
      total,
      currency: payment.currency,
    };
  }
}

/** The order carries a coupon (POS terms, or an online coupon line). */
function orderHasCoupon(order: {
  pricing: unknown;
  discountsApplied?: unknown;
}): boolean {
  if ((order.pricing as { coupon?: unknown } | null)?.coupon) return true;
  const lines = (order.discountsApplied ?? []) as Array<{ couponId?: unknown }>;
  return Array.isArray(lines) && lines.some((d) => Boolean(d?.couponId));
}

/** RX-31: a valid IANA zone, else UTC (the due date's calendar). */
function tzOrUtc(tz: string | null | undefined): string {
  return tz && isValidTimeZone(tz) ? tz : 'UTC';
}
