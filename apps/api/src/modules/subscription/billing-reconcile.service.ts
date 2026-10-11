import { ConflictException, Inject, Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { CronLock, getCronLock } from 'src/lib/locks';
import {
  LIVE_STATUSES,
  PLATFORM_TIME_ZONE,
  mrrOfRow,
  writePlatformAudit,
} from 'src/lib/billing';
import { PrismaService } from 'src/modules/prisma/prisma.service';
import {
  BILLING_GATEWAY,
  type BillingGateway,
  type GatewaySubscriptionSnapshot,
} from './billing-gateway';

/**
 * The daily Dodo reconcile (platform-admin brief §5 "Reconcile", phase C).
 *
 * Every Dodo-billed row that is live (or ended in the last week) is read
 * back from Dodo and compared field by field; the MRR ledger is compared
 * with the rows it should mirror. What disagrees becomes an open
 * `billing_drifts` finding on the overview's attention list. **Nothing is
 * fixed here**: money state only changes through the billing actions an
 * admin takes (or the webhooks Dodo sends); an admin then acknowledges the
 * finding with a reason. A finding that agrees again at the next run is
 * closed as `cleared` — that only closes the note, it changes no billing
 * row.
 *
 * A row Dodo can't be asked about (network, 5xx, the fake gateway's unknown
 * ids) is skipped and its findings are left as they were; a 404 is itself a
 * finding (`missing_at_dodo`).
 */

export const DRIFT_FIELDS = [
  'status',
  'plan',
  'amount',
  'cancel_at_period_end',
  'period_end',
  'scheduled_change',
  'ledger_mrr',
  'missing_at_dodo',
] as const;
export type DriftField = (typeof DRIFT_FIELDS)[number];

export interface DriftFinding {
  field: DriftField;
  ours: string | null;
  theirs: string | null;
}

export interface ReconcileRow {
  id: string;
  restaurantId: string;
  status: string;
  source: string;
  billingInterval: string;
  recurringAmountPaise: number | null;
  currency: string;
  cancelAtPeriodEnd: boolean;
  currentPeriodEnd: Date | null;
  dodoSubscriptionId: string | null;
  plan: { slug: string; dodoProductId: string | null };
  pendingPlan: { slug: string; dodoProductId: string | null } | null;
}

/** Our status → the Dodo statuses that agree with it. */
const AGREEING_STATUS: Record<string, readonly string[]> = {
  active: ['active'],
  // Dodo keeps a subscription `active` while it retries a failed renewal.
  past_due: ['past_due', 'active'],
  on_hold: ['on_hold', 'paused'],
  canceled: ['cancelled'],
  expired: ['expired'],
  failed: ['failed'],
};

/** Period ends this far apart are the same renewal (clock and zone slack). */
const PERIOD_SLACK_MS = 36 * 3_600_000;

const money = (paise: number | null | undefined, currency: string) =>
  paise == null ? null : `${currency} ${(paise / 100).toFixed(2)}`;

/**
 * Field-by-field comparison of one row with Dodo's snapshot. Pure: the
 * product → plan names come from `planOfProduct`.
 */
export function compareWithDodo(
  row: ReconcileRow,
  dodo: GatewaySubscriptionSnapshot,
  planOfProduct: (productId: string) => string | null,
): DriftFinding[] {
  const out: DriftFinding[] = [];
  const theirStatus = (dodo.status ?? '').toLowerCase();
  if (!(AGREEING_STATUS[row.status] ?? [row.status]).includes(theirStatus)) {
    out.push({
      field: 'status',
      ours: row.status,
      theirs: theirStatus || null,
    });
  }
  const live = (LIVE_STATUSES as readonly string[]).includes(row.status);
  if (!live) return out;

  if (row.plan.dodoProductId !== dodo.productId) {
    out.push({
      field: 'plan',
      ours: row.plan.slug,
      theirs: planOfProduct(dodo.productId) ?? dodo.productId,
    });
  }
  const theirCurrency = (dodo.currency ?? row.currency).toUpperCase();
  if (
    dodo.recurringPreTaxAmount !== null &&
    (dodo.recurringPreTaxAmount !== row.recurringAmountPaise ||
      theirCurrency !== row.currency.toUpperCase())
  ) {
    out.push({
      field: 'amount',
      ours: money(row.recurringAmountPaise, row.currency),
      theirs: money(dodo.recurringPreTaxAmount, theirCurrency),
    });
  }
  if (dodo.cancelAtNextBillingDate !== row.cancelAtPeriodEnd) {
    out.push({
      field: 'cancel_at_period_end',
      ours: String(row.cancelAtPeriodEnd),
      theirs: String(dodo.cancelAtNextBillingDate),
    });
  }
  const theirEnd = dodo.nextBillingDate ? new Date(dodo.nextBillingDate) : null;
  if (
    theirEnd &&
    !Number.isNaN(theirEnd.getTime()) &&
    (!row.currentPeriodEnd ||
      Math.abs(theirEnd.getTime() - row.currentPeriodEnd.getTime()) >
        PERIOD_SLACK_MS)
  ) {
    out.push({
      field: 'period_end',
      ours: row.currentPeriodEnd?.toISOString() ?? null,
      theirs: theirEnd.toISOString(),
    });
  }
  const ourPending = row.pendingPlan?.dodoProductId ?? null;
  const theirPending = dodo.scheduledChange?.productId ?? null;
  if (ourPending !== theirPending) {
    out.push({
      field: 'scheduled_change',
      ours: row.pendingPlan?.slug ?? null,
      theirs: theirPending
        ? (planOfProduct(theirPending) ?? theirPending)
        : null,
    });
  }
  return out;
}

export interface ReconcileResult {
  startedAt: Date;
  checked: number;
  skipped: number;
  drifts: number;
  cleared: number;
}

const RECENT_END_MS = 7 * 86_400_000;
const BATCH = 4;

@Injectable()
export class BillingReconcileService {
  private readonly logger = new Logger(BillingReconcileService.name);

  constructor(
    private readonly prisma: PrismaService,
    @Inject(BILLING_GATEWAY) private readonly gateway: BillingGateway,
  ) {}

  /** 03:30 IST daily, one instance at a time. */
  @Cron('0 30 3 * * *', { timeZone: PLATFORM_TIME_ZONE })
  @CronLock('billing:reconcile', { ttlMs: 30 * 60 * 1000 })
  async daily(): Promise<void> {
    const r = await this.run();
    this.logger.log(
      `Reconcile: ${r.checked} checked, ${r.skipped} skipped, ${r.drifts} open, ${r.cleared} cleared`,
    );
  }

  /**
   * A manual run (admin "Run now"): under the same lock as the cron, so the
   * two never interleave; 409 `RECONCILE_RUNNING` while one is going.
   */
  async runLocked(actorUserId: string | null): Promise<ReconcileResult> {
    const outcome = await getCronLock().runExclusive(
      'billing:reconcile',
      () => this.run(actorUserId),
      { ttlMs: 30 * 60 * 1000 },
    );
    if (outcome.ran === true) return outcome.result;
    throw new ConflictException({
      code: 'RECONCILE_RUNNING',
      message: 'A reconcile is already running. Try again in a few minutes.',
    });
  }

  async run(
    actorUserId: string | null = null,
    now = new Date(),
  ): Promise<ReconcileResult> {
    const rows = await this.prisma.subscription.findMany({
      where: {
        source: 'dodo', // dodo-only: reconcile reads Dodo rows; Razorpay joins in phase D (BE-RZP-16)
        dodoSubscriptionId: { not: null }, // dodo-only
        OR: [
          { status: { in: [...LIVE_STATUSES] } },
          { endedAt: { gte: new Date(now.getTime() - RECENT_END_MS) } },
        ],
      },
      select: {
        id: true,
        restaurantId: true,
        status: true,
        source: true,
        billingInterval: true,
        recurringAmountPaise: true,
        currency: true,
        cancelAtPeriodEnd: true,
        currentPeriodEnd: true,
        dodoSubscriptionId: true,
        plan: { select: { slug: true, dodoProductId: true } },
        pendingPlanId: true,
      },
    });
    const plans = await this.prisma.subscriptionPlan.findMany({
      select: { id: true, slug: true, dodoProductId: true },
    });
    const planById = new Map(plans.map((p) => [p.id, p]));
    const planOfProduct = (productId: string) =>
      plans.find((p) => p.dodoProductId === productId)?.slug ?? null;

    let checked = 0;
    let skipped = 0;
    const found = new Map<
      string,
      {
        row: {
          id: string;
          restaurantId: string;
          dodoSubscriptionId: string | null;
        };
        findings: DriftFinding[];
      }
    >();
    for (let i = 0; i < rows.length; i += BATCH) {
      const batch = rows.slice(i, i + BATCH);
      await Promise.all(
        batch.map(async (r) => {
          const pending = r.pendingPlanId
            ? (planById.get(r.pendingPlanId) ?? null)
            : null;
          const row: ReconcileRow = {
            ...r,
            pendingPlan: pending
              ? { slug: pending.slug, dodoProductId: pending.dodoProductId }
              : null,
          };
          try {
            const snap = await this.gateway.getSubscription(
              r.dodoSubscriptionId ?? '',
            );
            checked++;
            found.set(r.id, {
              row: r,
              findings: compareWithDodo(row, snap, planOfProduct),
            });
          } catch (err) {
            if ((err as { status?: number })?.status === 404) {
              checked++;
              found.set(r.id, {
                row: r,
                findings: [
                  { field: 'missing_at_dodo', ours: r.status, theirs: null },
                ],
              });
              return;
            }
            skipped++;
            const status = (err as { status?: number })?.status;
            // Status/name only: provider messages can echo customer details.
            this.logger.warn(
              `Reconcile: couldn't read ${r.id} from Dodo (${status ?? (err instanceof Error ? err.name : 'error')})`,
            );
          }
        }),
      );
    }

    // The ledger must mirror the rows: each business's latest ledger value
    // vs what its paying row contributes (P1). Internal, so always checked.
    await this.compareLedger(rows, found);

    let drifts = 0;
    let cleared = 0;
    await this.prisma.$transaction(async (tx) => {
      for (const [subscriptionId, { row, findings }] of found) {
        const open = await tx.billingDrift.findMany({
          where: { subscriptionId, resolvedAt: null },
          select: { id: true, field: true },
        });
        const fields = new Set(findings.map((f) => f.field));
        for (const f of findings) {
          drifts++;
          const existing = open.find((o) => o.field === f.field);
          if (existing) {
            await tx.billingDrift.update({
              where: { id: existing.id },
              data: { ours: f.ours, theirs: f.theirs, lastSeenAt: now },
            });
          } else {
            await tx.billingDrift.create({
              data: {
                subscriptionId,
                restaurantId: row.restaurantId,
                dodoSubscriptionId: row.dodoSubscriptionId,
                field: f.field,
                ours: f.ours,
                theirs: f.theirs,
                firstSeenAt: now,
                lastSeenAt: now,
              },
            });
          }
        }
        const gone = open.filter((o) => !fields.has(o.field as DriftField));
        if (gone.length) {
          cleared += gone.length;
          await tx.billingDrift.updateMany({
            where: { id: { in: gone.map((g) => g.id) } },
            data: { resolvedAt: now, resolution: 'cleared' },
          });
        }
      }
      await writePlatformAudit(tx, {
        actorUserId,
        action: 'system.billing_reconcile',
        targetType: 'billing_drift',
        targetId: null,
        after: { checked, skipped, drifts, cleared },
      });
    });
    return { startedAt: now, checked, skipped, drifts, cleared };
  }

  /**
   * Ledger vs rows. A live Dodo row whose business's latest ledger value
   * isn't what the row contributes is a `ledger_mrr` finding on that row.
   * (A business with ledger MRR and no paying row shows up the same way on
   * its most recent Dodo row, if it was checked.)
   */
  private async compareLedger(
    rows: Array<{
      id: string;
      restaurantId: string;
      status: string;
      source: string;
      billingInterval: string;
      recurringAmountPaise: number | null;
      currency: string;
      dodoSubscriptionId: string | null;
    }>,
    found: Map<
      string,
      {
        row: {
          id: string;
          restaurantId: string;
          dodoSubscriptionId: string | null;
        };
        findings: DriftFinding[];
      }
    >,
  ): Promise<void> {
    const ids = [...new Set(rows.map((r) => r.restaurantId))];
    if (!ids.length) return;
    const latest = await this.prisma.$queryRaw<
      Array<{ restaurant_id: string; mrr_after_paise: number }>
    >`
      SELECT DISTINCT ON (restaurant_id) restaurant_id, mrr_after_paise
        FROM subscription_mrr_events
       WHERE restaurant_id = ANY(${ids}::text[])
       ORDER BY restaurant_id, occurred_at DESC, created_at DESC`;
    const ledgerOf = new Map(
      latest.map((l) => [l.restaurant_id, Number(l.mrr_after_paise)]),
    );
    // One row per business decides: the live one if any, else the latest.
    const byBusiness = new Map<string, (typeof rows)[number]>();
    for (const r of rows) {
      const cur = byBusiness.get(r.restaurantId);
      const live = (LIVE_STATUSES as readonly string[]).includes(r.status);
      if (!cur || live) byBusiness.set(r.restaurantId, r);
    }
    for (const [business, r] of byBusiness) {
      const entry = found.get(r.id);
      if (!entry) continue; // skipped: leave its findings alone
      const live = (LIVE_STATUSES as readonly string[]).includes(r.status);
      const expected = live ? mrrOfRow(r) : 0;
      const ledger = ledgerOf.get(business) ?? 0;
      if (ledger !== expected) {
        entry.findings.push({
          field: 'ledger_mrr',
          ours: money(expected, r.currency),
          theirs: money(ledger, r.currency),
        });
      }
    }
  }
}
