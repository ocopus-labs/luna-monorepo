import { markOrderSalesDays } from 'src/lib/reporting/rollup';
import {
  Inject,
  Injectable,
  NotFoundException,
  BadRequestException,
  ConflictException,
  Logger,
  PayloadTooLargeException,
  Optional,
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
  type UpiVerificationFilter,
  type UpiVerificationListResponseDto,
  type UpiVerificationResultDto,
} from './dto';
import type { PaymentMethod, Receipt, PaymentSummary } from './interfaces';
import { TaxService } from 'src/modules/tax';
import { CashDrawerService, type DrawerWarning } from 'src/modules/cash-drawer';
import {
  businessFinanceContext,
  financeDayRange,
  formatDateOnlyInTz,
  generatePaymentNumber,
  generateReceiptNumber,
  parseFinanceRange,
  parseOptionalFinanceRange,
  rangeForPeriod,
  type DayPeriod,
} from 'src/lib/common';
import {
  FINANCE_EXPORT_MAX_ROWS,
  GIFT_VOUCHER_TENDER,
  OFFLINE_SYNC_TENDERS,
  ON_ACCOUNT_TENDER,
  STORE_CREDIT_TENDER,
  RECEIVED_PAYMENT_STATUSES,
  computeSplitShare,
  splitState,
  type PaymentRowStatus,
  type SplitRefusal,
  type SplitShare,
  type SplitState,
} from '@ocopus/domain';
import type {
  PaymentListResponseDto,
  PaymentRefundListResponseDto,
} from './dto/payment-finance.dto';
import { foldPaymentSummary, toMinorUnits } from './payment-summary';
import { type OfflineContext } from 'src/lib/sync/offline-context';
import type {
  InstantSalePayments,
  InstantSaleSettle,
  InstantSaleTenders,
} from 'src/lib/orders/instant-sale';
import {
  type ReturnRefundOutcome,
  type ReturnRefundRequest,
  type ReturnRefunds,
} from 'src/lib/orders/returns';
import { RETURN_CREDIT_TENDER } from 'src/lib/orders/return-credit';
import {
  withoutVoucherCodes,
  lockVoucher,
  lockWallet,
  voucherHashOf,
} from 'src/lib/stored-value';
import { lockCustomerForCredit } from 'src/lib/receivables';
// From its file, not the barrel: specs stub 'src/lib/common'.
import { requestFingerprint as paymentFingerprint } from 'src/lib/common/utils/idempotency.util';
import {
  SETTLED_PAYMENT_STATUSES,
  assertNoArmedGatewayAttempt,
  clearGatewayAttempts,
  closedSelfReportIdempotencyKey,
  invoicedAtStamp,
  supplyTimeStamp,
  netSettled,
  recomputeOrderPaymentState,
  refundedOn,
  roundMoney,
  selfReportIdempotencyKey,
  sumMoney,
  supersedePendingSelfReport,
  paymentTip,
  tipFromRequest,
} from 'src/lib/payments';
import type { Payment, Prisma } from '@prisma/client';
import { sealContact } from 'src/lib/crypto';
import { Cron, CronExpression } from '@nestjs/schedule';
import { RefundRestockService } from 'src/modules/inventory';
import {
  PAYMENT_LOYALTY,
  type PaymentLoyalty,
} from 'src/lib/loyalty/payment-loyalty';
import { CronLock } from 'src/lib/locks';
import { RazorpayService } from './razorpay/razorpay.service';
import { StripeGateway } from './gateways/stripe.gateway';
import { EventEmitter2 } from '@nestjs/event-emitter';
import {
  applyPaymentTx,
  assertDrawerReadyForCash,
  assertInstantSaleTender,
  assertManualMethod,
  assertPayable,
  cashChangeOf,
  cashFallsShort,
  cashIntoDrawer,
  createPayment,
  isIdempotencyConflict,
  lockAndReadOrder,
  offlineIdConflict,
  splitOrderInput,
  splitPriorPayments,
  splitRequestOf,
  taxDetailsFor,
  type CreatePaymentDeps,
  type PaymentRequestContext,
  type PaymentTxDeps,
  type PaymentTxOutcome,
} from './tenders';
import * as refunds from './refunds';
import type {
  FiguredPayment,
  ReconcileTally,
  RefundDeps,
  RefundListPage,
  RefundPromotionsInput,
  RefundRequestContext,
} from './refunds';
import {
  emitOrderMoneyChanged,
  OrderMoneyChangedEvent,
  type OrderMoneyChangeCause,
} from 'src/lib/events/order.events';

export type { RefundFigures } from './refunds';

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

export type {
  PaymentRequestContext,
  PaymentTxOutcome,
  StoredValueSpend,
} from './tenders';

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
   * Loyalty and coupons on a settled refund, inside the refund's
   * transaction (BE-CUS-21; `refunds/refund-side-effects.ts`). The refund
   * code calls it through the facade (a spec stubs it here).
   */
  private settleRefundPromotionsTx(
    tx: Prisma.TransactionClient,
    input: RefundPromotionsInput,
  ): Promise<void> {
    return refunds.settleRefundPromotionsTx(
      { loyalty: this.loyalty, logger: this.logger },
      tx,
      input,
    );
  }

  /** The refund code's collaborators (`refunds/`), built per call. */
  private refundDeps(): RefundDeps {
    return {
      prisma: this.prisma,
      cashDrawer: this.cashDrawerService,
      razorpay: this.razorpayService,
      stripe: this.stripeGateway,
      restock: this.restock,
      logger: this.logger,
      notifyRefund: (businessId, ref) =>
        this.notifyOrderChanged(businessId, ref, 'refund'),
      drawerWarningFor: (businessId, drawerRecorded) =>
        this.drawerWarningFor(businessId, drawerRecorded, 'refund'),
      settlePromotions: (tx, input) => this.settleRefundPromotionsTx(tx, input),
    };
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
   * payment with the same key (`tenders/create-payment.ts`); a spec reads it
   * here.
   */
  private isIdempotencyConflict(error: unknown): boolean {
    return isIdempotencyConflict(error);
  }

  // ── Split bill (QA P2-1): rules in tenders/split-share.ts ─────────────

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
    const input = splitOrderInput(order);
    const prior = await splitPriorPayments(
      this.prisma,
      businessId,
      dto.orderId,
    );
    const state = splitState(input, prior);
    if (!dto.split) return { state, share: null, refusal: null };
    const outcome = computeSplitShare(input, prior, splitRequestOf(dto.split));
    return 'code' in outcome
      ? { state, share: null, refusal: outcome.code }
      : { state, share: outcome.share, refusal: null };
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
    return createPayment(this.createPaymentDeps(), {
      businessId,
      staffId,
      dto,
      context,
      offline,
    });
  }

  /** The transaction body's collaborators (`tenders/apply-payment-tx.ts`). */
  private paymentTxDeps(): PaymentTxDeps {
    return {
      cashDrawer: this.cashDrawerService,
      assignInvoiceNumber: (tx, businessId, order) =>
        this.assignInvoiceNumber(tx, businessId, order),
      earnOnSettlement: (tx, businessId, order) =>
        this.earnOnSettlementTx(tx, businessId, order),
    };
  }

  /** `createPayment`'s collaborators (`tenders/create-payment.ts`). */
  private createPaymentDeps(): CreatePaymentDeps {
    return {
      prisma: this.prisma,
      tx: this.paymentTxDeps(),
      notifyPayment: (businessId, orderId) =>
        this.notifyOrderChanged(businessId, { orderId }, 'payment'),
      drawerWarningFor: (businessId, drawerRecorded) =>
        this.drawerWarningFor(businessId, drawerRecorded, 'payment'),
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
      const order = await lockAndReadOrder(tx, payment.orderId, businessId);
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
      const order = await lockAndReadOrder(tx, payment.orderId, businessId);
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
    return offlineIdConflict();
  }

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
    for (const t of settle.payments) assertInstantSaleTender(t, offline);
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
      await assertDrawerReadyForCash(this.cashDrawerService, {
        businessId,
        lateCash: settle.lateCash,
        context,
      });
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
      const outcome = await applyPaymentTx(this.paymentTxDeps(), tx, {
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
   * The cashier-facing warning for cash that reached no drawer (load
   * benchmark #5). Only asked when the drawer append returned false; runs
   * after the commit and never throws, so it can't fail a recorded payment.
   */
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

  /** RX-48: stored value goes back where it came from (`refunds/`). */
  static assertStoredValueRefund(
    paymentMethod: string,
    refundMethod: string,
  ): void {
    refunds.assertStoredValueRefund({ paymentMethod, refundMethod });
  }

  /** AG-02 / RX-31: app and on-account bills go back the way they came. */
  static assertRefundMethod(paymentMethod: string, refundMethod: string): void {
    refunds.assertRefundMethod({ paymentMethod, refundMethod });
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
      assertManualMethod(p.method);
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
      // CH-FX1: rounded, and 0 = not stated, as for a single payment.
      if (cashFallsShort(p)) {
        throw new BadRequestException(
          'Cash received is less than payment amount',
        );
      }
    }

    const totalPaymentAmount = sumMoney(dto.payments.map((p) => p.amount));

    // Fast-path validation on a plain read; re-validated under the row lock.
    const preview = await this.prisma.order.findFirst({
      where: { id: dto.orderId, businessId, deletedAt: null },
    });
    if (!preview) {
      throw new NotFoundException('Order not found');
    }
    assertPayable(preview, totalPaymentAmount);
    // QA P0-3: cash portions need an open drawer, as a cash payment does.
    if (dto.payments.some((p) => p.method === 'cash')) {
      await assertDrawerReadyForCash(this.cashDrawerService, {
        businessId,
        lateCash: dto.lateCash,
        context,
      });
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
        const order = await lockAndReadOrder(tx, dto.orderId, businessId);
        const balanceDue = assertPayable(order, totalPaymentAmount);
        await assertNoArmedGatewayAttempt(tx, businessId, dto.orderId);
        const newBalance = roundMoney(balanceDue - totalPaymentAmount);
        const newPaymentStatus = newBalance <= 0 ? 'paid' : 'partial';
        const taxDetails = taxDetailsFor(order.pricing);

        const createdPayments: Awaited<
          ReturnType<typeof this.prisma.payment.create>
        >[] = [];
        let drawerRecorded: boolean | undefined;
        let lateCashSessionId: string | undefined;
        for (const p of dto.payments) {
          const paymentNumber = generatePaymentNumber();

          // CH-FX1: rounded to the paisa (never 0.0999…), as for a single payment.
          const change =
            p.method === 'cash'
              ? (cashChangeOf(p.cashReceived, p.amount) ?? 0)
              : 0;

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
            const landed = await cashIntoDrawer(
              this.cashDrawerService,
              tx,
              { businessId, lateCash: dto.lateCash, context },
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

  /** Net money held by these payments: settled rows only, minus refunds. */
  private static netSettled(
    payments: Array<{ status: string; amount: unknown; refunds: unknown }>,
  ): number {
    return netSettled(payments);
  }

  /** ORD-4 / R13: the amount a refund records (`refunds/refund-amounts.ts`). */
  static normaliseRefundAmount(amount: unknown): number {
    return refunds.normaliseRefundAmount(amount);
  }

  /**
   * Refund a payment (`refunds/process-refund.ts`).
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
    context?: RefundRequestContext,
  ) {
    return refunds.processRefund(this.refundDeps(), {
      businessId,
      paymentId,
      staffId,
      dto: body,
      context,
    });
  }

  // ── ORD-4: line returns (the RETURN_REFUNDS port) ──────────────────────

  /** A return refund's credit-note split (`refunds/refund-amounts.ts`). */
  static creditNoteSplit(
    creditNoteAmount: number,
    amount: number,
    taxable: number,
    tax: number,
  ): { creditNoteTaxable: number; creditNoteTax: number } {
    return refunds.creditNoteSplit(creditNoteAmount, amount, taxable, tax);
  }

  /**
   * Give back a return's server-computed value (`refunds/return-refund.ts`):
   * spread over the order's payments, one completed refund per payment
   * touched and ONE GST credit note for the whole return on the first of
   * them (QA-F1 RCP-5). All in `tx`, under the caller's order lock.
   */
  async refundReturnTx(
    tx: Prisma.TransactionClient,
    req: ReturnRefundRequest,
  ): Promise<ReturnRefundOutcome> {
    return refunds.refundReturnTx(this.refundDeps(), tx, req);
  }

  /** ORD-5 / RX-31 / RX-48: the method one payment of a return takes. */
  static returnRefundMethodFor(
    paymentMethod: string,
    refundMethod: string,
  ): string {
    return refunds.returnRefundMethodFor({ paymentMethod, refundMethod });
  }

  /** ORD-5: return credit goes back as credit, never as money. */
  static creditRefundAsCredit(): UnprocessableEntityException {
    return refunds.creditRefundAsCredit();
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

  /** QA P2-13: a refund handed back in cash for a payment that took none. */
  static isCashRefundOfNonCash(
    paymentMethod: string,
    refundMethod: string,
  ): boolean {
    return refunds.isCashRefundOfNonCash({ paymentMethod, refundMethod });
  }

  /** QA P2-13: the warning a cash refund of a non-cash payment returns. */
  static cashForNonCashWarning(paidBy: string) {
    return refunds.cashForNonCashWarning(paidBy);
  }

  /**
   * Refund reconciler: finish gateway refunds left `pending` whose lease has
   * expired (`refunds/reconcile-refunds.ts`).
   */
  @Cron(CronExpression.EVERY_10_MINUTES)
  @CronLock('payments:refund-reconciler', { ttlMs: 9 * 60 * 1000 })
  async reconcilePendingRefunds(): Promise<ReconcileTally> {
    return refunds.reconcilePendingRefunds(this.refundDeps());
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
      const order = await lockAndReadOrder(tx, report.orderId, businessId);

      // Fresh read of the report under the order lock (customer edits change
      // the amount, and are pinned below by updatedAt).
      const current = await tx.payment.findFirst({
        where: { id: paymentId, businessId, deletedAt: null },
      });
      if (!current || current.status !== 'pending') {
        throw new ConflictException('Payment has already been processed');
      }
      const amount = Number(current.amount);
      const balanceDue = assertPayable(order, amount);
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

  /** Refund figures per payment (`refunds/refund-queries.ts`, BE-FIN-25). */
  private refundFigures(
    businessId: string,
    payments: ReadonlyArray<FiguredPayment>,
  ): Promise<Map<string, refunds.RefundFigures>> {
    return refunds.refundFigures(this.prisma, businessId, payments);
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
        ...(figures.get(p.id) ?? refunds.NO_REFUNDS),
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
      const order = await lockAndReadOrder(tx, payment.orderId, businessId);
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
    options?: RefundListPage,
  ): Promise<PaymentRefundListResponseDto> {
    return refunds.getRefunds(this.prisma, {
      businessId,
      paymentId,
      limit: options?.limit,
      offset: options?.offset,
    });
  }
}
