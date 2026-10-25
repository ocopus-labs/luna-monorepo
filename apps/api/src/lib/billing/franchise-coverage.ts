import { ForbiddenException } from '@nestjs/common';
import { featureGranted, grantSlugTier, planSlugToTier } from '@ocopus/domain';
import type { Prisma } from '@prisma/client';
import { billingConfig, DAY_MS } from './billing-config';
import {
  entitlementOf,
  entitlementRowWhere,
  loadFreePlanRef,
  LIVE_STATUSES,
  pickEntitlementRow,
  type EntitlementPrisma,
  type PlanRef,
  type SubscriptionWithPlans,
} from './entitlement';
import { liveGrantsOf } from './feature-grants';
import { isGatewayBilled } from './gateway-billed';

/**
 * RX-36 / franchise-plan §3 "Billing and gating": Enterprise coverage per
 * outlet. An outlet is covered when its **own** entitlement grants the
 * plan-only `franchise` feature: an Enterprise subscription (paid, comp,
 * admin, trial or past-due grace), a `tier:ENTERPRISE` grant, or a
 * `franchise` grant (grandfather / comp / add-on). The answer is exactly
 * `featureGranted(tier, 'franchise', undefined, grants)` over the same
 * entitlement `resolveEntitlement` gives, built from batched reads so an HQ
 * page with 50 outlets costs three queries, not 150.
 *
 * - `covered`: HQ reports include it; it counts towards HQ writes.
 * - `grace`: its coverage ended less than `BILLING_FEATURE_GRACE_DAYS` ago
 *   (the same read-only window the plan's other extras get). HQ still
 *   reports it, but it doesn't count towards HQ writes (read-only).
 * - `uncovered`: HQ shows it as "Not on Enterprise" with no figures.
 *   Nothing is deleted; the outlet itself keeps working. The HQ activity
 *   view still lists its rows (audit is never gated, §3.7), and it keeps
 *   reading the brand catalog it joined (LOC-1); the per-outlet menu push
 *   with progress (RX-40) is where uncovered outlets get skipped.
 *
 * Never gated by coverage (§3.7): an outlet's own GST, exports, DSR and
 * audit, and leaving a franchise.
 *
 * Plain functions, no `@Injectable` (src/lib). Tenant-scoped by the ids
 * passed in; cross-business callers run it inside their own
 * `TenantContext.runCrossTenant` (as `hqScope` does).
 */

export const FRANCHISE_FEATURE = 'franchise';

/** Grants that can cover an outlet (a feature grant, or the whole tier). */
export const COVERAGE_GRANT_SLUGS = [FRANCHISE_FEATURE, 'tier:ENTERPRISE'];

export type CoverageState = 'covered' | 'grace' | 'uncovered';

export interface OutletCoverage {
  businessId: string;
  state: CoverageState;
  /** What covers it now: its plan, or a grant. Null unless covered. */
  via: 'plan' | 'grant' | null;
  /** While in grace: when HQ stops reading it. Null otherwise. */
  graceUntil: Date | null;
}

export interface CoverageSummary {
  covered: number;
  grace: number;
  uncovered: number;
  /** HQ writes are allowed: at least one covered outlet (§3.2). */
  writable: boolean;
}

/** HQ reads (rollups, compare) include it: covered or in grace. */
export function coverageReportable(state: CoverageState): boolean {
  return state !== 'uncovered';
}

export function summarizeCoverage(
  list: Iterable<Pick<OutletCoverage, 'state'>>,
): CoverageSummary {
  const out: CoverageSummary = {
    covered: 0,
    grace: 0,
    uncovered: 0,
    writable: false,
  };
  for (const c of list) out[c.state] += 1;
  out.writable = out.covered > 0;
  return out;
}

/** The subscription columns the coverage rules read (plus the plan). */
export type CoverageSubscriptionRow = SubscriptionWithPlans;

export interface CoverageGrantRow {
  businessId: string;
  slug: string;
  expiresAt: Date | null;
  endedAt: Date | null;
}

function isLive(status: string): boolean {
  return (LIVE_STATUSES as readonly string[]).includes(status);
}

/** Pure mirror of `entitlementRowWhere` for rows read with a wider filter. */
function decidesEntitlement(row: CoverageSubscriptionRow, now: Date): boolean {
  if (isLive(row.status)) return true;
  return (
    row.status === 'canceled' &&
    isGatewayBilled(row) &&
    !!row.currentPeriodEnd &&
    row.currentPeriodEnd > now
  );
}

/**
 * When a subscription row stopped granting its plan (pure). `endedAt` (the
 * row was closed) wins; otherwise the end its own kind runs to. Only read
 * for rows that no longer grant, to place the read-only grace.
 */
export function subscriptionLapsedAt(
  row: Pick<
    CoverageSubscriptionRow,
    | 'status'
    | 'source'
    | 'endedAt'
    | 'compUntil'
    | 'trialEnd'
    | 'pastDueEndsAt'
    | 'currentPeriodEnd'
    | 'canceledAt'
    | 'updatedAt'
  >,
): Date {
  if (row.endedAt) return row.endedAt;
  if (row.source === 'comp' || row.source === 'admin') {
    return row.compUntil ?? row.updatedAt;
  }
  if (row.source === 'trial' || row.status === 'trialing') {
    return row.trialEnd ?? row.updatedAt;
  }
  if (row.status === 'past_due') return row.pastDueEndsAt ?? row.updatedAt;
  // On hold: access stopped when the gateway moved it there.
  if (row.status === 'on_hold') return row.updatedAt;
  return row.currentPeriodEnd ?? row.canceledAt ?? row.updatedAt;
}

/** When a grant stopped counting: the earlier of its end and its revoke. */
export function grantLapsedAt(
  g: Pick<CoverageGrantRow, 'expiresAt' | 'endedAt'>,
): Date | null {
  if (g.endedAt && g.expiresAt) {
    return g.endedAt < g.expiresAt ? g.endedAt : g.expiresAt;
  }
  return g.endedAt ?? g.expiresAt;
}

function grantIsLive(g: CoverageGrantRow, now: Date): boolean {
  return !g.endedAt && (!g.expiresAt || g.expiresAt > now);
}

/**
 * Pure: one outlet's coverage from its subscription rows (any that decide
 * the entitlement, plus Enterprise rows that may have lapsed recently), its
 * grant rows (all live ones, plus recently ended coverage grants), the Free
 * plan and the grace length.
 */
export function coverageOf(
  businessId: string,
  subscriptions: readonly CoverageSubscriptionRow[],
  grantRows: readonly CoverageGrantRow[],
  freePlan: PlanRef,
  now: Date,
  graceMs: number,
): OutletCoverage {
  const deciding = pickEntitlementRow(
    subscriptions.filter((r) => decidesEntitlement(r, now)),
  );
  const live = grantRows.filter((g) => grantIsLive(g, now));
  const grants = liveGrantsOf(live);
  const ent = entitlementOf(businessId, deciding, freePlan, grants, null, now);
  if (featureGranted(ent.tier, FRANCHISE_FEATURE, undefined, ent.grants)) {
    // The plan alone would do it: say so (a grant on top changes nothing).
    const byPlan =
      ent.grantedTier === null &&
      planSlugToTier(ent.plan.slug) === 'ENTERPRISE';
    return {
      businessId,
      state: 'covered',
      via: byPlan ? 'plan' : 'grant',
      graceUntil: null,
    };
  }

  // Not covered: is it inside the read-only grace of a coverage that ended?
  let lapsed: Date | null = null;
  const later = (d: Date | null) => {
    if (d && d <= now && (!lapsed || d > lapsed)) lapsed = d;
  };
  for (const g of grantRows) {
    if (grantIsLive(g, now)) continue;
    if (
      g.slug === FRANCHISE_FEATURE ||
      grantSlugTier(g.slug) === 'ENTERPRISE'
    ) {
      later(grantLapsedAt(g));
    }
  }
  for (const r of subscriptions) {
    if (planSlugToTier(r.plan.slug) !== 'ENTERPRISE') continue;
    // It no longer grants (or the outlet would be covered): an end still
    // ahead means it stopped early, at its last change.
    const at = subscriptionLapsedAt(r);
    later(at > now ? (r.canceledAt ?? r.updatedAt) : at);
  }
  const until: Date | null = lapsed
    ? new Date(lapsed.getTime() + graceMs)
    : null;
  if (until && until > now) {
    return { businessId, state: 'grace', via: null, graceUntil: until };
  }
  return { businessId, state: 'uncovered', via: null, graceUntil: null };
}

export type CoveragePrisma = Pick<
  EntitlementPrisma,
  'subscription' | 'subscriptionPlan'
> & {
  businessFeatureGrant: Pick<
    Prisma.TransactionClient['businessFeatureGrant'],
    'findMany'
  >;
};

const ENTERPRISE_PLAN_WHERE: Prisma.SubscriptionPlanWhereInput = {
  OR: [{ slug: 'enterprise' }, { slug: { startsWith: 'enterprise-v' } }],
};

/**
 * Coverage of each outlet (batched: one subscription read, one grant read,
 * the Free plan). Every id passed gets an answer; an unknown id is simply
 * uncovered. Keep the id list to the outlets the caller may see.
 */
export async function outletCoverage(
  prisma: CoveragePrisma,
  businessIds: readonly string[],
  now: Date = new Date(),
  graceDays: number = billingConfig().featureGraceDays,
): Promise<Map<string, OutletCoverage>> {
  const ids = [...new Set(businessIds)];
  const out = new Map<string, OutletCoverage>();
  if (!ids.length) return out;
  const graceMs = Math.max(0, graceDays) * DAY_MS;
  const since = new Date(now.getTime() - graceMs);
  const window = { gt: since, lte: now };

  const [subs, grantRows, freePlan] = await Promise.all([
    prisma.subscription.findMany({
      where: {
        businessId: { in: ids },
        OR: [
          ...(entitlementRowWhere(now).OR ?? []),
          // Enterprise rows that may have stopped granting inside the grace
          // window (the ones `subscriptionLapsedAt` can place there).
          {
            plan: ENTERPRISE_PLAN_WHERE,
            OR: [
              { endedAt: window },
              { compUntil: window },
              { trialEnd: window },
              { pastDueEndsAt: window },
              { currentPeriodEnd: window },
              { canceledAt: window },
              { updatedAt: window },
            ],
          },
        ],
      },
      include: { plan: true, pendingPlan: true },
      orderBy: { createdAt: 'desc' },
    }) as Promise<CoverageSubscriptionRow[]>,
    prisma.businessFeatureGrant.findMany({
      where: {
        businessId: { in: ids },
        OR: [
          {
            endedAt: null,
            OR: [{ expiresAt: null }, { expiresAt: { gt: now } }],
          },
          {
            slug: { in: COVERAGE_GRANT_SLUGS },
            OR: [{ endedAt: window }, { expiresAt: window }],
          },
        ],
      },
      select: { businessId: true, slug: true, expiresAt: true, endedAt: true },
    }),
    loadFreePlanRef(prisma),
  ]);

  const subsBy = new Map<string, CoverageSubscriptionRow[]>();
  for (const r of subs) {
    const list = subsBy.get(r.businessId);
    if (list) list.push(r);
    else subsBy.set(r.businessId, [r]);
  }
  const grantsBy = new Map<string, CoverageGrantRow[]>();
  for (const g of grantRows) {
    const list = grantsBy.get(g.businessId);
    if (list) list.push(g);
    else grantsBy.set(g.businessId, [g]);
  }
  for (const id of ids) {
    out.set(
      id,
      coverageOf(
        id,
        subsBy.get(id) ?? [],
        grantsBy.get(id) ?? [],
        freePlan,
        now,
        graceMs,
      ),
    );
  }
  return out;
}

/** An outlet named in a coverage refusal (ids and names only). */
export interface CoverageRefusalOutlet {
  businessId: string;
  name?: string;
  state: CoverageState;
  graceUntil?: Date | null;
}

/**
 * 403 `FEATURE_NOT_IN_PLAN` for an HQ write without a covered outlet
 * (franchise-plan F4: `details.outlets`). The web maps the code to its
 * en/hi/mr copy and lists the outlets.
 */
export function franchiseCoverageRefusal(
  outlets: readonly CoverageRefusalOutlet[],
): ForbiddenException {
  return new ForbiddenException({
    code: 'FEATURE_NOT_IN_PLAN',
    message:
      'HQ changes need at least one outlet on the Enterprise plan. Outlets in their grace period stay read-only.',
    details: {
      feature: FRANCHISE_FEATURE,
      requiredTier: 'ENTERPRISE',
      outlets: outlets.map((o) => ({
        businessId: o.businessId,
        ...(o.name !== undefined ? { name: o.name } : {}),
        coverage: o.state,
        graceUntil: o.graceUntil ? o.graceUntil.toISOString() : null,
      })),
    },
  });
}
