import type { BusinessId, OrderId, PaymentId, UserId } from '@ocopus/domain';
import {
  Inject,
  Injectable,
  Logger,
  Optional,
  type ConflictException,
  type UnprocessableEntityException,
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
import type { PaymentSummary } from './interfaces';
import { TaxService } from 'src/modules/tax';
import { CashDrawerService, type DrawerWarning } from 'src/modules/cash-drawer';
import type {
  PaymentListResponseDto,
  PaymentRefundListResponseDto,
} from './dto/payment-finance.dto';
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
import { roundMoney } from 'src/lib/payments';
import type { Prisma } from '@prisma/client';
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
  createPayment,
  createSplitPayment,
  isIdempotencyConflict,
  offlineIdConflict,
  prepareInstantSale,
  recordInstantSaleTx,
  type CreatePaymentDeps,
  type InstantSaleRecord,
  type PaymentRequestContext,
  type PaymentTxDeps,
  type SettlingOrder,
  type SplitPaymentDeps,
  type SplitPaymentRequest,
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
import * as verification from './verification';
import type {
  MoneyChangeRef,
  SelfReportActorContext,
  SelfReportDecision,
  UpiDecision,
  VerificationDeps,
} from './verification';
import * as queries from './queries';
import type {
  ContactVisibility,
  OrderPaymentsQuery,
  PaymentLookup,
  PaymentExportQuery,
  PaymentListQuery,
  PaymentQueryDeps,
  PaymentSummaryQuery,
  SplitPreview,
  SplitPreviewRequest,
  SummaryRange,
} from './queries';
import { softDeletePayment, type VoidPaymentContext } from './records';
import {
  emitOrderMoneyChanged,
  OrderMoneyChangedEvent,
  type OrderMoneyChangeCause,
} from 'src/lib/events/order.events';

export type { RefundFigures } from './refunds';
export type { ListWindow, PaymentExportRow } from './queries';

/** QA-5: what a rider recorded at the door (`recordDeliveryCollection`). */
export interface DeliveryCollectionInput {
  orderId: OrderId;
  deliveryId: string;
  driverId: string | null;
  method: 'cash' | 'upi';
  /** Server-validated against the balance due by the caller and here. */
  amount: number;
  /** One per collection (the rider page's queue resends it). */
  idempotencyKey: string;
}

/** Where a rider's request came from (audit). */
export interface DeliveryCollectionOrigin {
  ipAddress?: string;
  userAgent?: string;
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

  /** The verification code's collaborators (`verification/`). */
  private verificationDeps(): VerificationDeps {
    return {
      prisma: this.prisma,
      tx: this.paymentTxDeps(),
      notify: (businessId, ref, cause) =>
        this.notifyOrderChanged(businessId, ref, cause),
    };
  }

  /** The reads' collaborators (`queries/`). */
  private queryDeps(): PaymentQueryDeps {
    return {
      prisma: this.prisma,
      refundFigures: (businessId, payments) =>
        this.refundFigures(businessId, payments),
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
    businessId: BusinessId,
    order: SettlingOrder,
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
    businessId: BusinessId,
    ref: MoneyChangeRef,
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
    businessId: BusinessId,
    order: SettlingOrder,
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
   * when a split is given, the share the next payment would cover
   * (`queries/payment-reads.ts`). Reads only.
   */
  async previewSplit(
    businessId: BusinessId,
    dto: SplitPreviewRequest,
  ): Promise<SplitPreview> {
    return queries.previewSplit(this.queryDeps(), businessId, dto);
  }

  /**
   * `POST …/payments` (`tenders/create-payment.ts`). OFF-03a: `offline` is
   * a payment replayed from a device (built by the sync endpoint from a
   * verified command, never from a body): the device's payment id, its
   * capture time, the per-device cash cap, and the `sync_commands` row
   * written in the payment transaction.
   */
  async createPayment(
    businessId: BusinessId,
    staffId: UserId,
    dto: CreatePaymentDto,
    context?: PaymentRequestContext,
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

  /** `createSplitPayment`'s collaborators (`tenders/split-payment.ts`). */
  private splitPaymentDeps(): SplitPaymentDeps {
    return {
      ...this.createPaymentDeps(),
      isIdempotencyConflict: (error) => this.isIdempotencyConflict(error),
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
    businessId: BusinessId,
    input: DeliveryCollectionInput,
    origin?: DeliveryCollectionOrigin,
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
    businessId: BusinessId,
    deliveryId: string,
    key: string,
  ) {
    return queries.findDeliveryCollection(this.queryDeps(), {
      businessId,
      idempotencyKey: PaymentService.deliveryCollectionKey(deliveryId, key),
    });
  }

  // ── Payments › UPI to verify (OFF-06, brief §8.2, BE-OFF-11) ─────────

  /**
   * UPI payments a till recorded offline, newest first (200): by default
   * the unverified ones (`verification/upi-to-verify.ts`). MANAGER+.
   */
  async listUpiToVerify(
    businessId: BusinessId,
    status?: UpiVerificationFilter,
  ): Promise<UpiVerificationListResponseDto> {
    return verification.listUpiToVerify(
      this.verificationDeps(),
      businessId,
      status ?? 'unverified',
    );
  }

  /**
   * The UPI arrived: `unverified` → `verified` (`verification/upi-decisions.ts`).
   * 409 `UPI_VERIFICATION_NOT_PENDING` when another manager decided first.
   */
  async confirmUpiPayment(
    businessId: BusinessId,
    paymentId: PaymentId,
    userId: UserId,
  ): Promise<UpiVerificationResultDto> {
    const decision: UpiDecision = { businessId, paymentId, userId };
    return verification.confirmUpiPayment(this.verificationDeps(), decision);
  }

  /**
   * The UPI never arrived: `unverified` → `disputed`; the payment stops
   * counting toward the order (`verification/upi-decisions.ts`).
   */
  async disputeUpiPayment(
    businessId: BusinessId,
    paymentId: PaymentId,
    userId: UserId,
    note?: string,
  ): Promise<UpiVerificationResultDto> {
    const decision: UpiDecision = { businessId, paymentId, userId, note };
    return verification.disputeUpiPayment(this.verificationDeps(), decision);
  }

  /** OFF-03a: a client-minted payment id already taken (deliberately generic). */
  static offlineIdConflict(): ConflictException {
    return offlineIdConflict();
  }

  // ── Instant sale (ORD-3): tenders/instant-sale.ts ────────────────────

  /** ORD-3: the instant sale's checks before its transaction opens. */
  async prepareInstantSale(
    businessId: BusinessId,
    settle: InstantSaleSettle,
    context?: PaymentRequestContext,
    offline?: OfflineContext,
  ): Promise<void> {
    return prepareInstantSale(
      { prisma: this.prisma, cashDrawer: this.cashDrawerService },
      { businessId, settle, context, offline },
    );
  }

  /**
   * ORD-3: record an instant sale's tenders inside the order's create
   * transaction, each through the same body as `createPayment`.
   */
  async recordInstantSaleTx(
    tx: Prisma.TransactionClient,
    p: InstantSaleRecord,
  ): Promise<InstantSaleTenders> {
    return recordInstantSaleTx(this.paymentTxDeps(), tx, p);
  }

  /**
   * ORD-3: after the instant sale committed: open screens hear the money
   * change, and the cashier gets the warning when cash reached no drawer.
   * Never throws.
   */
  async afterInstantSale(
    businessId: BusinessId,
    orderId: OrderId,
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
    businessId: BusinessId,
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

  /** `POST …/payments/split` (`tenders/split-payment.ts`). */
  async createSplitPayment(
    businessId: BusinessId,
    staffId: UserId,
    dto: CreateSplitPaymentDto,
    context?: PaymentRequestContext,
  ) {
    const req: SplitPaymentRequest = { businessId, staffId, dto, context };
    return createSplitPayment(this.splitPaymentDeps(), req);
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
    businessId: BusinessId,
    paymentId: PaymentId,
    staffId: UserId,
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
    businessId: BusinessId,
    orderId: OrderId,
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
   * Staff confirmation of a customer's self-reported payment, pinned to the
   * version staff looked at (`verification/self-report.ts`).
   */
  async confirmSelfReportedPayment(
    businessId: BusinessId,
    paymentId: PaymentId,
    staffId: UserId,
    expectedUpdatedAt: string,
    context?: SelfReportActorContext,
  ) {
    const pinned = { businessId, paymentId, staffId, expectedUpdatedAt };
    const d: SelfReportDecision = { ...pinned, context };
    return verification.confirmSelfReportedPayment(this.verificationDeps(), d);
  }

  /**
   * Staff rejection of a customer's self-reported payment (no money arrived;
   * `verification/self-report.ts`). The order is not touched.
   */
  async rejectSelfReportedPayment(
    businessId: BusinessId,
    paymentId: PaymentId,
    staffId: UserId,
    expectedUpdatedAt: string,
    reason?: string,
    context?: SelfReportActorContext,
  ) {
    const pinned = { businessId, paymentId, staffId, expectedUpdatedAt };
    const d: SelfReportDecision = { ...pinned, reason, context };
    return verification.rejectSelfReportedPayment(this.verificationDeps(), d);
  }

  /** Refund figures per payment (`refunds/refund-queries.ts`, BE-FIN-25). */
  private refundFigures(
    businessId: BusinessId,
    payments: ReadonlyArray<FiguredPayment>,
  ): Promise<Map<string, refunds.RefundFigures>> {
    return refunds.refundFigures(this.prisma, businessId, payments);
  }

  /** An order's payments and the money they hold (`queries/`). */
  async getPaymentsByOrder(
    businessId: BusinessId,
    orderId: OrderId,
    options?: ContactVisibility,
  ) {
    const revealContact = options?.revealContact;
    const q: OrderPaymentsQuery = { businessId, orderId, revealContact };
    return queries.getPaymentsByOrder(this.queryDeps(), q);
  }

  /** One payment with its order and who took it (`queries/`). */
  async getPaymentById(
    businessId: BusinessId,
    paymentId: PaymentId,
    options?: ContactVisibility,
  ) {
    const lookup: PaymentLookup = { businessId, paymentId };
    return queries.getPaymentById(this.queryDeps(), {
      ...lookup,
      revealContact: options?.revealContact,
    });
  }

  /** Initials only ("Rohit Kushwaha" → "R. K."), for the STAFF view. */
  static maskName(name: unknown): string | null {
    return queries.maskName(name);
  }

  /**
   * Payment list for the finance page (BE-FIN-04, -05, -25;
   * `queries/payment-list.ts`); `scope: 'own_shift'` forces the caller's own
   * payments in their shift window and masks customers. Missing (or an
   * explicit `null` from an untyped caller) options read as "no filters";
   * `limit: 0` reads as 1 (CH-FX3, `clampServicePage`).
   */
  async getPayments(
    businessId: BusinessId,
    options?: PaymentListQuery,
  ): Promise<PaymentListResponseDto> {
    return queries.getPayments(this.queryDeps(), businessId, options ?? {});
  }

  /** One audit row for a finance export (BE-FIN-30). */
  recordExport(e: FinanceExportAudit): Promise<void> {
    return recordExportAudit(this.prisma, e);
  }

  /**
   * Every payment matching an export's filters, read in pages (BE-FIN-16;
   * `queries/payment-export.ts`); 413 `EXPORT_TOO_LARGE` above the cap.
   */
  async exportPayments(businessId: BusinessId, options: PaymentExportQuery) {
    return queries.exportPayments(this.queryDeps(), businessId, options);
  }

  /**
   * Resolve the summary window: `from`/`to`, else `date` or `period`, else
   * today, in the business timezone (`queries/payment-summary-query.ts`).
   */
  static summaryRange(
    query: PaymentSummaryQuery,
    timeZone: string,
    now?: Date,
  ): SummaryRange {
    return queries.summaryRange(query, timeZone, now ?? new Date());
  }

  /** Cash-basis payment summary (BE-FIN-10, D2; `queries/`). */
  async getPaymentSummary(
    businessId: BusinessId,
    query?: PaymentSummaryQuery,
  ): Promise<{ summary: PaymentSummary }> {
    return queries.getPaymentSummary(this.queryDeps(), businessId, query ?? {});
  }

  /** A payment's receipt, with the business's name and contact. */
  async generateReceipt(businessId: BusinessId, paymentId: PaymentId) {
    return queries.generateReceipt(this.queryDeps(), { businessId, paymentId });
  }

  /**
   * Soft-delete a payment row that holds nothing (ORD-17; RX-31 receipts on
   * account keep it; `records/void-payment.ts`).
   */
  async softDelete(
    businessId: BusinessId,
    paymentId: PaymentId,
    staffId: UserId,
    context?: VoidPaymentContext,
  ) {
    return softDeletePayment(
      {
        prisma: this.prisma,
        notifyVoid: (id, orderId) =>
          this.notifyOrderChanged(id, { orderId }, 'payment_void'),
      },
      { businessId, paymentId, staffId, context },
    );
  }

  async getRefunds(
    businessId: BusinessId,
    paymentId: PaymentId,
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
