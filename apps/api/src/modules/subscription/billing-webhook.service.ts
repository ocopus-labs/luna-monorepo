import {
  Inject,
  Injectable,
  Logger,
  OnModuleInit,
  Optional,
} from '@nestjs/common';
import { BILLING_GATEWAY, type BillingGateway } from './billing-gateway';
import { FakeBillingGateway } from './fake-billing-gateway';
import { EventEmitter2 } from '@nestjs/event-emitter';
import type { Prisma, Subscription } from '@prisma/client';
import { planSlugToTier } from '@ocopus/domain';
import { PrismaService } from '../prisma/prisma.service';
import {
  billingConfig,
  DAY_MS,
  LIVE_STATUSES,
  mrrOfRow,
  recordMrr,
} from 'src/lib/billing';
import { SubscriptionPlanChangedEvent } from 'src/lib/events/subscription.events';
import {
  SubscriptionService,
  carryBillingDetails,
} from './subscription.service';
import { DodoOrderSettlement } from './dodo/dodo-order-settlement';
import { BillingNoticeService } from './billing-notice.service';
import {
  PlatformInvoiceIssueError,
  PlatformInvoiceService,
} from '../platform-invoice';
import {
  CreditNoteError,
  gatewaySubscriptionIdOf,
  hasGatewaySubscription,
} from 'src/lib/billing';
import {
  RZP_BILLING_PROVIDER,
  RzpBillingWebhookService,
} from './razorpay/rzp-billing-webhook.service';

type Tx = Prisma.TransactionClient;

/** A Dodo webhook body after signature verification. */
export interface DodoEventPayload {
  business_id?: string;
  type: string;
  /** ISO time the event was generated: the ordering key (§5 step 3). */
  timestamp: string;
  data: Record<string, unknown> & {
    payload_type?: string;
    subscription_id?: string;
    payment_id?: string;
    product_id?: string;
    status?: string;
    metadata?: Record<string, string>;
    customer?: { customer_id?: string; email?: string; name?: string };
  };
}

export type WebhookStatus =
  | 'processing'
  | 'processed'
  | 'ignored'
  | 'stale'
  | 'failed'
  | 'needs_attention';

/** `processing`: another worker holds the claim (the caller answers 409). */
export type WebhookOutcome = Exclude<WebhookStatus, 'failed'>;

/**
 * Nothing will change on a retry (no matching subscription or plan, missing
 * metadata, a second live Dodo subscription for one business). Recorded as
 * `needs_attention` and acknowledged (200), so Dodo stops retrying and the
 * admin queue (pa13) shows the reason — never silently "processed"
 * (BE-PA-34).
 */
/** Our claim on the event was taken over; the other holder applies it. */
class ClaimLostError extends Error {
  constructor() {
    super('webhook claim lost');
    this.name = 'ClaimLostError';
  }
}

export class PermanentWebhookError extends Error {
  constructor(public readonly reason: string) {
    super(reason);
    this.name = 'PermanentWebhookError';
  }
}

/** Handler runs before an event is parked as needs_attention. */
export const MAX_WEBHOOK_ATTEMPTS = 8;
/** Backoff for our own retry job, by attempt number (minutes). */
const RETRY_DELAY_MINUTES = [1, 4, 16, 60, 180, 360, 720];
/** A `processing` claim older than this is taken to have died. */
const STALE_CLAIM_MS = 5 * 60 * 1000;

const SUBSCRIPTION_EVENTS = new Set([
  'subscription.active',
  'subscription.renewed',
  'subscription.updated',
  'subscription.past_due',
  'subscription.on_hold',
  'subscription.plan_changed',
  'subscription.cancelled',
  'subscription.expired',
  'subscription.failed',
  'subscription.paused',
  'subscription.unpaused',
]);

/** Events that would make a terminal row live again (BE-PA-07). */
const REVIVING_EVENTS = new Set([
  'subscription.active',
  'subscription.renewed',
  'subscription.updated',
  'subscription.plan_changed',
  'subscription.unpaused',
  'subscription.past_due',
  'subscription.on_hold',
]);

const TERMINAL = new Set(['canceled', 'expired', 'failed']);

interface ApplyResult {
  status: WebhookOutcome;
  reason?: string;
  businessId?: string | null;
  /** Post-commit side effects. */
  notice?: { kind: 'payment_failed' | 'on_hold'; subscriptionId: string };
  planChanged?: { from: string; to: string; isUpgrade: boolean };
  /** Our GST invoice or credit note issued in this transaction (emailed after commit). */
  documentId?: string;
}

function str(v: unknown): string | null {
  return typeof v === 'string' && v ? v : null;
}
function date(v: unknown): Date | null {
  const s = str(v);
  if (!s) return null;
  const d = new Date(s);
  return Number.isNaN(d.getTime()) ? null : d;
}
function int(v: unknown): number | null {
  const n = typeof v === 'number' ? v : Number(v);
  return Number.isFinite(n) ? Math.round(n) : null;
}

/**
 * Dodo webhook processing for platform billing (platform-admin brief §5).
 *
 * 1. `claim` atomically takes the event (`INSERT … ON CONFLICT DO UPDATE …
 *    WHERE status IN ('failed') OR stale processing RETURNING id`): two
 *    identical deliveries can't both run the handler.
 * 2. `process` runs the handler in **one transaction** with the state
 *    change, the MRR ledger row, the payment mirror row, `last_event_at`
 *    and the event's final status. Cache invalidation and emails run after
 *    commit.
 * 3. Ordering: an event older than the row's `last_event_at` is `stale` and
 *    changes nothing (each delivery carries Dodo's latest state, so a newer
 *    one has already applied it); a terminal row is never revived.
 * 4. Matching is by Dodo subscription id, then `metadata.restaurant_id` for
 *    an activation; never by user.
 *
 * The retry job and the admin Retry re-run `process` from the stored
 * payload, so a retry is the handler, not a status flip (BE-PA-14).
 */
@Injectable()
export class BillingWebhookService implements OnModuleInit {
  private readonly logger = new Logger(BillingWebhookService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly lifecycle: SubscriptionService,
    private readonly orderSettlement: DodoOrderSettlement,
    @Optional() private readonly notices?: BillingNoticeService,
    @Optional() private readonly eventEmitter?: EventEmitter2,
    @Optional()
    @Inject(BILLING_GATEWAY)
    private readonly gateway?: BillingGateway,
    @Optional() private readonly invoices?: PlatformInvoiceService,
    @Optional() private readonly rzp?: RzpBillingWebhookService,
  ) {}

  /**
   * Who collected a payment event: the fake only for its own synthetic
   * events (`business_id: 'fake'`) while the fake is the gateway, so a real
   * Dodo delivery is never mistaken for one.
   */
  private gatewayOf(payload: DodoEventPayload): 'dodo' | 'fake' {
    return this.gateway?.kind === 'fake' && payload.business_id === 'fake'
      ? 'fake'
      : 'dodo';
  }

  /** BE-INV-06: we invoice unless the collecting gateway is merchant of record. */
  private issuesOwnInvoice(kind: 'dodo' | 'fake'): boolean {
    if (kind === 'fake') return this.gateway?.issuesOwnInvoices ?? false;
    return !billingConfig().merchantOfRecord;
  }

  /** e2e: the fake gateway delivers its events through this handler. */
  onModuleInit() {
    if (this.gateway instanceof FakeBillingGateway) {
      this.logger.warn('BILLING_GATEWAY=fake: Dodo is simulated (e2e only)');
      this.gateway.connect(
        (eventId, payload) => this.ingest(eventId, payload),
        async (productId) => {
          const plan = await this.prisma.subscriptionPlan.findUnique({
            where: { dodoProductId: productId },
            select: { priceMonthly: true },
          });
          return plan ? Math.round(Number(plan.priceMonthly) * 100) : 0;
        },
      );
    }
  }

  // ── Claim ──────────────────────────────────────────────────────────────

  async claim(
    eventId: string,
    payload: DodoEventPayload,
    now = new Date(),
  ): Promise<
    | { kind: 'claimed'; id: string }
    | { kind: 'done'; status: string }
    | { kind: 'in_flight' }
  > {
    const eventAt = date(payload.timestamp);
    const subId = str(payload.data?.subscription_id);
    const staleBefore = new Date(now.getTime() - STALE_CLAIM_MS);
    const rows = await this.prisma.$queryRaw<{ id: string }[]>`
      INSERT INTO "webhook_events"
        ("id", "provider", "event_type", "event_id", "payload", "status",
         "attempts", "event_timestamp", "dodo_subscription_id",
         "gateway_subscription_id", "created_at", "updated_at")
      VALUES
        (gen_random_uuid()::text, 'dodo', ${payload.type}, ${eventId},
         ${JSON.stringify(payload)}::jsonb, 'processing', 1,
         ${eventAt}::timestamp, ${subId}, ${subId}, ${now}::timestamp,
         ${now}::timestamp)
      ON CONFLICT ("provider", "event_id") DO UPDATE
        SET "status" = 'processing',
            "attempts" = "webhook_events"."attempts" + 1,
            "updated_at" = ${now}::timestamp
        WHERE "webhook_events"."status" = 'failed'
           OR ("webhook_events"."status" = 'processing'
               AND "webhook_events"."updated_at" < ${staleBefore}::timestamp)
      RETURNING "id"`;
    if (rows.length > 0) return { kind: 'claimed', id: rows[0].id };

    const existing = await this.prisma.webhookEvent.findUnique({
      where: { provider_eventId: { provider: 'dodo', eventId } },
      select: { status: true },
    });
    if (!existing || existing.status === 'processing') {
      return { kind: 'in_flight' };
    }
    return { kind: 'done', status: existing.status };
  }

  /**
   * Re-claim a stored event for our retry job or the admin Retry (pa14).
   * `force` lets an admin re-run a `needs_attention` event after fixing the
   * cause. Returns false when someone else holds it. `tx` claims inside the
   * caller's transaction, so the admin Retry commits the claim and its audit
   * row together (CH-4c).
   */
  async reclaim(
    id: string,
    opts: { force?: boolean; now?: Date; tx?: Prisma.TransactionClient } = {},
  ): Promise<boolean> {
    const now = opts.now ?? new Date();
    const statuses = opts.force ? ['failed', 'needs_attention'] : ['failed'];
    const db = opts.tx ?? this.prisma;
    const claimed = await db.webhookEvent.updateMany({
      where: {
        id,
        OR: [
          { status: { in: statuses } },
          {
            status: 'processing',
            updatedAt: { lt: new Date(now.getTime() - STALE_CLAIM_MS) },
          },
        ],
      },
      data: { status: 'processing', attempts: { increment: 1 } },
    });
    return claimed.count === 1;
  }

  // ── Process ────────────────────────────────────────────────────────────

  /**
   * Run the handler for a claimed event. Resolves with the final status;
   * rejects (after recording `failed`) on a transient error so the caller
   * can answer 500 and Dodo retries.
   */
  async process(id: string, now = new Date()): Promise<WebhookOutcome> {
    const event = await this.prisma.webhookEvent.findUnique({ where: { id } });
    if (!event) throw new Error(`webhook event ${id} not found`);
    // One retry path for the admin queue (pa14): a Razorpay billing event
    // runs its own pipeline, never Dodo's handler.
    if (event.provider === RZP_BILLING_PROVIDER) {
      if (!this.rzp) throw new Error('Razorpay billing pipeline unavailable');
      return this.rzp.process(id, now);
    }
    const payload = event.payload as unknown as DodoEventPayload;
    let result: ApplyResult;

    try {
      // Customer order payments settle in their own (order-locked)
      // transaction; they aren't platform billing.
      if (
        payload.type === 'payment.succeeded' &&
        payload.data?.metadata?.payment_type === 'customer_order'
      ) {
        await this.orderSettlement.settle(
          payload.data.metadata,
          str(payload.data.payment_id) ?? undefined,
          payload.data,
        );
        await this.finish(id, { status: 'processed' }, now);
        return 'processed';
      }

      result = await this.prisma.$transaction(async (tx) => {
        // Fence: only the holder of this claim may commit. A worker whose
        // claim was taken over (stalled > 5 min) finds attempts moved on and
        // aborts, so the handler can't apply twice.
        const fence = await tx.webhookEvent.updateMany({
          where: { id, status: 'processing', attempts: event.attempts },
          data: { nextAttemptAt: null },
        });
        if (fence.count !== 1) throw new ClaimLostError();
        const r = await this.apply(tx, payload, now);
        await tx.webhookEvent.update({
          where: { id },
          data: {
            status: r.status,
            processedAt: now,
            errorMessage: r.reason ?? null,
            businessId: r.businessId ?? undefined,
            nextAttemptAt: null,
          },
        });
        return r;
      });
    } catch (error) {
      if (error instanceof ClaimLostError) {
        this.logger.warn(`Webhook ${id}: claim taken over, not applied here`);
        return 'processing';
      }
      if (error instanceof PermanentWebhookError) {
        await this.finish(
          id,
          { status: 'needs_attention', reason: error.reason },
          now,
        );
        // Admin alert: grep-able, structured, no PII.
        this.logger.error(
          `BILLING_NEEDS_ATTENTION webhook=${id} type=${payload.type} reason="${error.reason}"`,
        );
        return 'needs_attention';
      }
      const attempts = event.attempts;
      const exhausted = attempts >= MAX_WEBHOOK_ATTEMPTS;
      const delay =
        RETRY_DELAY_MINUTES[
          Math.min(attempts, RETRY_DELAY_MINUTES.length) - 1
        ] ?? 1;
      // First line only: driver errors can echo argument values.
      const raw = error instanceof Error ? error.message : String(error);
      const message = raw.split(String.fromCharCode(10))[0].trim();
      await this.prisma.webhookEvent.update({
        where: { id },
        data: exhausted
          ? {
              status: 'needs_attention',
              errorMessage: `Retries exhausted: ${message}`.slice(0, 1000),
              nextAttemptAt: null,
            }
          : {
              status: 'failed',
              errorMessage: message.slice(0, 1000),
              nextAttemptAt: new Date(now.getTime() + delay * 60_000),
            },
      });
      if (exhausted) {
        this.logger.error(
          `BILLING_NEEDS_ATTENTION webhook=${id} type=${payload.type} reason="retries exhausted"`,
        );
        return 'needs_attention';
      }
      throw error;
    }
    // After commit and outside the try: a cache or email failure here must
    // not mark a committed event failed and re-run it.
    await this.afterCommit(result);
    return result.status;
  }

  private async finish(
    id: string,
    r: { status: WebhookOutcome; reason?: string },
    now: Date,
  ) {
    await this.prisma.webhookEvent.update({
      where: { id },
      data: {
        status: r.status,
        processedAt: now,
        errorMessage: r.reason ?? null,
        nextAttemptAt: null,
      },
    });
  }

  private async afterCommit(r: ApplyResult) {
    if (r.businessId) {
      await this.lifecycle.invalidateBusiness(r.businessId);
      if (r.planChanged) {
        // Open screens refetch the business context (socket relay).
        this.eventEmitter?.emit(
          'subscription.plan_changed',
          new SubscriptionPlanChangedEvent(
            r.businessId,
            'dodo',
            r.planChanged.from,
            r.planChanged.to,
            r.planChanged.isUpgrade,
          ),
        );
      }
    }
    if (r.documentId && this.notices) {
      try {
        await this.notices.notifyInvoice(r.documentId);
      } catch (err) {
        this.logger.warn(
          `Invoice email for ${r.documentId} not sent: ${err instanceof Error ? err.message : err}`,
        );
      }
    }
    if (r.notice && this.notices) {
      try {
        await this.notices.notifySubscription(
          r.notice.kind,
          r.notice.subscriptionId,
        );
      } catch (err) {
        this.logger.warn(
          `Billing notice ${r.notice.kind} not sent: ${err instanceof Error ? err.message : err}`,
        );
      }
    }
  }

  // ── Dispatch ───────────────────────────────────────────────────────────

  /** Exposed for tests: the handler body, given a transaction. */
  async apply(
    tx: Tx,
    payload: DodoEventPayload,
    now: Date,
  ): Promise<ApplyResult> {
    const type = payload.type;
    if (SUBSCRIPTION_EVENTS.has(type)) {
      return this.applySubscriptionEvent(tx, payload, now);
    }
    switch (type) {
      case 'payment.succeeded':
      case 'payment.failed':
        return this.applyPayment(tx, payload, now);
      case 'refund.succeeded':
        return this.applyRefund(tx, payload, now);
      case 'refund.failed':
        return { status: 'processed' };
      default:
        if (type.startsWith('dispute.')) {
          this.logger.error(
            `BILLING_DISPUTE type=${type} payment=${str(payload.data?.payment_id) ?? '-'}`,
          );
          return { status: 'processed' };
        }
        if (type.startsWith('dunning.')) return { status: 'processed' };
        return { status: 'ignored' };
    }
  }

  private async lockKey(tx: Tx, key: string) {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${key}))`;
  }

  private async applySubscriptionEvent(
    tx: Tx,
    payload: DodoEventPayload,
    now: Date,
  ): Promise<ApplyResult> {
    const { type, data } = payload;
    const subId = str(data.subscription_id);
    if (!subId) throw new PermanentWebhookError('missing subscription_id');
    const eventAt = date(payload.timestamp) ?? now;

    await this.lockKey(tx, `dodo-sub:${subId}`);
    let row = await tx.subscription.findUnique({
      where: { dodoSubscriptionId: subId },
    });

    if (!row) {
      if (type === 'subscription.failed') {
        // The first mandate failed before the subscription ever went live.
        return { status: 'processed' };
      }
      const status = str(data.status);
      const activates =
        type === 'subscription.active' ||
        ((type === 'subscription.updated' || type === 'subscription.renewed') &&
          status === 'active');
      if (!activates) {
        throw new PermanentWebhookError(
          `no subscription matches Dodo id for ${type}`,
        );
      }
      return this.activateNew(tx, payload, subId, eventAt, now);
    }

    // §5 step 3: older than what we've applied → stale, no change.
    if (row.lastEventAt && eventAt.getTime() < row.lastEventAt.getTime()) {
      return {
        status: 'stale',
        reason: `event ${eventAt.toISOString()} older than applied ${row.lastEventAt.toISOString()}`,
        businessId: row.businessId,
      };
    }
    // One business's billing state changes one event at a time (the MRR
    // ledger reads its latest row; checkout takes the same lock).
    if (row.businessId) await this.lockKey(tx, `billing:${row.businessId}`);

    // A terminal row never comes back and never touches the business's
    // current row (BE-PA-07): a late cancelled/expired/updated for an old
    // subscription must not end the one that replaced it. The only thing
    // left to do is end a kept paid period when Dodo says it has ended.
    if (TERMINAL.has(row.status)) {
      const ends =
        type === 'subscription.expired' ||
        (type === 'subscription.updated' && str(data.status) === 'expired');
      if (ends && row.status === 'canceled' && !row.endedAt) {
        await tx.subscription.update({
          where: { id: row.id },
          data: { endedAt: now, lastEventAt: eventAt },
        });
        if (row.businessId) {
          await this.lifecycle.ensureLiveRow(tx, row.businessId, now);
        }
        return { status: 'processed', businessId: row.businessId };
      }
      return {
        status: 'stale',
        reason: `row is ${row.status}; ${type} ignored`,
        businessId: row.businessId,
      };
    }

    const result = await this.transition(tx, row, payload, eventAt, now);
    row = await tx.subscription.findUnique({ where: { id: row.id } });
    if (row) {
      await tx.subscription.update({
        where: { id: row.id },
        data: { lastEventAt: eventAt },
      });
      // No-op when unchanged; compares with the ledger, not the row.
      await recordMrr(tx, {
        businessId: row.businessId,
        subscriptionId: row.id,
        after: mrrOfRow(row),
        currency: row.currency,
        occurredAt: eventAt,
        cause: type,
      });
    }
    return { ...result, businessId: row?.businessId ?? null };
  }

  /** Fields every subscription payload can refresh on the row. */
  private snapshotFields(data: DodoEventPayload['data']) {
    const fields: Prisma.SubscriptionUpdateInput = {};
    const start = date(data.previous_billing_date);
    const end = date(data.next_billing_date);
    if (start) fields.currentPeriodStart = start;
    if (end) fields.currentPeriodEnd = end;
    const amount = int(data.recurring_pre_tax_amount);
    if (amount !== null) fields.recurringAmountPaise = amount;
    const currency = str(data.currency);
    if (currency) fields.currency = currency.toUpperCase();
    const interval =
      str(data.subscription_period_interval) ??
      str(data.payment_frequency_interval);
    if (interval)
      fields.billingInterval =
        interval.toLowerCase() === 'year' ? 'year' : 'month';
    const customerId = str(data.customer?.customer_id);
    if (customerId) fields.dodoCustomerId = customerId;
    if (typeof data.cancel_at_next_billing_date === 'boolean') {
      fields.cancelAtPeriodEnd = data.cancel_at_next_billing_date;
    }
    return fields;
  }

  private async planForProduct(tx: Tx, productId: string | null) {
    if (!productId) throw new PermanentWebhookError('missing product_id');
    const plan = await tx.subscriptionPlan.findUnique({
      where: { dodoProductId: productId },
    });
    if (!plan) {
      throw new PermanentWebhookError(`no plan for Dodo product ${productId}`);
    }
    return plan;
  }

  /**
   * `subscription.active` for a Dodo id we haven't seen: the business's
   * checkout completed (§4 step 3). The Free/trial/comp row closes and the
   * paid row opens, in this transaction.
   */
  private async activateNew(
    tx: Tx,
    payload: DodoEventPayload,
    subId: string,
    eventAt: Date,
    now: Date,
  ): Promise<ApplyResult> {
    const { data } = payload;
    const meta = data.metadata ?? {};
    const businessId = str(meta.restaurant_id);
    if (!businessId) {
      throw new PermanentWebhookError(
        'activation without metadata.restaurant_id (account-era checkout?)',
      );
    }
    const business = await tx.business.findUnique({
      where: { id: businessId },
      select: { id: true, ownerId: true, status: true },
    });
    if (!business) {
      throw new PermanentWebhookError(
        `metadata.restaurant_id matches no business`,
      );
    }
    const plan = await this.planForProduct(tx, str(data.product_id));

    await this.lockKey(tx, `billing:${businessId}`);
    const live = await tx.subscription.findFirst({
      where: { businessId, status: { in: [...LIVE_STATUSES] } },
    });
    if (
      hasGatewaySubscription(live) &&
      gatewaySubscriptionIdOf(live) !== subId
    ) {
      // A second paid subscription for one business (double checkout). Don't
      // orphan either: an admin cancels one at Dodo (BE-PA-09).
      throw new PermanentWebhookError(
        `business already has a live paid subscription (${gatewaySubscriptionIdOf(live)}); second Dodo subscription ${subId} needs cancelling`,
      );
    }
    if (live) {
      await tx.subscription.update({
        where: { id: live.id },
        data: { status: 'expired', endedAt: now, cancelAtPeriodEnd: false },
      });
      if (live.source === 'trial') {
        await tx.trialGrant.updateMany({
          where: { ownerUserId: live.billingUserId, endedAt: null },
          data: { endedAt: now, endReason: 'converted' },
        });
      }
    }
    const created = await tx.subscription.create({
      data: {
        businessId,
        billingUserId:
          str(meta.billing_user_id) ?? live?.billingUserId ?? business.ownerId,
        planId: plan.id,
        status: 'active',
        source: 'dodo', // dodo-only: the Dodo pipeline opens Dodo rows
        dodoSubscriptionId: subId,
        ...carryBillingDetails(live),
        ...(this.snapshotFields(
          data,
        ) as Prisma.SubscriptionUncheckedCreateInput),
        lastEventAt: eventAt,
      } as Prisma.SubscriptionUncheckedCreateInput,
    });
    // The plan grants again: no read-only grace (IDT-08).
    await tx.business.update({
      where: { id: businessId },
      data: { featureGraceExpiresAt: null },
    });
    // Payments that arrived before the activation.
    await tx.subscriptionPayment.updateMany({
      where: {
        businessId,
        subscriptionId: null,
        paidAt: { gte: new Date(now.getTime() - DAY_MS) },
      },
      data: { subscriptionId: created.id },
    });
    await recordMrr(tx, {
      businessId,
      subscriptionId: created.id,
      after: mrrOfRow(created),
      currency: created.currency,
      occurredAt: eventAt,
      cause: payload.type,
    });
    return {
      status: 'processed',
      businessId,
      planChanged: {
        from: live?.planId ?? '',
        to: plan.id,
        isUpgrade: true,
      },
    };
  }

  /** §4 transitions for a row we already have. */
  private async transition(
    tx: Tx,
    row: Subscription,
    payload: DodoEventPayload,
    eventAt: Date,
    now: Date,
  ): Promise<Omit<ApplyResult, 'businessId'>> {
    const { type, data } = payload;
    const snapshot = this.snapshotFields(data);
    // Every delivery carries Dodo's current product: apply it, so a
    // plan_changed that arrived late (and was stale) can't leave the plan
    // wrong while Dodo bills the new one.
    const productId = str(data.product_id);
    let planMoved: ApplyResult['planChanged'];
    if (productId && type !== 'subscription.plan_changed') {
      const plan = await tx.subscriptionPlan.findUnique({
        where: { dodoProductId: productId },
      });
      if (plan && plan.id !== row.planId) {
        const previous = await tx.subscriptionPlan.findUnique({
          where: { id: row.planId },
          select: { priceMonthly: true },
        });
        snapshot.plan = { connect: { id: plan.id } };
        if (row.pendingPlanId === plan.id) {
          snapshot.pendingPlan = { disconnect: true };
          snapshot.pendingPlanEffectiveAt = null;
        }
        planMoved = {
          from: row.planId,
          to: plan.id,
          isUpgrade: previous
            ? plan.priceMonthly.greaterThan(previous.priceMonthly)
            : true,
        };
      }
    }
    const update = (extra: Prisma.SubscriptionUpdateInput) =>
      tx.subscription.update({
        where: { id: row.id },
        data: { ...snapshot, ...extra },
      });

    const toActive = async () => {
      await update({ status: 'active', pastDueEndsAt: null });
      if (
        row.businessId &&
        (row.status === 'past_due' || row.status === 'on_hold')
      ) {
        await tx.business.update({
          where: { id: row.businessId },
          data: { featureGraceExpiresAt: null },
        });
      }
    };
    const toPastDue = async () => {
      const ends =
        date(data.past_due_ends_at) ??
        row.pastDueEndsAt ??
        new Date(now.getTime() + billingConfig().pastDueGraceDays * DAY_MS);
      await update({ status: 'past_due', pastDueEndsAt: ends });
    };
    const toOnHold = async () => {
      await update({ status: 'on_hold' });
      if (row.businessId) {
        await this.lifecycle.setFeatureGraceInTx(
          tx,
          row.businessId,
          'FREE',
          now,
        );
      }
    };
    const toCancelled = async () => {
      // Dodo's payload decides too: a scheduled cancel (flag on either side)
      // whose paid period hasn't ended keeps the plan until then.
      const wasScheduled =
        row.cancelAtPeriodEnd || data.cancel_at_next_billing_date === true;
      const periodEnd = date(data.next_billing_date) ?? row.currentPeriodEnd;
      const keepsPeriod = wasScheduled && !!periodEnd && now < periodEnd;
      await update({
        status: 'canceled',
        canceledAt: date(data.cancelled_at) ?? eventAt,
        cancelAtPeriodEnd: false,
        pendingPlan: { disconnect: true },
        pendingPlanEffectiveAt: null,
        ...(keepsPeriod ? {} : { endedAt: now }),
      });
      // A scheduled cancel keeps the plan until the paid period ends; the
      // hourly job opens the Free row then. Anything else drops to Free now.
      if (!keepsPeriod && row.businessId) {
        await this.lifecycle.ensureLiveRow(tx, row.businessId, now);
      }
    };
    const toTerminal = async (status: 'expired' | 'failed') => {
      await update({
        status,
        endedAt: now,
        cancelAtPeriodEnd: false,
        pendingPlan: { disconnect: true },
        pendingPlanEffectiveAt: null,
      });
      if (row.businessId) {
        await this.lifecycle.ensureLiveRow(tx, row.businessId, now);
      }
    };

    const done = (r: Omit<ApplyResult, 'businessId'>) =>
      planMoved && !r.planChanged ? { ...r, planChanged: planMoved } : r;

    switch (type) {
      case 'subscription.active':
      case 'subscription.renewed':
      case 'subscription.unpaused':
        await toActive();
        return done({ status: 'processed' });
      case 'subscription.past_due':
        await toPastDue();
        return done({
          status: 'processed',
          notice:
            row.status === 'past_due'
              ? undefined
              : { kind: 'payment_failed', subscriptionId: row.id },
        });
      case 'subscription.on_hold':
      case 'subscription.paused':
        await toOnHold();
        return done({
          status: 'processed',
          notice:
            row.status === 'on_hold'
              ? undefined
              : { kind: 'on_hold', subscriptionId: row.id },
        });
      case 'subscription.cancelled':
        await toCancelled();
        return { status: 'processed' };
      case 'subscription.expired':
        await toTerminal('expired');
        return { status: 'processed' };
      case 'subscription.failed':
        await toTerminal('failed');
        return { status: 'processed' };
      case 'subscription.plan_changed': {
        const plan = await this.planForProduct(tx, str(data.product_id));
        const pendingDone =
          row.pendingPlanId === plan.id || row.pendingPlanId === null;
        await update({
          plan: { connect: { id: plan.id } },
          ...(pendingDone
            ? {
                pendingPlan: { disconnect: true },
                pendingPlanEffectiveAt: null,
              }
            : {}),
        });
        if (row.businessId) {
          const tierPlanChanged = plan.id !== row.planId;
          if (tierPlanChanged) {
            await this.lifecycle.setFeatureGraceInTx(
              tx,
              row.businessId,
              planSlugToTier(plan.slug),
              now,
            );
          }
        }
        if (plan.id === row.planId) return { status: 'processed' };
        const previous = await tx.subscriptionPlan.findUnique({
          where: { id: row.planId },
          select: { priceMonthly: true },
        });
        return {
          status: 'processed',
          planChanged: {
            from: row.planId,
            to: plan.id,
            isUpgrade: previous
              ? plan.priceMonthly.greaterThan(previous.priceMonthly)
              : true,
          },
        };
      }
      case 'subscription.updated': {
        // `updated` never means "activate": map Dodo's status explicitly
        // (BE-PA-06). Its cancel flag is in the snapshot.
        const status = str(data.status);
        switch (status) {
          case 'active':
            await toActive();
            break;
          case 'past_due':
            await toPastDue();
            break;
          case 'on_hold':
          case 'paused':
            await toOnHold();
            break;
          case 'cancelled':
            await toCancelled();
            break;
          case 'expired':
            await toTerminal('expired');
            break;
          case 'failed':
            await toTerminal('failed');
            break;
          default:
            await update({});
        }
        return done({ status: 'processed' });
      }
      default:
        return { status: 'ignored' };
    }
  }

  // ── Payments and refunds (§3.7 ledger) ─────────────────────────────────

  private async applyPayment(
    tx: Tx,
    payload: DodoEventPayload,
    now: Date,
  ): Promise<ApplyResult> {
    const { data, type } = payload;
    const paymentId = str(data.payment_id);
    if (!paymentId)
      throw new PermanentWebhookError('payment without payment_id');
    const subId = str(data.subscription_id);
    const metaBusiness = str(data.metadata?.restaurant_id);
    if (!subId && !metaBusiness) {
      // A one-off payment that isn't ours to mirror (not an order, not a
      // subscription).
      return { status: 'ignored' };
    }
    const row = subId
      ? await tx.subscription.findUnique({
          where: { dodoSubscriptionId: subId },
          select: { id: true, businessId: true },
        })
      : null;
    const businessId = row?.businessId ?? metaBusiness;
    if (!businessId) {
      throw new PermanentWebhookError(
        'subscription payment matches no business',
      );
    }
    await this.lockKey(tx, `dodo-pay:${paymentId}`);
    const succeeded = type === 'payment.succeeded';
    const amount = Math.max(0, int(data.total_amount) ?? 0);
    const tax = Math.max(0, int(data.tax) ?? 0);
    const paidAt = date(data.created_at) ?? date(payload.timestamp) ?? now;
    const gateway = this.gatewayOf(payload);
    const fields = {
      gateway,
      gatewayPaymentId: paymentId,
      method: str(data.payment_method),
      businessId,
      subscriptionId: row?.id ?? null,
      status: succeeded ? 'succeeded' : 'failed',
      amountPaise: amount,
      taxPaise: tax,
      currency: (str(data.currency) ?? 'INR').toUpperCase(),
      invoiceId: str(data.invoice_id),
      invoiceUrl: str(data.invoice_url),
      paidAt: succeeded ? paidAt : null,
    };
    const existing = await tx.subscriptionPayment.findUnique({
      where: { dodoPaymentId: paymentId },
      select: { status: true, amountPaise: true, invoicedBy: true },
    });
    if (existing?.status === 'succeeded' && !succeeded) {
      // A late failure after success changes nothing.
      return { status: 'stale', businessId };
    }
    if (
      existing?.status === 'succeeded' &&
      existing.invoicedBy === 'ocopus' &&
      existing.amountPaise !== amount
    ) {
      // Our invoice is immutable: a replay with another amount is a
      // gateway problem for a person, never a silent rewrite.
      throw new PermanentWebhookError(
        'replayed payment amount differs from the invoiced charge',
      );
    }
    // Who invoices is decided once, at capture (BE-INV-06): a later config
    // change (DODO_MERCHANT_OF_RECORD) never re-invoices a past charge.
    const invoicedBy = this.issuesOwnInvoice(gateway) ? 'ocopus' : 'gateway';
    const saved = await tx.subscriptionPayment.upsert({
      where: { dodoPaymentId: paymentId },
      create: { dodoPaymentId: paymentId, ...fields, invoicedBy },
      update: fields,
    });
    let documentId: string | undefined;
    if (
      succeeded &&
      amount > 0 &&
      this.invoices &&
      saved.invoicedBy === 'ocopus'
    ) {
      // In this transaction: a failed issue rolls the payment back too, so
      // no number is used and no payment lacks its invoice (§8.3).
      const product = str(data.product_id);
      const plan = product
        ? await tx.subscriptionPlan.findUnique({
            where: { dodoProductId: product },
            select: { id: true },
          })
        : null;
      const interval = str(data.subscription_period_interval)?.toLowerCase();
      try {
        const invoice = await this.invoices.issueInvoiceForPayment(
          tx,
          saved.id,
          {
            planId: plan?.id ?? null,
            interval:
              interval === 'year'
                ? 'year'
                : interval === 'month'
                  ? 'month'
                  : null,
            supplyFrom: date(data.previous_billing_date),
            supplyTo: date(data.next_billing_date),
            method: str(data.payment_method),
          },
        );
        if (invoice && !invoice.emailedAt) documentId = invoice.id;
      } catch (err) {
        if (err instanceof PlatformInvoiceIssueError) {
          throw new PermanentWebhookError(
            `GST invoice not issued: ${err.message}`,
          );
        }
        throw err;
      }
    }
    return { status: 'processed', businessId, documentId };
  }

  private async applyRefund(
    tx: Tx,
    payload: DodoEventPayload,
    now: Date,
  ): Promise<ApplyResult> {
    const { data } = payload;
    const paymentId = str(data.payment_id);
    const refundId = str(data.refund_id);
    if (!paymentId || !refundId) {
      throw new PermanentWebhookError('refund without payment_id/refund_id');
    }
    // Refunds of one payment apply one at a time (no lost update).
    await this.lockKey(tx, `dodo-pay:${paymentId}`);
    const payment = await tx.subscriptionPayment.findUnique({
      where: { dodoPaymentId: paymentId },
    });
    if (!payment) {
      // A refund of a capture we parked (its invoice couldn't be issued, so
      // the payment rolled back) must wait for it, not vanish: retry until
      // the payment is recorded, then credit it (money-path review S1).
      const parked = await tx.webhookEvent.findFirst({
        where: {
          eventType: 'payment.succeeded',
          status: { in: ['needs_attention', 'failed', 'processing'] },
          payload: { path: ['data', 'payment_id'], equals: paymentId },
        },
        select: { id: true },
      });
      if (parked) {
        throw new Error(
          `refund waits for its payment (webhook ${parked.id} not applied yet)`,
        );
      }
      // Order refunds are reconciled by the refund module, not here.
      return { status: 'ignored' };
    }
    const amount = Math.max(0, int(data.amount) ?? payment.amountPaise);
    const refundedAt = date(data.created_at) ?? date(payload.timestamp) ?? now;
    // One row per Dodo refund id: the same refund under two webhook ids
    // counts once, and each keeps its own date for Collected (§7 P9).
    const inserted = await tx.subscriptionRefund.createMany({
      data: [
        {
          dodoRefundId: refundId,
          dodoPaymentId: paymentId,
          paymentId: payment.id,
          businessId: payment.businessId,
          amountPaise: amount,
          currency: (str(data.currency) ?? payment.currency).toUpperCase(),
          refundedAt,
        },
      ],
      skipDuplicates: true,
    });
    if (inserted.count === 0) {
      return { status: 'processed', businessId: payment.businessId };
    }
    const refunds = await tx.subscriptionRefund.findMany({
      where: { dodoPaymentId: paymentId },
      select: { amountPaise: true, refundedAt: true },
    });
    const total = refunds.reduce((n, r) => n + r.amountPaise, 0);
    const latest = refunds.reduce(
      (d, r) => (r.refundedAt > d ? r.refundedAt : d),
      refundedAt,
    );
    await tx.subscriptionPayment.update({
      where: { id: payment.id },
      // Clamped: refunds can't exceed the charge.
      data: {
        refundedPaise: Math.min(payment.amountPaise, total),
        refundedAt: latest,
      },
    });
    // BE-INV-07: a refund of a payment we invoiced gets a credit note in
    // this transaction. Past the D11 window, or beyond what's left on the
    // invoice, the refund is still booked (the money has moved) and an admin
    // takes it to the CA.
    let documentId: string | undefined;
    if (this.invoices) {
      const row = await tx.subscriptionRefund.findUnique({
        where: { dodoRefundId: refundId },
        select: { id: true },
      });
      try {
        const note = row
          ? await this.invoices.issueCreditNoteForRefund(tx, row.id)
          : null;
        if (note && !note.emailedAt) documentId = note.id;
      } catch (err) {
        if (!(err instanceof CreditNoteError)) throw err;
        this.logger.error(
          `BILLING_NEEDS_ATTENTION refund=${refundId} reason="credit note not issued: ${err.reason}"`,
        );
      }
    }
    // The plan stays: an admin decides whether a refund cancels (BE-PA-19).
    return {
      status: 'processed',
      businessId: payment.businessId,
      documentId,
    };
  }

  /**
   * Run a synthetic event end to end (fake gateway in e2e, the subscriber
   * migration script). Same claim and handler as a delivery.
   */
  async ingest(eventId: string, payload: DodoEventPayload): Promise<string> {
    const claim = await this.claim(eventId, payload);
    if (claim.kind !== 'claimed')
      return claim.kind === 'done' ? claim.status : 'in_flight';
    return this.process(claim.id);
  }
}
