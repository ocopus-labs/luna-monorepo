import { NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import {
  LIVE_STATUSES,
  gatewaySubscriptionIdOf,
  mrrOfRow,
  openBillingField,
} from 'src/lib/billing';
import { maskEmail } from 'src/lib/common/utils/pii-mask';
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
import type { AdminSubscriptionListQueryDto } from './dto/admin-list-queries.dto';
import { maskGstin } from './admin-redaction';
import {
  LOOKS_LIKE_ID,
  adminAudit,
  type AdminContext,
  type AdminDeps,
} from './admin-shared';

/** pa06 filters. */
export type SubscriptionListFilters = Omit<
  AdminSubscriptionListQueryDto,
  'page' | 'limit' | 'asOf' | 'sortBy' | 'sortOrder'
>;

/** Sort allowlist → Prisma `orderBy` (the DTO rejects anything else). */
const SUBSCRIPTION_SORT = {
  createdAt: column('createdAt'),
  updatedAt: column('updatedAt'),
  currentPeriodEnd: nullsLast('currentPeriodEnd'),
} as const;

export const SUBSCRIPTION_ROW_INCLUDE = {
  business: { select: { id: true, name: true, type: true } },
  billingUser: { select: { id: true, email: true } },
  plan: { select: { id: true, slug: true, displayName: true } },
} as const;

type SubscriptionRow = Prisma.SubscriptionGetPayload<{
  include: typeof SUBSCRIPTION_ROW_INCLUDE;
}>;

/** One subscription as a console row: payer email masked, MRR in paise. */
export function toSubscriptionRow(sub: SubscriptionRow) {
  return {
    id: sub.id,
    businessId: sub.businessId,
    businessName: sub.business?.name ?? null,
    businessType: sub.business?.type ?? null,
    payerId: sub.billingUserId,
    payerEmailMasked: sub.billingUser?.email
      ? maskEmail(sub.billingUser.email)
      : null,
    plan: {
      id: sub.plan.id,
      slug: sub.plan.slug,
      displayName: sub.plan.displayName,
    },
    status: sub.status,
    source: sub.source,
    mrrPaise: mrrOfRow(sub),
    currency: sub.currency,
    currentPeriodEnd: sub.currentPeriodEnd,
    trialEnd: sub.trialEnd,
    compUntil: sub.compUntil,
    pastDueEndsAt: sub.pastDueEndsAt,
    cancelAtPeriodEnd: sub.cancelAtPeriodEnd,
    dodoSubscriptionId: sub.dodoSubscriptionId,
    needsBusiness: false,
    createdAt: sub.createdAt,
  };
}

function subscriptionSearchWhere(
  search: string,
): Prisma.SubscriptionWhereInput {
  return {
    OR: [
      {
        business: {
          name: { contains: search, mode: 'insensitive' },
        },
      },
      {
        billingUser: {
          email: { contains: search, mode: 'insensitive' },
        },
      },
      ...(LOOKS_LIKE_ID.test(search)
        ? [
            { id: search },
            { businessId: search },
            { dodoSubscriptionId: search },
          ]
        : []),
    ],
  };
}

/**
 * pa06 filters. Search matches the business name, the payer's email (the
 * row still shows it masked), or an exact business / subscription / Dodo id.
 */
export function subscriptionWhere(
  filters: SubscriptionListFilters,
): Prisma.SubscriptionWhereInput {
  const search = searchText(filters.search);
  const created = istDateRange(filters.from, filters.to);
  return {
    status: filters.status ? filters.status : { in: [...LIVE_STATUSES] },
    ...(filters.planId ? { planId: filters.planId } : {}),
    ...(filters.source ? { source: filters.source } : {}),
    ...(filters.businessId ? { businessId: filters.businessId } : {}),
    ...(created ? { createdAt: created } : {}),
    ...(search ? subscriptionSearchWhere(search) : {}),
  };
}

/** Admin actions on the subscription or its business (reads excluded). */
function subscriptionAuditWhere(
  id: string,
  businessId: string | null,
): Prisma.PlatformAuditLogWhereInput {
  return {
    // Admin reads are audited but aren't events in the timeline.
    NOT: { action: { startsWith: 'admin.read.' } },
    OR: [
      { targetType: 'subscription', targetId: id },
      ...(businessId
        ? [
            {
              businessId,
              action: { startsWith: 'admin.' },
              NOT: { action: { startsWith: 'admin.read.' } },
            },
          ]
        : []),
    ],
  };
}

type TimelineReads = Awaited<
  ReturnType<AdminSubscriptionsService['timelineReads']>
>;

/** MRR changes, webhook events, payments and admin actions, newest first. */
function subscriptionTimeline([
  mrr,
  webhooks,
  payments,
  audits,
]: TimelineReads) {
  return [
    ...mrr.map((e) => ({
      at: e.occurredAt,
      kind: 'mrr' as const,
      id: e.id,
      label: e.kind,
      mrrBeforePaise: e.mrrBeforePaise,
      mrrAfterPaise: e.mrrAfterPaise,
    })),
    ...webhooks.map((w) => ({
      at: w.createdAt,
      kind: 'webhook' as const,
      id: w.id,
      label: w.eventType,
      status: w.status,
      error: w.errorMessage,
    })),
    ...payments.map((p) => ({
      at: p.paidAt ?? p.createdAt,
      kind: 'payment' as const,
      id: p.id,
      label: p.status,
      status: p.status,
      amountPaise: p.amountPaise,
      taxPaise: p.taxPaise,
      refundedPaise: p.refundedPaise,
      // The Dodo invoice shows the full GSTIN, name and address: admins
      // see that one exists, not the link (D19).
      hasInvoice: !!p.invoiceUrl,
    })),
    ...audits.map((a) => ({
      at: a.createdAt,
      kind: 'admin' as const,
      id: a.id,
      label: a.action,
      actorUserId: a.actorUserId,
      reason: a.reason,
    })),
  ]
    .sort((a, b) => b.at.getTime() - a.at.getTime())
    .slice(0, 100);
}

/** Billing details on the detail drawer: GSTIN masked, no legal name. */
function billingDetails(sub: SubscriptionRow) {
  return {
    legalName: sub.billingLegalName ? 'on file' : null,
    gstinMasked: maskGstin(openBillingField(sub.taxId)),
    stateCode: sub.billingStateCode,
    pincode: sub.billingPincode,
  };
}

/** Business subscriptions (pa06 list, pa07 detail), read-only. */
export class AdminSubscriptionsService {
  constructor(private readonly deps: AdminDeps) {}

  private get prisma() {
    return this.deps.prisma;
  }

  /**
   * One row per business subscription (pa06). Live rows by default; a
   * `status` filter shows history. Payer emails are masked. Admin billing
   * actions are phase B (BE-PA-10): nothing here writes.
   */
  async getAllSubscriptions(
    q: AdminSubscriptionListQueryDto = {},
  ): Promise<OffsetResult<ReturnType<typeof toSubscriptionRow>>> {
    const p = offsetPage(q.page, q.limit);
    const asOf = snapshotAt(q.asOf);
    const where: Prisma.SubscriptionWhereInput = {
      AND: [subscriptionWhere(q), { createdAt: { lte: asOf } }],
    };
    const orderBy = sortOrderBy(
      q.sortBy,
      q.sortOrder,
      SUBSCRIPTION_SORT,
      'createdAt',
    ) as Prisma.SubscriptionOrderByWithRelationInput[];

    const [rows, total] = await Promise.all([
      this.prisma.subscription.findMany({
        where,
        skip: p.skip,
        take: p.limit,
        orderBy,
        include: SUBSCRIPTION_ROW_INCLUDE,
      }),
      this.prisma.subscription.count({ where }),
    ]);

    return offsetResult(
      rows.map((r) => toSubscriptionRow(r)),
      total,
      p,
      asOf,
    );
  }

  /** The four timeline sources of one subscription, read in parallel. */
  private timelineReads(id: string, sub: SubscriptionRow) {
    return Promise.all([
      this.prisma.subscriptionMrrEvent.findMany({
        where: { subscriptionId: id },
        orderBy: { occurredAt: 'desc' },
        take: 100,
      }),
      gatewaySubscriptionIdOf(sub)
        ? this.prisma.webhookEvent.findMany({
            where: { gatewaySubscriptionId: gatewaySubscriptionIdOf(sub) },
            orderBy: { createdAt: 'desc' },
            take: 100,
            select: {
              id: true,
              eventType: true,
              status: true,
              errorMessage: true,
              createdAt: true,
            },
          })
        : Promise.resolve([]),
      this.prisma.subscriptionPayment.findMany({
        where: { subscriptionId: id },
        orderBy: { createdAt: 'desc' },
        take: 100,
        select: {
          id: true,
          amountPaise: true,
          taxPaise: true,
          refundedPaise: true,
          status: true,
          paidAt: true,
          invoiceUrl: true,
          createdAt: true,
        },
      }),
      this.prisma.platformAuditLog.findMany({
        where: subscriptionAuditWhere(id, sub.businessId),
        orderBy: { createdAt: 'desc' },
        take: 100,
        select: {
          id: true,
          action: true,
          actorUserId: true,
          reason: true,
          createdAt: true,
        },
      }),
    ]);
  }

  /**
   * pa07: one subscription with its billing details (GSTIN masked) and a
   * newest-first timeline of MRR changes, webhook events (never payloads),
   * payments and admin actions. Audited as `admin.read.subscription`.
   */
  async getSubscriptionDetail(id: string, ctx: AdminContext) {
    const sub = await this.prisma.subscription.findUnique({
      where: { id },
      include: SUBSCRIPTION_ROW_INCLUDE,
    });
    if (!sub) throw new NotFoundException('Subscription not found');

    const timeline = subscriptionTimeline(await this.timelineReads(id, sub));

    await adminAudit(this.prisma, ctx, {
      action: 'admin.read.subscription',
      targetType: 'subscription',
      targetId: id,
      businessId: sub.businessId,
    });

    return {
      subscription: {
        ...toSubscriptionRow(sub),
        billingDetails: billingDetails(sub),
      },
      timeline,
    };
  }
}
