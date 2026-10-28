import {
  BadRequestException,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import {
  column,
  istDateRange,
  nullsLast,
  offsetPage,
  offsetResult,
  searchText,
  snapshotAt,
  sortOrderBy,
  type OffsetResult,
} from 'src/lib/admin-list';
import type { AdminWebhookListQueryDto } from './dto/admin-list-queries.dto';
import { scrubContactDetails } from 'src/lib/common/utils/audit-redaction.util';
import { redactWebhookPayload } from './admin-redaction';
import {
  adminAudit,
  businessNames,
  type AdminContext,
  type AdminDeps,
} from './admin-shared';

/** pa13 filters. */
export type WebhookEventFilters = Omit<
  AdminWebhookListQueryDto,
  'page' | 'limit' | 'asOf' | 'sortBy' | 'sortOrder'
>;

/** Sort allowlist → Prisma `orderBy` (the DTO rejects anything else). */
const WEBHOOK_SORT = {
  createdAt: column('createdAt'),
  processedAt: nullsLast('processedAt'),
  attempts: column('attempts'),
} as const;

const NEEDS_ATTENTION = { status: { in: ['needs_attention', 'failed'] } };

/** pa13 filters: provider, status, business, event type, IST range, search. */
function webhookFilterWhere(
  q: AdminWebhookListQueryDto,
): Prisma.WebhookEventWhereInput {
  const created = istDateRange(q.from, q.to);
  const search = searchText(q.search);
  return {
    ...(q.provider ? { provider: q.provider } : {}),
    ...(q.status ? { status: q.status } : {}),
    ...(q.businessId ? { businessId: q.businessId } : {}),
    ...(q.eventType
      ? { eventType: { contains: q.eventType, mode: 'insensitive' } }
      : {}),
    ...(created ? { createdAt: created } : {}),
    ...(search
      ? {
          OR: [
            { eventId: search },
            { id: search },
            { dodoSubscriptionId: search },
          ],
        }
      : {}),
  };
}

/** What a retry needs to know about the event it claims. */
type RetryEvent = {
  id: string;
  status: string;
  eventType: string;
  businessId: string | null;
};

/** An error's first line (driver errors can echo argument values below). */
function firstLine(error: unknown): string {
  let raw = 'Non-Error thrown';
  if (error instanceof Error) raw = error.message;
  else if (typeof error === 'string') raw = error;
  return raw.split(String.fromCharCode(10))[0].trim();
}

function nameOf(names: Map<string, string>, businessId: string | null) {
  return businessId ? (names.get(businessId) ?? null) : null;
}

/** Billing webhook events: list (pa13), detail and retry (pa14). */
export class AdminWebhooksService {
  constructor(private readonly deps: AdminDeps) {}

  private get prisma() {
    return this.deps.prisma;
  }

  /**
   * pa13: newest first by default. Search is an exact event id, row id or
   * Dodo subscription id (the indexed lookups support desk needs).
   */
  async getWebhookEvents(
    q: AdminWebhookListQueryDto = {},
  ): Promise<OffsetResult<any> & { needsAttention: number }> {
    const p = offsetPage(q.page, q.limit, 50);
    const asOf = snapshotAt(q.asOf);

    const where: Prisma.WebhookEventWhereInput = {
      AND: [webhookFilterWhere(q), { createdAt: { lte: asOf } }],
    };
    const orderBy = sortOrderBy(
      q.sortBy,
      q.sortOrder,
      WEBHOOK_SORT,
      'createdAt',
    ) as Prisma.WebhookEventOrderByWithRelationInput[];

    const [rows, total, attention] = await Promise.all([
      this.prisma.webhookEvent.findMany({
        where,
        skip: p.skip,
        take: p.limit,
        orderBy,
        select: {
          id: true,
          provider: true,
          eventType: true,
          eventId: true,
          status: true,
          attempts: true,
          processedAt: true,
          errorMessage: true,
          businessId: true,
          dodoSubscriptionId: true,
          nextAttemptAt: true,
          createdAt: true,
          updatedAt: true,
        },
      }),
      this.prisma.webhookEvent.count({ where }),
      this.prisma.webhookEvent.count({ where: NEEDS_ATTENTION }),
    ]);
    const names = await businessNames(
      this.prisma,
      rows.map((r) => r.businessId),
    );

    return {
      ...offsetResult(
        rows.map((r) => ({
          ...r,
          // deprecated wire name until FND-3 (AdminWebhookRowDto)
          restaurantId: r.businessId,
          businessName: nameOf(names, r.businessId),
        })),
        total,
        p,
        asOf,
      ),
      needsAttention: attention,
    };
  }

  /** The subscription a webhook event is about, by gateway or Dodo id. */
  private async linkedSubscription(subscriptionId: string | null) {
    if (!subscriptionId) return null;
    return this.prisma.subscription.findFirst({
      where: {
        OR: [
          { dodoSubscriptionId: subscriptionId },
          { razorpaySubscriptionId: subscriptionId },
        ],
      },
      select: {
        id: true,
        status: true,
        source: true,
        businessId: true,
        plan: { select: { slug: true, displayName: true } },
      },
    });
  }

  /**
   * pa14: one event, its payload redacted (customer contact, card details,
   * addresses and tax ids never reach the console, D19), its attempts and
   * the linked subscription.
   */
  async getWebhookEventDetail(id: string): Promise<any> {
    const event = await this.prisma.webhookEvent.findUnique({
      where: { id },
    });
    if (!event) return null;
    const [subscription, names] = await Promise.all([
      this.linkedSubscription(
        event.gatewaySubscriptionId ?? event.dodoSubscriptionId,
      ),
      businessNames(this.prisma, [event.businessId]),
    ]);
    return {
      ...event,
      // deprecated wire name until FND-3 (AdminWebhookDetailDto)
      restaurantId: event.businessId,
      payload: redactWebhookPayload(event.payload),
      businessName: nameOf(names, event.businessId),
      // deprecated wire name until FND-3 (AdminWebhookSubscriptionRefDto)
      subscription: subscription
        ? { ...subscription, restaurantId: subscription.businessId }
        : null,
    };
  }

  /**
   * Retry a webhook event (pa14): re-runs the **handler** from the stored
   * payload through the same claim as a delivery (BE-PA-14), so a retry
   * can't race Dodo's own redelivery. `failed` and `needs_attention`
   * events can be retried. The claim and its audit row commit together
   * (CH-4c); a handler that throws is logged, audited as
   * `admin.webhook.retry.outcome` and, if it left the claim open, marked
   * `failed`, instead of being swallowed.
   */
  async retryWebhookEvent(id: string, ctx: AdminContext): Promise<any> {
    const event = await this.prisma.webhookEvent.findUnique({
      where: { id },
      select: { id: true, status: true, eventType: true, businessId: true },
    });

    if (!event) {
      throw new NotFoundException('Webhook event not found');
    }
    if (event.status !== 'failed' && event.status !== 'needs_attention') {
      throw new BadRequestException(
        'Only failed or needs-attention webhook events can be retried',
      );
    }
    const attempts = await this.claimForRetry(event, ctx);

    const status = await this.processWebhook(id, attempts, event, ctx);
    this.deps.logger.log(
      `Admin ${ctx.adminId} retried webhook ${id}: ${status}`,
    );

    return this.prisma.webhookEvent.findUnique({
      where: { id },
      select: {
        id: true,
        eventType: true,
        status: true,
        attempts: true,
        errorMessage: true,
        processedAt: true,
        updatedAt: true,
      },
    });
  }

  /**
   * Claim the event and write the retry's audit row in one transaction
   * (CH-4c): no audit row for a claim that didn't commit, no claim without
   * one. Resolves with the claim's attempt number (the handler's fence).
   */
  private claimForRetry(event: RetryEvent, ctx: AdminContext) {
    return this.prisma.$transaction(async (tx) => {
      const claimed = await this.deps.billingWebhooks.reclaim(event.id, {
        force: true,
        tx,
      });
      if (!claimed) {
        throw new ConflictException({
          code: 'WEBHOOK_IN_FLIGHT',
          message:
            'That event is being processed right now. Try again shortly.',
        });
      }
      await adminAudit(tx, ctx, {
        action: 'admin.webhook.retry',
        targetType: 'webhook_event',
        targetId: event.id,
        businessId: event.businessId,
        before: { status: event.status, eventType: event.eventType },
      });
      const row = await tx.webhookEvent.findUniqueOrThrow({
        where: { id: event.id },
        select: { attempts: true },
      });
      return row.attempts;
    });
  }

  /** The handler's outcome; a throw is recorded, then counts as `failed`. */
  private async processWebhook(
    id: string,
    attempts: number,
    event: RetryEvent,
    ctx: AdminContext,
  ): Promise<string> {
    try {
      return await this.deps.billingWebhooks.process(id);
    } catch (error) {
      await this.recordRetryFailure(attempts, event, ctx, error).catch(
        (recordError: unknown) =>
          this.deps.logger.error(
            `Admin retry of webhook ${id}: recording the failure failed: ${scrubContactDetails(firstLine(recordError))}`,
          ),
      );
      return 'failed';
    }
  }

  /**
   * A retry whose handler threw (CH-4c). The handler records `failed` itself
   * on a transient error; when it threw before that (event gone, pipeline
   * unavailable, the status write failing) the claim would sit on
   * `processing` until the stale-claim takeover, so it is marked `failed`
   * here, fenced on this claim's attempt. The outcome row is written in the
   * same transaction. The message is scrubbed: audit rows are append-only.
   */
  private async recordRetryFailure(
    attempts: number,
    event: RetryEvent,
    ctx: AdminContext,
    error: unknown,
  ) {
    const message = scrubContactDetails(firstLine(error));
    this.deps.logger.error(
      `Admin ${ctx.adminId} retry of webhook ${event.id} failed: ${message}`,
    );
    await this.prisma.$transaction(async (tx) => {
      const stuck = await tx.webhookEvent.updateMany({
        where: { id: event.id, status: 'processing', attempts },
        data: {
          status: 'failed',
          errorMessage: `Admin retry failed: ${message}`,
          nextAttemptAt: null,
        },
      });
      // The event's own status says what happened: a handler that threw
      // after committing (a cache or email step) leaves it `processed`.
      const now = await tx.webhookEvent.findUnique({
        where: { id: event.id },
        select: { status: true },
      });
      await adminAudit(tx, ctx, {
        action: 'admin.webhook.retry.outcome',
        targetType: 'webhook_event',
        targetId: event.id,
        businessId: event.businessId,
        after: {
          outcome: 'error',
          error: message,
          eventStatus: now?.status ?? null,
          markedFailedHere: stuck.count === 1,
        },
      });
    });
  }
}
