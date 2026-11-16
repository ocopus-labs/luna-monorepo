import { ForbiddenException } from '@nestjs/common';
import {
  featureGranted,
  grantSlugTier,
  planSlugToTier,
  tierAtLeast,
  USER_ROLES,
  type FeatureTier,
} from '@ocopus/domain';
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
 * RX-36 / franchise-plan §3 "Billing and gating": HQ coverage per outlet.
 * An outlet is covered when its **own** entitlement grants:
 *
 * - the plan-only `franchise` feature (any outlet): an Enterprise
 *   subscription (paid, comp, admin, trial or past-due grace), a
 *   `tier:ENTERPRISE` grant, or a `franchise` grant (grandfather / comp /
 *   add-on); or
 * - pricing v4 (DECISIONS #7): the plan-only `company` feature (GROWTH and
 *   up, a `tier:GROWTH`+ grant or a `company` grant), **only** for a
 *   same-owner company outlet (`companyOutletIds`): linked to the brand as
 *   `company` and owned by an active franchise owner of that brand. A
 *   franchisee outlet (someone else's business) still needs `franchise`.
 *
 * The answer is exactly `featureGranted(tier, slug, undefined, grants)` over
 * the same entitlement `resolveEntitlement` gives, built from batched reads
 * so an HQ page with 50 outlets costs five queries, not 250.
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
/** Pricing v4: HQ for a same-owner company (GROWTH). */
export const COMPANY_FEATURE = 'company';

/** The lowest tier that covers a company outlet (`company`'s tier). */
const COMPANY_TIER: FeatureTier = 'GROWTH';

/**
 * Grants that can cover an outlet (a feature grant, or a whole tier): the
 * franchise ones for any outlet, the company ones for a company outlet.
 */
export const COVERAGE_GRANT_SLUGS = [
  FRANCHISE_FEATURE,
  'tier:ENTERPRISE',
  COMPANY_FEATURE,
  'tier:GROWTH',
  'tier:PRO',
];

/** What covers an outlet: the franchise network, or the owner's company. */
export type CoverageScope = 'franchise' | 'company';

export type CoverageState = 'covered' | 'grace' | 'uncovered';

export interface OutletCoverage {
  businessId: string;
  state: CoverageState;
  /** What covers it now: its plan, or a grant. Null unless covered. */
  via: 'plan' | 'grant' | null;
  /**
   * Pricing v4: covered as a franchise outlet (`franchise`, ENTERPRISE) or
   * as a same-owner company outlet (`company`, GROWTH+). Null unless covered.
   * Franchise-network actions (join codes) need a `franchise` one.
   */
  scope?: CoverageScope | null;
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

/** The tier and the feature slug that cover an outlet of this kind. */
function coverageRule(company: boolean): {
  tier: FeatureTier;
  slug: string;
} {
  return company
    ? { tier: COMPANY_TIER, slug: COMPANY_FEATURE }
    : { tier: 'ENTERPRISE', slug: FRANCHISE_FEATURE };
}

/** Whether a (lapsed) grant would have covered an outlet of this kind. */
function grantCovers(slug: string, company: boolean): boolean {
  if (slug === FRANCHISE_FEATURE) return true;
  const rule = coverageRule(company);
  if (slug === rule.slug) return true;
  const tier = grantSlugTier(slug);
  return !!tier && tierAtLeast(tier, rule.tier);
}

/** What covers an outlet with this entitlement now, or null. */
function coverageScope(
  tier: FeatureTier,
  grants: readonly string[],
  company: boolean,
): CoverageScope | null {
  if (featureGranted(tier, FRANCHISE_FEATURE, undefined, grants)) {
    return 'franchise';
  }
  if (company && featureGranted(tier, COMPANY_FEATURE, undefined, grants)) {
    return 'company';
  }
  return null;
}

/**
 * Pure: one outlet's coverage from its subscription rows (any that decide
 * the entitlement, plus coverage-tier rows that may have lapsed recently),
 * its grant rows (all live ones, plus recently ended coverage grants), the
 * Free plan and the grace length. `company`: it is a same-owner company
 * outlet of its brand (`companyOutletIds`), so `company` (GROWTH+) covers
 * it too; otherwise only `franchise` (ENTERPRISE) does.
 */
export function coverageOf(
  businessId: string,
  subscriptions: readonly CoverageSubscriptionRow[],
  grantRows: readonly CoverageGrantRow[],
  freePlan: PlanRef,
  now: Date,
  graceMs: number,
  company = false,
): OutletCoverage {
  const deciding = pickEntitlementRow(
    subscriptions.filter((r) => decidesEntitlement(r, now)),
  );
  const live = grantRows.filter((g) => grantIsLive(g, now));
  const grants = liveGrantsOf(live);
  const ent = entitlementOf(businessId, deciding, freePlan, grants, null, now);
  const scope = coverageScope(ent.tier, ent.grants, company);
  if (scope) {
    // The plan alone would do it: say so (a grant on top changes nothing).
    const byPlan =
      ent.grantedTier === null &&
      tierAtLeast(
        planSlugToTier(ent.plan.slug),
        coverageRule(scope === 'company').tier,
      );
    return {
      businessId,
      state: 'covered',
      via: byPlan ? 'plan' : 'grant',
      scope,
      graceUntil: null,
    };
  }

  // Not covered: is it inside the read-only grace of a coverage that ended?
  const until = coverageGraceUntil(
    subscriptions,
    grantRows,
    now,
    graceMs,
    company,
  );
  if (until && until > now) {
    return {
      businessId,
      state: 'grace',
      via: null,
      scope: null,
      graceUntil: until,
    };
  }
  return {
    businessId,
    state: 'uncovered',
    via: null,
    scope: null,
    graceUntil: null,
  };
}

/** When the read-only grace of a coverage that ended runs out (or null). */
function coverageGraceUntil(
  subscriptions: readonly CoverageSubscriptionRow[],
  grantRows: readonly CoverageGrantRow[],
  now: Date,
  graceMs: number,
  company: boolean,
): Date | null {
  const rule = coverageRule(company);
  let lapsed: Date | null = null;
  const later = (d: Date | null) => {
    if (d && d <= now && (!lapsed || d > lapsed)) lapsed = d;
  };
  for (const g of grantRows) {
    if (!grantIsLive(g, now) && grantCovers(g.slug, company)) {
      later(grantLapsedAt(g));
    }
  }
  for (const r of subscriptions) {
    if (!tierAtLeast(planSlugToTier(r.plan.slug), rule.tier)) continue;
    // It no longer grants (or the outlet would be covered): an end still
    // ahead means it stopped early, at its last change.
    const at = subscriptionLapsedAt(r);
    later(at > now ? (r.canceledAt ?? r.updatedAt) : at);
  }
  const at = lapsed as Date | null;
  return at ? new Date(at.getTime() + graceMs) : null;
}

export type CoveragePrisma = Pick<
  EntitlementPrisma,
  'subscription' | 'subscriptionPlan'
> & {
  businessFeatureGrant: Pick<
    Prisma.TransactionClient['businessFeatureGrant'],
    'findMany'
  >;
  business: Pick<Prisma.TransactionClient['business'], 'findMany'>;
  franchiseUser: Pick<Prisma.TransactionClient['franchiseUser'], 'findMany'>;
};

/** Plans whose lapse can open a coverage grace (GROWTH and up). */
const COVERAGE_PLAN_WHERE: Prisma.SubscriptionPlanWhereInput = {
  OR: ['growth', 'pro', 'enterprise'].flatMap((family) => [
    { slug: family },
    { slug: { startsWith: `${family}-v` } },
  ]),
};

/** An outlet about to join a brand as a company outlet (`addBusiness`). */
export interface JoiningOutlet {
  businessId: string;
  franchiseId: string;
}

/**
 * Pricing v4: which of `businessIds` are **same-owner company outlets**:
 * linked to a brand with `franchise_relation` company (NULL reads as
 * company, pre-LOC-1 rows) **and** owned by a user who is an active
 * `franchise_owner` of that same brand. Both are read from the database,
 * never from the request: a franchisee outlet (relation `franchisee`, or an
 * owner who isn't a brand owner, e.g. after an ownership transfer) is never
 * a company outlet. `joining` is an outlet the caller has checked it owns
 * and is adding to `franchiseId` as company (it has no brand yet); it gets
 * the same owner check against that brand. Two queries; cross-tenant
 * callers run it inside their own `runCrossTenant`.
 */
export async function companyOutletIds(
  prisma: Pick<CoveragePrisma, 'business' | 'franchiseUser'>,
  businessIds: readonly string[],
  joining?: JoiningOutlet,
): Promise<Set<string>> {
  const out = new Set<string>();
  if (!businessIds.length) return out;
  const rows = await prisma.business.findMany({
    where: { id: { in: [...businessIds] } },
    select: {
      id: true,
      ownerId: true,
      franchiseId: true,
      franchiseRelation: true,
    },
  });
  const candidates: Array<{
    id: string;
    ownerId: string;
    franchiseId: string;
  }> = [];
  for (const r of rows) {
    if (r.franchiseId) {
      if (r.franchiseRelation === 'franchisee') continue;
      candidates.push({
        id: r.id,
        ownerId: r.ownerId,
        franchiseId: r.franchiseId,
      });
    } else if (joining?.businessId === r.id) {
      candidates.push({
        id: r.id,
        ownerId: r.ownerId,
        franchiseId: joining.franchiseId,
      });
    }
  }
  if (!candidates.length) return out;
  const owners = await prisma.franchiseUser.findMany({
    where: {
      franchiseId: { in: [...new Set(candidates.map((c) => c.franchiseId))] },
      userId: { in: [...new Set(candidates.map((c) => c.ownerId))] },
      status: 'active',
      role: USER_ROLES.FRANCHISE_OWNER,
    },
    select: { franchiseId: true, userId: true },
  });
  const owns = new Set(owners.map((o) => `${o.franchiseId}:${o.userId}`));
  for (const c of candidates) {
    if (owns.has(`${c.franchiseId}:${c.ownerId}`)) out.add(c.id);
  }
  return out;
}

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
  opts: { joining?: JoiningOutlet } = {},
): Promise<Map<string, OutletCoverage>> {
  const ids = [...new Set(businessIds)];
  const out = new Map<string, OutletCoverage>();
  if (!ids.length) return out;
  const graceMs = Math.max(0, graceDays) * DAY_MS;
  const since = new Date(now.getTime() - graceMs);
  const window = { gt: since, lte: now };

  const [subs, grantRows, freePlan, company] = await Promise.all([
    prisma.subscription.findMany({
      where: {
        businessId: { in: ids },
        OR: [
          ...(entitlementRowWhere(now).OR ?? []),
          // Coverage-tier rows that may have stopped granting inside the
          // grace window (the ones `subscriptionLapsedAt` can place there).
          {
            plan: COVERAGE_PLAN_WHERE,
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
    companyOutletIds(prisma, ids, opts.joining),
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
        company.has(id),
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
 * en/hi/mr copy and lists the outlets. `network`: the write is a
 * franchise-network one (join codes for franchisees), which only
 * `franchise` (ENTERPRISE) covers; otherwise a company outlet on Growth or
 * above is enough (pricing v4), so the refusal names Growth.
 */
export function franchiseCoverageRefusal(
  outlets: readonly CoverageRefusalOutlet[],
  opts: { network?: boolean } = {},
): ForbiddenException {
  const network = !!opts.network;
  return new ForbiddenException({
    code: 'FEATURE_NOT_IN_PLAN',
    message: network
      ? 'Inviting franchisees needs an outlet on the Enterprise plan. Outlets in their grace period stay read-only.'
      : 'HQ changes need at least one of your own outlets on Growth or above (franchisee outlets on Enterprise). Outlets in their grace period stay read-only.',
    details: {
      feature: network ? FRANCHISE_FEATURE : COMPANY_FEATURE,
      requiredTier: network ? 'ENTERPRISE' : COMPANY_TIER,
      outlets: outlets.map((o) => ({
        businessId: o.businessId,
        ...(o.name !== undefined ? { name: o.name } : {}),
        coverage: o.state,
        graceUntil: o.graceUntil ? o.graceUntil.toISOString() : null,
      })),
    },
  });
}
