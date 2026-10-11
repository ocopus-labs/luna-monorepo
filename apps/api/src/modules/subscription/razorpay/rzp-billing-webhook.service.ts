import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import type { Prisma, Subscription } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import {
  billingConfig,
  DAY_MS,
  fromUnix,
  LIVE_STATUSES,
  mrrOfRow,
  rateBpOf,
  recordMrr,
  rzpStateRank,
  splitPlatformTax,
  CreditNoteError,
} from 'src/lib/billing';
import { SubscriptionPlanChangedEvent } from 'src/lib/events/subscription.events';
import {
  PlatformInvoiceIssueError,
  PlatformInvoiceService,
} from '../../platform-invoice';
import {
  GatewayCallError,
  RZP_BILLING_GATEWAY,
  type BillingGatewayV2,
  type GatewaySubscriptionV2,
} from '../billing-gateway';
import { BillingNoticeService } from '../billing-notice.service';
import {
  SubscriptionService,
  carryBillingDetails,
} from '../subscription.service';
import { notesOf, toPayment, toSubscription } from './rzp-entities';

type Tx = Prisma.TransactionClient;
type Json = Record<string, unknown>;

/** `webhook_events.provider` for platform billing (not the tenants' `razorpay`). */
export const RZP_BILLING_PROVIDER = 'razorpay_billing';

/** A Razorpay webhook body (after signature verification). */
export interface RzpEventPayload {
  entity?: string;
  account_id?: string;
  /** e.g. `subscription.charged`; `subscription.sync` = our own server GET. */
  event: string;
  contains?: string[];
  payload: {
    subscription?: { entity: Json };
    payment?: { entity: Json };
    refund?: { entity: Json };
    dispute?: { entity: Json };
    invoice?: { entity: Json };
  };
  /** Unix seconds: the ordering hint (never trusted over a fetch). */
  created_at?: number;
}

export type RzpWebhookOutcome =
  'processing' | 'processed' | 'ignored' | 'stale' | 'needs_attention';

/** Nothing changes on a retry: park as `needs_attention` (admin queue, pa13). */
export class RzpPermanentError extends Error {
  constructor(readonly reason: string) {
    super(reason);
    this.name = 'RzpPermanentError';
  }
}

class ClaimLostError extends Error {}

/** Handler runs before an event is parked (shared with the Dodo pipeline). */
export const RZP_MAX_ATTEMPTS = 8;
const RETRY_DELAY_MINUTES = [1, 4, 16, 60, 180, 360, 720];
const STALE_CLAIM_MS = 5 * 60 * 1000;
const TERMINAL = new Set(['canceled', 'expired', 'failed']);

/** Our status for Razorpay's (state after the GET), on a billing row. */
function rowStatusFor(rzp: string): 'active' | 'past_due' | 'on_hold' | null {
  switch (rzp) {
    case 'active':
      return 'active';
    case 'pending':
      return 'past_due';
    case 'halted':
    case 'paused':
      return 'on_hold';
    default:
      return null;
  }
}

interface ApplyResult {
  status: Exclude<RzpWebhookOutcome, 'processing'>;
  reason?: string;
  restaurantId?: string | null;
  notice?: { kind: 'payment_failed' | 'on_hold'; subscriptionId: string };
  planChanged?: { from: string; to: string; isUpgrade: boolean };
  documentId?: string;
}

function str(v: unknown): string | null {
  return typeof v === 'string' && v ? v : null;
}

function metaOf(row: Pick<Subscription, 'metadata'> | null): Json {
  return row?.metadata &&
    typeof row.metadata === 'object' &&
    !Array.isArray(row.metadata)
    ? row.metadata
    : {};
}

export function currentBillingEnv(): string {
  return process.env.NODE_ENV ?? 'development';
}

/**
 * Platform billing on Razorpay: the webhook pipeline (billing-razorpay brief
 * §6, BE-RZP-08/-09/-10).
 *
 * Razorpay wants a 2xx within 5 s and disables a webhook that keeps failing
 * for 24 h, so the controller only **stores** the verified event
 * (`INSERT … ON CONFLICT (provider, event_id) DO NOTHING`) and answers 200;
 * processing runs right after (`processSoon`) and again from the retry job.
 *
 * Processing:
 * 1. **Fetch-on-process.** For `subscription.*` the subscription is fetched
 *    from Razorpay and **that** state is applied. The webhook is a hint, so
 *    unordered or replayed deliveries converge on the gateway's truth. Only
 *    a transient fetch failure falls back to the event's own entity, and
 *    then only if it isn't older than what we've applied (state rank breaks
 *    a same-second tie).
 * 2. **One transaction** per event: the state change, the payment row, our
 *    GST invoice (BE-RZP-10), the MRR row, `last_event_at` and the event's
 *    status. A failed invoice rolls the payment back and parks the event, so
 *    no number is spent and no charge lacks its invoice.
 * 3. **Matching** (§6.3): `razorpay_subscription_id`, then the row's
 *    `pending_rzp_subscription_id` (an open checkout or authorised trial
 *    conversion). A Razorpay subscription we never started is
 *    `needs_attention`, never a row made out of thin air. Another
 *    environment's events (`notes.env`) are `ignored`.
 */
@Injectable()
export class RzpBillingWebhookService {
  private readonly logger = new Logger(RzpBillingWebhookService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly lifecycle: SubscriptionService,
    @Optional()
    @Inject(RZP_BILLING_GATEWAY)
    private readonly gateway?: BillingGatewayV2 | null,
    @Optional() private readonly invoices?: PlatformInvoiceService,
    @Optional() private readonly notices?: BillingNoticeService,
    @Optional() private readonly eventEmitter?: EventEmitter2,
  ) {}

  // ── Store (§6.2 steps 2–3) ─────────────────────────────────────────────

  /**
   * Store a verified event once per `(provider, event_id)`. Returns the row
   * id and whether it was already there. Only a database failure throws
   * (the controller's single 500).
   */
  async store(
    eventId: string,
    payload: RzpEventPayload,
    now = new Date(),
  ): Promise<{ id: string; duplicate: boolean }> {
    const sub = payload.payload?.subscription?.entity;
    const subId = str(sub?.id);
    const restaurantId = str(notesOf(sub?.notes).restaurant_id);
    const eventAt = fromUnix(payload.created_at);
    const rows = await this.prisma.$queryRaw<{ id: string }[]>`
      INSERT INTO "webhook_events"
        ("id", "provider", "event_type", "event_id", "payload", "status",
         "attempts", "event_timestamp", "gateway_subscription_id",
         "restaurant_id", "created_at", "updated_at")
      VALUES
        (gen_random_uuid()::text, ${RZP_BILLING_PROVIDER}, ${payload.event},
         ${eventId}, ${JSON.stringify(payload)}::jsonb, 'pending', 0,
         ${eventAt}::timestamp, ${subId}, ${restaurantId},
         ${now}::timestamp, ${now}::timestamp)
      ON CONFLICT ("provider", "event_id") DO NOTHING
      RETURNING "id"`;
    if (rows.length > 0) return { id: rows[0].id, duplicate: false };
    const existing = await this.prisma.webhookEvent.findUnique({
      where: {
        provider_eventId: { provider: RZP_BILLING_PROVIDER, eventId },
      },
      select: { id: true },
    });
    if (!existing) throw new Error('webhook event vanished after conflict');
    return { id: existing.id, duplicate: true };
  }

  /** Take a stored event for processing: pending, failed, or a dead claim. */
  async claim(id: string, now = new Date()): Promise<boolean> {
    const staleBefore = new Date(now.getTime() - STALE_CLAIM_MS);
    const n = await this.prisma.webhookEvent.updateMany({
      where: {
        id,
        provider: RZP_BILLING_PROVIDER,
        OR: [
          { status: { in: ['pending', 'failed'] } },
          { status: 'processing', updatedAt: { lt: staleBefore } },
        ],
      },
      data: { status: 'processing', attempts: { increment: 1 } },
    });
    return n.count === 1;
  }

  /** After the 200: claim and process in this process, errors logged. */
  processSoon(id: string): void {
    setImmediate(() => {
      void (async () => {
        try {
          if (await this.claim(id)) await this.process(id);
        } catch (err) {
          this.logger.warn(
            `Razorpay billing event ${id} will be retried: ${err instanceof Error ? err.message.split('\n')[0] : err}`,
          );
        }
      })();
    });
  }

  /**
   * Our own server GET as an event (checkout confirm, the fake's advance):
   * the same store → process path, keyed so a repeat is a duplicate.
   */
  async syncSubscription(subscriptionId: string, key: string): Promise<string> {
    const { id, duplicate } = await this.store(
      `sync:${subscriptionId}:${key}`,
      {
        event: 'subscription.sync',
        payload: { subscription: { entity: { id: subscriptionId } } },
        created_at: Math.floor(Date.now() / 1000),
      },
    );
    if (!duplicate) this.processSoon(id);
    return id;
  }

  // ── Process ────────────────────────────────────────────────────────────

  /**
   * Run a claimed event. Resolves with the final status; on a transient
   * error it records `failed` with a backoff and rethrows (the retry job
   * picks it up). Never called from the request path's critical section.
   */
  async process(id: string, now = new Date()): Promise<RzpWebhookOutcome> {
    const event = await this.prisma.webhookEvent.findUnique({ where: { id } });
    if (!event) throw new Error(`webhook event ${id} not found`);
    const payload = event.payload as unknown as RzpEventPayload;
    let result: ApplyResult;
    try {
      // Network first, outside the transaction.
      const snapshot = await this.fetchSnapshot(payload);
      result = await this.prisma.$transaction(async (tx) => {
        const fence = await tx.webhookEvent.updateMany({
          where: { id, status: 'processing', attempts: event.attempts },
          data: { nextAttemptAt: null },
        });
        if (fence.count !== 1) throw new ClaimLostError();
        const r = await this.apply(
          tx,
          payload,
          snapshot,
          event.eventTimestamp ?? now,
          now,
        );
        await tx.webhookEvent.update({
          where: { id },
          data: {
            status: r.status,
            processedAt: now,
            errorMessage: r.reason ?? null,
            restaurantId: r.restaurantId ?? undefined,
            nextAttemptAt: null,
          },
        });
        return r;
      });
    } catch (error) {
      if (error instanceof ClaimLostError) return 'processing';
      if (error instanceof RzpPermanentError) {
        await this.finish(id, 'needs_attention', error.reason, now);
        this.logger.error(
          `BILLING_NEEDS_ATTENTION webhook=${id} provider=razorpay type=${payload.event} reason="${error.reason}"`,
        );
        return 'needs_attention';
      }
      const attempts = event.attempts;
      const exhausted = attempts >= RZP_MAX_ATTEMPTS;
      const delay =
        RETRY_DELAY_MINUTES[
          Math.min(Math.max(attempts, 1), RETRY_DELAY_MINUTES.length) - 1
        ] ?? 1;
      const raw = error instanceof Error ? error.message : String(error);
      const message = raw.split('\n')[0].trim().slice(0, 1000);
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
              errorMessage: message,
              nextAttemptAt: new Date(now.getTime() + delay * 60_000),
            },
      });
      if (exhausted) {
        this.logger.error(
          `BILLING_NEEDS_ATTENTION webhook=${id} provider=razorpay type=${payload.event} reason="retries exhausted"`,
        );
        return 'needs_attention';
      }
      throw error;
    }
    await this.afterCommit(result);
    return result.status;
  }

  private async finish(
    id: string,
    status: RzpWebhookOutcome,
    reason: string | null,
    now: Date,
  ) {
    await this.prisma.webhookEvent.update({
      where: { id },
      data: {
        status,
        processedAt: now,
        errorMessage: reason,
        nextAttemptAt: null,
      },
    });
  }

  private async afterCommit(r: ApplyResult) {
    if (r.restaurantId) {
      await this.lifecycle.invalidateBusiness(r.restaurantId);
      if (r.planChanged) {
        this.eventEmitter?.emit(
          'subscription.plan_changed',
          new SubscriptionPlanChangedEvent(
            r.restaurantId,
            'razorpay',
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

  // ── Fetch-on-process (§6.2 step 5) ─────────────────────────────────────

  /**
   * The subscription as Razorpay has it now, for `subscription.*` events.
   * `null` for other events. A transient failure falls back to the event's
   * own entity (`source: 'event'`); a sync event has no entity to fall back
   * to, so it retries.
   */
  async fetchSnapshot(payload: RzpEventPayload): Promise<{
    sub: GatewaySubscriptionV2;
    source: 'gateway' | 'event';
  } | null> {
    if (!payload.event.startsWith('subscription.')) return null;
    const entity = payload.payload?.subscription?.entity;
    const subId = str(entity?.id);
    if (!subId) throw new RzpPermanentError('subscription event without an id');
    const fromEvent =
      payload.event !== 'subscription.sync' && entity
        ? toSubscription(entity)
        : null;
    // Another environment's subscription (test-mode payloads reaching
    // production): `apply` ignores it, and fetching it would only fail.
    if (fromEvent?.notes.env && fromEvent.notes.env !== currentBillingEnv()) {
      return { sub: fromEvent, source: 'event' };
    }
    if (!this.gateway) {
      if (fromEvent) return { sub: fromEvent, source: 'event' };
      throw new RzpPermanentError('Razorpay billing is not configured');
    }
    try {
      const sub = await this.gateway.getSubscription(subId);
      // Notes are set at creation and echoed in every webhook; the fetch is
      // the authority, the event fills a gap.
      if (fromEvent && Object.keys(sub.notes).length === 0) {
        sub.notes = fromEvent.notes;
      }
      return { sub, source: 'gateway' };
    } catch (err) {
      if (err instanceof GatewayCallError && !err.transient) {
        // Not our account's subscription (a test-mode payload in prod, a
        // deleted test sub): nothing a retry fixes.
        throw new RzpPermanentError(
          `subscription not readable at Razorpay (${err.status ?? '-'} ${err.code ?? ''})`.trim(),
        );
      }
      if (fromEvent) return { sub: fromEvent, source: 'event' };
      throw err;
    }
  }

  // ── Dispatch (§6.4) ────────────────────────────────────────────────────

  /** Exposed for tests: the handler body, given a transaction. */
  async apply(
    tx: Tx,
    payload: RzpEventPayload,
    snapshot: {
      sub: GatewaySubscriptionV2;
      source: 'gateway' | 'event';
    } | null,
    eventAt: Date,
    now: Date,
  ): Promise<ApplyResult> {
    const type = payload.event;
    const env = this.envOf(payload, snapshot?.sub ?? null);
    if (env && env !== currentBillingEnv()) {
      return { status: 'ignored', reason: `event for env ${env}` };
    }
    if (type.startsWith('subscription.')) {
      if (type === 'subscription.updated') {
        // We never PATCH a subscription: someone changed it in the
        // dashboard. Reconcile (phase D) owns the drift.
        this.logger.error(
          `BILLING_NEEDS_ATTENTION provider=razorpay type=${type} sub=${snapshot?.sub.id ?? '-'} reason="subscription changed outside ocopus"`,
        );
      }
      return this.applySubscription(tx, payload, snapshot, eventAt, now);
    }
    switch (type) {
      case 'payment.captured':
        return this.applyPaymentCaptured(tx, payload);
      case 'payment.failed':
      case 'payment.authorized':
        // Subscription debits are auto-captured; a failure moves the
        // subscription to `pending`, which its own event applies.
        return { status: 'ignored' };
      case 'refund.processed':
        return this.applyRefund(tx, payload, now);
      case 'refund.created':
        return { status: 'processed' };
      case 'refund.failed':
        throw new RzpPermanentError(
          `refund ${str(payload.payload?.refund?.entity?.id) ?? '-'} failed at Razorpay`,
        );
      default:
        if (type.startsWith('payment.dispute.')) {
          this.logger.error(
            `BILLING_DISPUTE provider=razorpay type=${type} payment=${str(payload.payload?.payment?.entity?.id) ?? '-'}`,
          );
          return { status: 'processed' };
        }
        return { status: 'ignored' };
    }
  }

  private envOf(
    payload: RzpEventPayload,
    sub: GatewaySubscriptionV2 | null,
  ): string | null {
    const notes =
      sub?.notes ?? notesOf(payload.payload?.subscription?.entity?.notes);
    return notes.env ?? null;
  }

  private async lockKey(tx: Tx, key: string) {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${key}))`;
  }

  /** The plan version + interval a Razorpay plan id bills. */
  private async planForRzpPlan(tx: Tx, rzpPlanId: string) {
    const plan = await tx.subscriptionPlan.findFirst({
      where: {
        OR: [{ rzpPlanIdMonthly: rzpPlanId }, { rzpPlanIdYearly: rzpPlanId }],
      },
    });
    if (!plan) {
      throw new RzpPermanentError(`no plan for Razorpay plan ${rzpPlanId}`);
    }
    const interval: 'month' | 'year' =
      plan.rzpPlanIdYearly === rzpPlanId ? 'year' : 'month';
    const price = interval === 'year' ? plan.priceYearly : plan.priceMonthly;
    return {
      plan,
      interval,
      /** Ex-GST recurring amount (the MRR source, like Dodo's pre-tax). */
      recurringPaise: price ? Math.round(Number(price) * 100) : 0,
    };
  }

  private async applySubscription(
    tx: Tx,
    payload: RzpEventPayload,
    snapshot: { sub: GatewaySubscriptionV2; source: 'gateway' | 'event' },
    eventAt: Date,
    now: Date,
  ): Promise<ApplyResult> {
    const sub = snapshot.sub;
    await this.lockKey(tx, `rzp-sub:${sub.id}`);

    const paid = await tx.subscription.findUnique({
      where: { razorpaySubscriptionId: sub.id },
    });
    if (paid) {
      await this.lockKey(tx, `billing:${paid.restaurantId}`);
      const fresh = await tx.subscription.findUnique({
        where: { id: paid.id },
      });
      return this.applyToPaidRow(tx, fresh, payload, snapshot, eventAt, now);
    }

    const pendingRow = await tx.subscription.findUnique({
      where: { pendingRzpSubscriptionId: sub.id },
    });
    if (!pendingRow) {
      if (
        ['created', 'expired', 'cancelled', 'completed'].includes(sub.status)
      ) {
        // An abandoned or superseded checkout: nothing of ours to change.
        return {
          status: 'ignored',
          reason: `no row for ${sub.status} subscription`,
        };
      }
      throw new RzpPermanentError(
        `Razorpay subscription ${sub.id} (${sub.status}) matches no checkout of ours`,
      );
    }
    const restaurantId = pendingRow.restaurantId;
    if (sub.notes.restaurant_id && sub.notes.restaurant_id !== restaurantId) {
      throw new RzpPermanentError(
        `Razorpay subscription ${sub.id} notes name another business`,
      );
    }
    await this.lockKey(tx, `billing:${restaurantId}`);

    // A same-second replay of an older state can't move a pending row back.
    if (snapshot.source === 'event') {
      const seen = str(metaOf(pendingRow).rzpStatus);
      if (seen && rzpStateRank(sub.status) < rzpStateRank(seen)) {
        return { status: 'stale', restaurantId };
      }
    }

    const status = rowStatusFor(sub.status);
    if (status) {
      return this.openPaidRow(
        tx,
        pendingRow,
        sub,
        status,
        payload,
        eventAt,
        now,
      );
    }

    const meta = metaOf(pendingRow);
    if (sub.status === 'authenticated') {
      // A mandate approved for a future start (trial conversion, D5): the
      // trial stays the entitlement until `activated` at `start_at`.
      const masked = payload.payload?.payment?.entity
        ? toPayment(payload.payload.payment.entity)
        : null;
      await tx.subscription.update({
        where: { id: pendingRow.id },
        data: {
          razorpayCustomerId: sub.customerId ?? pendingRow.razorpayCustomerId,
          mandateMethod:
            masked?.method ?? sub.paymentMethod ?? pendingRow.mandateMethod,
          mandateMasked: masked?.masked ?? pendingRow.mandateMasked,
          metadata: {
            ...meta,
            rzpStatus: sub.status,
            rzpAuthorizedAt: str(meta.rzpAuthorizedAt) ?? eventAt.toISOString(),
            rzpFirstChargeAt:
              (sub.startAt ?? sub.chargeAt)?.toISOString() ?? null,
          },
        },
      });
      return { status: 'processed', restaurantId };
    }
    if (['cancelled', 'expired', 'completed'].includes(sub.status)) {
      // Abandoned, or a conversion the owner cancelled from their bank or
      // UPI app before it started: the trial (or Free) simply continues.
      const rest = Object.fromEntries(
        Object.entries(meta).filter(
          ([k]) =>
            ![
              'pendingCheckout',
              'rzpStatus',
              'rzpAuthorizedAt',
              'rzpFirstChargeAt',
            ].includes(k),
        ),
      );
      await tx.subscription.update({
        where: { id: pendingRow.id },
        data: {
          pendingRzpSubscriptionId: null,
          metadata: rest as Prisma.InputJsonValue,
        },
      });
      return { status: 'processed', restaurantId };
    }
    // `created`: still waiting for the owner.
    await tx.subscription.update({
      where: { id: pendingRow.id },
      data: {
        metadata: { ...meta, rzpStatus: sub.status },
      },
    });
    return { status: 'processed', restaurantId };
  }

  /**
   * `activated` (or any billing state) for a subscription we started: the
   * Free/trial/comp row closes and the Razorpay row opens, in this
   * transaction (§6.4 "activated from authenticated").
   */
  private async openPaidRow(
    tx: Tx,
    pendingRow: Subscription,
    sub: GatewaySubscriptionV2,
    status: 'active' | 'past_due' | 'on_hold',
    payload: RzpEventPayload,
    eventAt: Date,
    now: Date,
  ): Promise<ApplyResult> {
    const restaurantId = pendingRow.restaurantId;
    const { plan, interval, recurringPaise } = await this.planForRzpPlan(
      tx,
      sub.planId,
    );
    const live = await tx.subscription.findFirst({
      where: { restaurantId, status: { in: [...LIVE_STATUSES] } },
    });
    const otherPaid =
      live &&
      live.id !== pendingRow.id &&
      (live.razorpaySubscriptionId || live.dodoSubscriptionId);
    if (otherPaid) {
      // A second paid subscription for one business: never orphan either;
      // an admin cancels one (BE-PA-09, §5.5).
      throw new RzpPermanentError(
        `business already has a live paid subscription; Razorpay ${sub.id} needs cancelling`,
      );
    }
    const carry = live ?? pendingRow;
    const meta = metaOf(pendingRow);
    // The pending id moves to the new row's own column (both UNIQUE).
    await tx.subscription.update({
      where: { id: pendingRow.id },
      data: { pendingRzpSubscriptionId: null },
    });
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
    const payment = payload.payload?.payment?.entity
      ? toPayment(payload.payload.payment.entity)
      : null;
    const created = await tx.subscription.create({
      data: {
        restaurantId,
        billingUserId: sub.notes.billing_user_id ?? carry.billingUserId,
        planId: plan.id,
        status,
        source: 'razorpay',
        billingInterval: interval,
        razorpaySubscriptionId: sub.id,
        razorpayCustomerId: sub.customerId ?? pendingRow.razorpayCustomerId,
        mandateMethod:
          payment?.method ?? sub.paymentMethod ?? pendingRow.mandateMethod,
        mandateMasked: payment?.masked ?? pendingRow.mandateMasked,
        currentPeriodStart: sub.currentStart,
        currentPeriodEnd: sub.currentEnd,
        recurringAmountPaise: recurringPaise,
        currency: plan.currency || 'INR',
        pastDueEndsAt:
          status === 'past_due'
            ? new Date(
                now.getTime() + billingConfig().pastDueGraceDays * DAY_MS,
              )
            : null,
        ...carryBillingDetails(carry),
        lastEventAt: eventAt,
        metadata: {
          rzpStatus: sub.status,
          rzpKind: sub.notes.kind ?? 'new',
          ...(meta.rzpAuthorizedAt
            ? { rzpAuthorizedAt: meta.rzpAuthorizedAt }
            : {}),
        } as Prisma.InputJsonValue,
      },
    });
    await tx.restaurant.update({
      where: { id: restaurantId },
      data: { featureGraceExpiresAt: null },
    });
    await recordMrr(tx, {
      restaurantId,
      subscriptionId: created.id,
      after: mrrOfRow(created),
      currency: created.currency,
      occurredAt: eventAt,
      cause: `razorpay:${payload.event}`,
    });
    const charge = await this.maybeRecordCharge(
      tx,
      created,
      payload,
      sub,
      eventAt,
    );
    return {
      status: 'processed',
      restaurantId,
      documentId: charge,
      planChanged: {
        from: live?.planId ?? pendingRow.planId,
        to: plan.id,
        isUpgrade: true,
      },
    };
  }

  /** §6.4 for a Razorpay row we already bill. */
  private async applyToPaidRow(
    tx: Tx,
    row: Subscription,
    payload: RzpEventPayload,
    snapshot: { sub: GatewaySubscriptionV2; source: 'gateway' | 'event' },
    eventAt: Date,
    now: Date,
  ): Promise<ApplyResult> {
    const sub = snapshot.sub;
    const restaurantId = row.restaurantId;
    // An event's own entity (fetch failed) never moves a row backwards.
    if (snapshot.source === 'event' && row.lastEventAt) {
      const older = eventAt.getTime() < row.lastEventAt.getTime();
      const tieLower =
        eventAt.getTime() === row.lastEventAt.getTime() &&
        rzpStateRank(sub.status) < rzpStateRank(str(metaOf(row).rzpStatus));
      if (older || tieLower) {
        return {
          status: 'stale',
          restaurantId,
          reason: 'older than applied (event entity)',
        };
      }
    }
    if (TERMINAL.has(row.status)) {
      // A kept paid period ends when Razorpay says the subscription has.
      if (
        row.status === 'canceled' &&
        !row.endedAt &&
        row.currentPeriodEnd &&
        now >= row.currentPeriodEnd
      ) {
        await tx.subscription.update({
          where: { id: row.id },
          data: { endedAt: now },
        });
        await this.lifecycle.ensureLiveRow(tx, restaurantId, now);
        return { status: 'processed', restaurantId };
      }
      // A charge that reaches a cancelled row still gets its invoice: the
      // money moved. One made before the cancel (unordered delivery) is
      // simply late; one after it is a charge we didn't expect (the
      // double-charge guard refunds it in phase C), so a person looks.
      const charge = this.chargeOf(payload);
      const doc = await this.maybeRecordCharge(tx, row, payload, sub, eventAt);
      if (charge) {
        const endedAt = row.canceledAt ?? row.endedAt;
        const before =
          !!charge.createdAt && !!endedAt && charge.createdAt <= endedAt;
        if (before)
          return { status: 'processed', restaurantId, documentId: doc };
        this.logger.error(
          `BILLING_NEEDS_ATTENTION provider=razorpay sub=${sub.id} reason="charged after the row ended"`,
        );
        return {
          status: 'needs_attention',
          restaurantId,
          documentId: doc,
          reason: 'charged after the row ended',
        };
      }
      return { status: 'stale', restaurantId, reason: `row is ${row.status}` };
    }

    const meta = metaOf(row);
    const base: Prisma.SubscriptionUpdateInput = {
      currentPeriodStart: sub.currentStart ?? row.currentPeriodStart,
      currentPeriodEnd: sub.currentEnd ?? row.currentPeriodEnd,
      razorpayCustomerId: sub.customerId ?? row.razorpayCustomerId,
      lastEventAt:
        row.lastEventAt && row.lastEventAt > eventAt
          ? row.lastEventAt
          : eventAt,
      metadata: { ...meta, rzpStatus: sub.status },
    };
    let notice: ApplyResult['notice'];
    switch (sub.status) {
      case 'active': {
        await tx.subscription.update({
          where: { id: row.id },
          data: { ...base, status: 'active', pastDueEndsAt: null },
        });
        if (row.status === 'past_due' || row.status === 'on_hold') {
          await tx.restaurant.update({
            where: { id: restaurantId },
            data: { featureGraceExpiresAt: null },
          });
        }
        break;
      }
      case 'pending': {
        // App-side grace from the first failed debit; a repeat keeps it (§4.3).
        const ends =
          row.pastDueEndsAt ??
          new Date(now.getTime() + billingConfig().pastDueGraceDays * DAY_MS);
        await tx.subscription.update({
          where: { id: row.id },
          data: { ...base, status: 'past_due', pastDueEndsAt: ends },
        });
        if (row.status !== 'past_due') {
          notice = { kind: 'payment_failed', subscriptionId: row.id };
        }
        break;
      }
      case 'halted':
      case 'paused': {
        await tx.subscription.update({
          where: { id: row.id },
          data: { ...base, status: 'on_hold' },
        });
        await this.lifecycle.setFeatureGraceInTx(tx, restaurantId, 'FREE', now);
        if (row.status !== 'on_hold') {
          notice = { kind: 'on_hold', subscriptionId: row.id };
        }
        break;
      }
      case 'cancelled': {
        // Customer's UPI app, bank or the dashboard: a cancel at period end.
        // Entitled to the paid period, then Free (the hourly job opens it).
        const periodEnd = sub.currentEnd ?? row.currentPeriodEnd;
        const keeps = !!periodEnd && now < periodEnd;
        await tx.subscription.update({
          where: { id: row.id },
          data: {
            ...base,
            status: 'canceled',
            canceledAt: sub.endedAt ?? eventAt,
            cancelAtPeriodEnd: false,
            pendingPlan: { disconnect: true },
            pendingPlanEffectiveAt: null,
            ...(keeps ? {} : { endedAt: now }),
          },
        });
        if (!keeps) await this.lifecycle.ensureLiveRow(tx, restaurantId, now);
        break;
      }
      case 'completed':
      case 'expired': {
        await tx.subscription.update({
          where: { id: row.id },
          data: {
            ...base,
            status: 'expired',
            endedAt: now,
            cancelAtPeriodEnd: false,
            pendingPlan: { disconnect: true },
            pendingPlanEffectiveAt: null,
          },
        });
        await this.lifecycle.ensureLiveRow(tx, restaurantId, now);
        if (sub.status === 'completed') {
          this.logger.error(
            `BILLING_NEEDS_ATTENTION provider=razorpay sub=${sub.id} reason="subscription completed (total_count reached)"`,
          );
        }
        break;
      }
      default:
        await tx.subscription.update({ where: { id: row.id }, data: base });
    }
    const after = await tx.subscription.findUnique({ where: { id: row.id } });
    const documentId = await this.maybeRecordCharge(
      tx,
      after ?? row,
      payload,
      sub,
      eventAt,
    );
    if (after) {
      await recordMrr(tx, {
        restaurantId,
        subscriptionId: after.id,
        after: mrrOfRow(after),
        currency: after.currency,
        occurredAt: eventAt,
        cause: `razorpay:${payload.event}`,
      });
    }
    return { status: 'processed', restaurantId, notice, documentId };
  }

  // ── Charges and invoices (BE-RZP-10) ───────────────────────────────────

  /** The captured payment a `subscription.charged` carries, if any. */
  private chargeOf(payload: RzpEventPayload) {
    if (payload.event !== 'subscription.charged') return null;
    const entity = payload.payload?.payment?.entity;
    if (!entity) return null;
    const p = toPayment(entity);
    return p.status === 'captured' && p.amountPaise > 0 ? p : null;
  }

  /**
   * `subscription.charged` carries the payment: mirror it and issue our GST
   * invoice in this transaction. Idempotent: the payment is unique per
   * `(gateway, gateway_payment_id)` and the invoice per payment, so a
   * replay or a second event for the same charge issues nothing new.
   * Returns the new invoice's id for the email, if one was issued.
   */
  private async maybeRecordCharge(
    tx: Tx,
    row: Subscription,
    payload: RzpEventPayload,
    sub: GatewaySubscriptionV2,
    eventAt: Date,
  ): Promise<string | undefined> {
    if (payload.event !== 'subscription.charged') return undefined;
    const entity = payload.payload?.payment?.entity;
    if (!entity) {
      throw new RzpPermanentError('subscription.charged without a payment');
    }
    const payment = toPayment(entity);
    if (!payment.id)
      throw new RzpPermanentError('charged payment without an id');
    if (payment.status !== 'captured' || payment.amountPaise <= 0) {
      return undefined;
    }
    await this.lockKey(tx, `rzp-pay:${payment.id}`);
    // The supply period of *this* charge: the event's subscription entity
    // (the fetch may already show a later cycle).
    const charged = payload.payload?.subscription?.entity
      ? toSubscription(payload.payload.subscription.entity)
      : sub;
    const { interval } = await this.planForRzpPlan(
      tx,
      charged.planId || sub.planId,
    );
    const rateBp = rateBpOf(billingConfig().gstRatePercent);
    const taxable = splitPlatformTax(
      payment.amountPaise,
      rateBp,
      'inter',
    ).taxablePaise;
    const existing = await tx.subscriptionPayment.findUnique({
      where: {
        gateway_gatewayPaymentId: {
          gateway: 'razorpay',
          gatewayPaymentId: payment.id,
        },
      },
      select: { id: true, amountPaise: true, status: true },
    });
    if (
      existing &&
      existing.status === 'succeeded' &&
      existing.amountPaise !== payment.amountPaise
    ) {
      // Our invoice is immutable: never a silent rewrite.
      throw new RzpPermanentError(
        'replayed payment amount differs from the invoiced charge',
      );
    }
    const fields = {
      restaurantId: row.restaurantId,
      subscriptionId: row.id,
      status: 'succeeded',
      amountPaise: payment.amountPaise,
      taxPaise: payment.amountPaise - taxable,
      currency: payment.currency,
      invoiceId: payment.invoiceId,
      paidAt: payment.createdAt ?? eventAt,
      method: payment.method,
      feePaise: payment.feePaise,
      feeTaxPaise: payment.feeTaxPaise,
    };
    const saved = existing
      ? await tx.subscriptionPayment.update({
          where: { id: existing.id },
          data: fields,
        })
      : await tx.subscriptionPayment.create({
          data: {
            // Legacy NOT NULL UNIQUE column: Razorpay ids (`pay_…`) never
            // collide with Dodo's.
            dodoPaymentId: payment.id,
            gateway: 'razorpay',
            gatewayPaymentId: payment.id,
            invoicedBy: 'ocopus',
            ...fields,
          },
        });
    if (payment.method || payment.masked) {
      await tx.subscription.update({
        where: { id: row.id },
        data: {
          mandateMethod: payment.method ?? row.mandateMethod,
          mandateMasked: payment.masked ?? row.mandateMasked,
        },
      });
    }
    if (!this.invoices) return undefined;
    try {
      const invoice = await this.invoices.issueInvoiceForPayment(tx, saved.id, {
        planId: row.planId,
        interval,
        supplyFrom: charged.currentStart ?? row.currentPeriodStart,
        supplyTo: charged.currentEnd ?? row.currentPeriodEnd,
        method: payment.method,
      });
      return invoice && !invoice.emailedAt ? invoice.id : undefined;
    } catch (err) {
      if (err instanceof PlatformInvoiceIssueError) {
        throw new RzpPermanentError(`GST invoice not issued: ${err.message}`);
      }
      throw err;
    }
  }

  /** `payment.captured` for a debit we already mirrored: refresh fee/method. */
  private async applyPaymentCaptured(
    tx: Tx,
    payload: RzpEventPayload,
  ): Promise<ApplyResult> {
    const entity = payload.payload?.payment?.entity;
    if (!entity) return { status: 'ignored' };
    const payment = toPayment(entity);
    const existing = await tx.subscriptionPayment.findUnique({
      where: {
        gateway_gatewayPaymentId: {
          gateway: 'razorpay',
          gatewayPaymentId: payment.id,
        },
      },
      select: { id: true, restaurantId: true },
    });
    // Not mirrored yet: `subscription.charged` records it (and the
    // refundable authorisation payment of a future-start mandate is never a
    // charge of ours, §8.3).
    if (!existing) return { status: 'ignored' };
    await tx.subscriptionPayment.update({
      where: { id: existing.id },
      data: {
        method: payment.method ?? undefined,
        feePaise: payment.feePaise ?? undefined,
        feeTaxPaise: payment.feeTaxPaise ?? undefined,
      },
    });
    return { status: 'processed', restaurantId: existing.restaurantId };
  }

  /**
   * `refund.processed` of a charge we mirrored: one refund row per
   * Razorpay refund id, the payment's refunded total, and the credit note
   * (BE-INV-07) in this transaction.
   */
  private async applyRefund(
    tx: Tx,
    payload: RzpEventPayload,
    now: Date,
  ): Promise<ApplyResult> {
    const refund = payload.payload?.refund?.entity;
    const refundId = str(refund?.id);
    const paymentId = str(refund?.payment_id);
    if (!refundId || !paymentId) {
      throw new RzpPermanentError('refund without id/payment_id');
    }
    await this.lockKey(tx, `rzp-pay:${paymentId}`);
    const payment = await tx.subscriptionPayment.findUnique({
      where: {
        gateway_gatewayPaymentId: {
          gateway: 'razorpay',
          gatewayPaymentId: paymentId,
        },
      },
    });
    if (!payment)
      return {
        status: 'ignored',
        reason: 'refund of a payment we never mirrored',
      };
    const amount = Math.max(
      0,
      Math.round(Number(refund?.amount ?? payment.amountPaise)),
    );
    const refundedAt = fromUnix(refund?.created_at) ?? now;
    const inserted = await tx.subscriptionRefund.createMany({
      data: [
        {
          // Legacy column names; Razorpay ids (`rfnd_…`, `pay_…`) are distinct.
          dodoRefundId: refundId,
          dodoPaymentId: paymentId,
          paymentId: payment.id,
          restaurantId: payment.restaurantId,
          amountPaise: amount,
          currency: payment.currency,
          refundedAt,
        },
      ],
      skipDuplicates: true,
    });
    if (inserted.count === 0) {
      return { status: 'processed', restaurantId: payment.restaurantId };
    }
    const refunds = await tx.subscriptionRefund.findMany({
      where: { paymentId: payment.id },
      select: { amountPaise: true, refundedAt: true },
    });
    const total = refunds.reduce((n, r) => n + r.amountPaise, 0);
    await tx.subscriptionPayment.update({
      where: { id: payment.id },
      data: {
        refundedPaise: Math.min(payment.amountPaise, total),
        refundedAt: refunds.reduce(
          (d, r) => (r.refundedAt > d ? r.refundedAt : d),
          refundedAt,
        ),
      },
    });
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
    return {
      status: 'processed',
      restaurantId: payment.restaurantId,
      documentId,
    };
  }
}
