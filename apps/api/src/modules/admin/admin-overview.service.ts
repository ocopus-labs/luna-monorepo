import { Prisma } from '@prisma/client';
import {
  mrrAt,
  mrrOfRow,
  replayLedger,
  type LedgerEvent,
} from 'src/lib/billing';
import { businessNames, type AdminDeps } from './admin-shared';
import { maskedActor, scrubbedAuditDetails } from './admin-redaction';

/** Reconcile finding fields, as the attention list says them. */
const DRIFT_LABEL: Record<string, string> = {
  status: 'status',
  plan: 'plan',
  amount: 'amount',
  cancel_at_period_end: 'cancel at period end',
  period_end: 'renewal date',
  scheduled_change: 'scheduled change',
  ledger_mrr: 'MRR ledger',
  missing_at_dodo: 'not found at Dodo',
};

const ATTENTION_SUBSCRIPTION_SELECT = {
  id: true,
  businessId: true,
  business: { select: { name: true } },
  plan: { select: { displayName: true } },
} as const;

type AttentionSubscription = {
  id: string;
  businessId: string | null;
  business: { name: string } | null;
  plan: { displayName: string };
};

type OverviewReads = Awaited<ReturnType<AdminOverviewService['overviewReads']>>;
type RiskReads = Awaited<ReturnType<AdminOverviewService['riskReads']>>;

function subscriptionAttention(
  kind: string,
  r: AttentionSubscription,
  label: string,
  at: Date | null,
) {
  return {
    kind,
    id: `sub:${r.id}`,
    label: `${r.plan.displayName} ${label}`,
    businessId: r.businessId,
    businessName: r.business?.name ?? null,
    at,
    targetId: r.id,
  };
}

function nameOf(names: Map<string, string>, businessId: string | null) {
  return businessId ? (names.get(businessId) ?? null) : null;
}

/** The pa01 attention list: holds, grace endings, webhooks, drifts. */
function attentionList(
  onHoldRows: OverviewReads[2],
  pastDueEnding: OverviewReads[3],
  attentionWebhooks: OverviewReads[7],
  drifts: RiskReads[2],
  names: Map<string, string>,
) {
  return [
    ...onHoldRows.map((r) =>
      subscriptionAttention('on_hold', r, 'on hold', r.updatedAt),
    ),
    ...pastDueEnding.map((r) =>
      subscriptionAttention(
        'past_due_ending',
        r,
        'payment grace ends',
        r.pastDueEndsAt,
      ),
    ),
    ...attentionWebhooks.map((w) => ({
      kind: 'webhook',
      id: `wh:${w.id}`,
      label: `${w.eventType} ${w.status === 'failed' ? 'failed' : 'needs attention'}`,
      businessId: w.businessId,
      businessName: nameOf(names, w.businessId),
      at: w.createdAt,
      targetId: w.id,
    })),
    ...drifts.map((d) => ({
      kind: 'billing_drift',
      id: `drift:${d.id}`,
      label: `Dodo disagrees: ${DRIFT_LABEL[d.field] ?? d.field}`,
      businessId: d.businessId,
      businessName: nameOf(names, d.businessId),
      at: d.lastSeenAt,
      targetId: d.subscriptionId ?? d.id,
    })),
  ];
}

const ACTIVITY_DESCRIPTIONS: Record<
  string,
  (d: any, userName: string, businessName: string) => string
> = {
  'business.create': (d, u, b) =>
    `${u} created business "${d?.businessName || b}"`,
  'business.update': (_d, u, b) => `${u} updated business "${b}"`,
  'business.status_update': (d, u, b) =>
    `${u} changed status of "${b}" to ${d?.newStatus || d?.status || 'unknown'}`,
  'order.create': (d, u, b) =>
    `${u} created order ${d?.orderNumber || ''} at "${b}"`,
  'order.update': (d, u) => `${u} updated order ${d?.orderNumber || ''}`,
  'order.cancel': (d, u) => `${u} cancelled order ${d?.orderNumber || ''}`,
  'payment.create': (_d, u, b) => `${u} processed payment at "${b}"`,
  'payment.refund': (_d, u, b) => `${u} issued refund at "${b}"`,
  'payment.split': (_d, u, b) => `${u} split payment at "${b}"`,
  'team.invite': (_d, u, b) => `${u} invited team member to "${b}"`,
  'team.remove': (_d, u, b) => `${u} removed team member from "${b}"`,
  'team.update_role': (_d, u, b) =>
    `${u} updated a team member's role at "${b}"`,
  'menu.create': (_d, u, b) => `${u} added menu item at "${b}"`,
  'menu.update': (_d, u, b) => `${u} updated menu at "${b}"`,
  'inventory.create': (_d, u, b) => `${u} added inventory item at "${b}"`,
  'inventory.adjust': (_d, u, b) => `${u} adjusted stock at "${b}"`,
  'expense.create': (_d, u, b) => `${u} logged expense at "${b}"`,
  'expense.approve': (_d, u, b) => `${u} approved expense at "${b}"`,
  'table.create': (_d, u, b) => `${u} added table at "${b}"`,
  'subscription.cancel': (_d, u) => `${u} cancelled subscription`,
  'subscription.extend_trial': (d, u) =>
    `${u} extended trial by ${d?.days || '?'} days`,
  'admin.ban_user': (d) => `Admin banned user ${d?.targetEmail || ''}`,
  'admin.unban_user': (d) => `Admin unbanned user ${d?.targetEmail || ''}`,
  'admin.update_role': (d) =>
    `Admin changed role for ${d?.targetEmail || ''} to ${d?.newRole || ''}`,
};

/** An activity feed row as read (`getActivityFeed`'s include). */
type ActivityLog = {
  id: string;
  action: string;
  resource: string;
  resourceId: string | null;
  createdAt: Date;
  details: unknown;
  user: { name: string | null; email: string; image?: string | null } | null;
  business: { name: string } | null;
};

/** The row after masking: what the description and the response read. */
type MaskedActivityLog = Omit<ActivityLog, 'details'> & {
  details: Record<string, unknown> | null;
};

function actorName(log: MaskedActivityLog): string {
  return log.user?.name || log.user?.email || 'System';
}

function formatActivityDescription(log: MaskedActivityLog): string {
  const userName = actorName(log);
  const businessName = log.business?.name || '';
  const formatter = ACTIVITY_DESCRIPTIONS[log.action];
  if (formatter) {
    try {
      return formatter(log.details, userName, businessName);
    } catch {
      // fall through to default
    }
  }
  return `${userName} performed ${log.action} on ${log.resource}`;
}

/**
 * One activity feed row. The actor's email is masked and `details` scrubbed
 * before anything reads them (CH-4c), so neither `userEmail`, the
 * `userName` fallback nor the description (`targetEmail`) carries a full
 * address.
 */
function activityRow(raw: ActivityLog) {
  const log: MaskedActivityLog = {
    ...raw,
    user: maskedActor(raw.user),
    details: scrubbedAuditDetails(raw.details),
  };
  return {
    id: log.id,
    action: log.action,
    resource: log.resource,
    resourceId: log.resourceId,
    description: formatActivityDescription(log),
    userName: actorName(log),
    userEmail: log.user?.email || null,
    userImage: log.user?.image || null,
    businessName: log.business?.name || null,
    timestamp: log.createdAt,
    details: log.details,
  };
}

/** Only rows after `since`, when it is a valid date. */
function sinceWhere(since: string | undefined): Prisma.AuditLogWhereInput {
  if (!since) return {};
  const sinceDate = new Date(since);
  return isNaN(sinceDate.getTime()) ? {} : { createdAt: { gt: sinceDate } };
}

/** The pa01 overview and the platform activity feed. */
export class AdminOverviewService {
  constructor(private readonly deps: AdminDeps) {}

  private get prisma() {
    return this.deps.prisma;
  }

  /** Ledger, trials, holds and past-due rows, read in parallel. */
  private billingReads(now: Date) {
    const in48h = new Date(now.getTime() + 48 * 3_600_000);
    return [
      // P1/P3 from the ledger (§7), INR bucket, events up to now.
      this.prisma.subscriptionMrrEvent.findMany({
        where: { currency: 'INR', occurredAt: { lte: now } },
        select: {
          id: true,
          businessId: true,
          subscriptionId: true,
          mrrAfterPaise: true,
          occurredAt: true,
          createdAt: true,
          cause: true,
        },
      }),
      this.prisma.subscription.count({
        where: { status: 'trialing', trialEnd: { gt: now } },
      }),
      this.prisma.subscription.findMany({
        where: { status: 'on_hold' },
        orderBy: { updatedAt: 'desc' },
        take: 10,
        select: { ...ATTENTION_SUBSCRIPTION_SELECT, updatedAt: true },
      }),
      this.prisma.subscription.findMany({
        where: { status: 'past_due', pastDueEndsAt: { lte: in48h } },
        orderBy: { pastDueEndsAt: 'asc' },
        take: 10,
        select: { ...ATTENTION_SUBSCRIPTION_SELECT, pastDueEndsAt: true },
      }),
      this.prisma.subscription.count({ where: { status: 'past_due' } }),
    ] as const;
  }

  /** Active businesses, webhook attention and the newest sign-ups. */
  private activityReads(now: Date) {
    return [
      this.deps.metrics.activeBusinesses(now),
      this.prisma.webhookEvent.count({
        where: { status: { in: ['needs_attention', 'failed'] } },
      }),
      this.prisma.webhookEvent.findMany({
        where: { status: { in: ['needs_attention', 'failed'] } },
        orderBy: { createdAt: 'desc' },
        take: 10,
        select: {
          id: true,
          eventType: true,
          status: true,
          createdAt: true,
          businessId: true,
        },
      }),
      this.prisma.business.findMany({
        orderBy: { createdAt: 'desc' },
        take: 5,
        select: {
          id: true,
          name: true,
          logo: true,
          type: true,
          status: true,
          createdAt: true,
        },
      }),
      this.prisma.user.findMany({
        orderBy: { createdAt: 'desc' },
        take: 5,
        select: { id: true, name: true, email: true, createdAt: true },
      }),
    ] as const;
  }

  private overviewReads(now: Date) {
    return Promise.all([...this.billingReads(now), ...this.activityReads(now)]);
  }

  /** At-risk past-due rows, the on-hold count and open billing drifts. */
  private riskReads() {
    return Promise.all([
      this.prisma.subscription.findMany({
        where: { status: 'past_due', currency: 'INR' },
        select: {
          status: true,
          source: true,
          recurringAmountPaise: true,
          billingInterval: true,
        },
      }),
      this.prisma.subscription.count({ where: { status: 'on_hold' } }),
      this.prisma.billingDrift.findMany({
        where: { resolvedAt: null },
        orderBy: { lastSeenAt: 'desc' },
        take: 10,
        select: {
          id: true,
          field: true,
          lastSeenAt: true,
          businessId: true,
          subscriptionId: true,
        },
      }),
    ]);
  }

  /**
   * pa01, phase B: the figures an operator scans and the attention list.
   * MRR is the INR bucket of paying Dodo rows' monthly-normalised recurring
   * amount (ex-GST, paise); other currencies are never added in. "Active
   * businesses" are active and took an order in the last 30 days. Revenue
   * movement, churn and collected money are phase C (pa10).
   */
  async getOverview(now = new Date()) {
    const [
      paying,
      activeTrials,
      onHoldRows,
      pastDueEnding,
      pastDue,
      activeBusinesses,
      webhooks,
      attentionWebhooks,
      recentBusinesses,
      recentUsers,
    ] = await this.overviewReads(now);
    const { mrrPaise, payingBusinesses } = mrrAt(
      replayLedger(paying as LedgerEvent[]),
      new Date(now.getTime() + 1),
    );
    const [pastDueRows, onHold, drifts] = await this.riskReads();
    const atRiskMrrPaise = pastDueRows.reduce((sum, r) => sum + mrrOfRow(r), 0);
    const names = await businessNames(this.prisma, [
      ...attentionWebhooks.map((w) => w.businessId),
      ...drifts.map((d) => d.businessId),
    ]);
    return {
      asOf: now,
      figures: {
        mrrPaise,
        payingBusinesses,
        activeTrials,
        pastDue,
        onHold,
        atRiskMrrPaise,
        activeBusinesses,
        webhooksNeedingAttention: webhooks,
      },
      attention: attentionList(
        onHoldRows,
        pastDueEnding,
        attentionWebhooks,
        drifts,
        names,
      ),
      recentBusinesses,
      recentUsers,
    };
  }

  async getActivityFeed(limit: number = 20, since?: string): Promise<any[]> {
    const safeLimit = Math.min(Math.max(limit, 1), 50);

    const logs = await this.prisma.auditLog.findMany({
      where: sinceWhere(since),
      take: safeLimit,
      orderBy: { createdAt: 'desc' },
      include: {
        user: {
          select: { id: true, name: true, email: true, image: true },
        },
        business: {
          select: { id: true, name: true },
        },
      },
    });

    return logs.map(activityRow);
  }
}
