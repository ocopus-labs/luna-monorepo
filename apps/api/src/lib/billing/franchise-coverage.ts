import { ForbiddenException } from '@nestjs/common';
import {
  featureGranted,
  grantSlugTier,
  planSlugToTier,
  tierAtLeast,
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
  /**
   * Pricing v4: a founder-owned company outlet (`companyOutletIds`). Any
   * other outlet in a brand (franchisee, co-owner, transferred away) makes
   * the brand a franchise network for HQ writes (`hqWritable` `network`).
   */
  company?: boolean;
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

/** The rows one outlet's coverage is read from. */
export interface CoverageRows {
  /** Rows that decide the entitlement, plus coverage-tier rows that may have lapsed recently. */
  subscriptions: readonly CoverageSubscriptionRow[];
  /** All live grants, plus recently ended coverage grants. */
  grantRows: readonly CoverageGrantRow[];
}

/** The moment coverage is read at and the read-only grace after a lapse. */
export interface CoverageWindow {
  now: Date;
  graceMs: number;
}

/**
 * The outlet being read. `company`: it is a same-owner company outlet of
 * its brand (`companyOutletIds`), so `company` (GROWTH+) covers it too;
 * otherwise only `franchise` (ENTERPRISE) does.
 */
export interface CoverageOutlet {
  businessId: string;
  company?: boolean;
}

/** Pure: one outlet's coverage from its rows, the Free plan and the window. */
export function coverageOf(
  outlet: CoverageOutlet,
  rows: CoverageRows,
  freePlan: PlanRef,
  window: CoverageWindow,
): OutletCoverage {
  const { businessId } = outlet;
  const company = !!outlet.company;
  const { now } = window;
  const deciding = pickEntitlementRow(
    rows.subscriptions.filter((r) => decidesEntitlement(r, now)),
  );
  const live = rows.grantRows.filter((g) => grantIsLive(g, now));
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
      company,
      graceUntil: null,
    };
  }

  // Not covered: is it inside the read-only grace of a coverage that ended?
  const until = coverageGraceUntil(rows, window, company);
  const state: CoverageState = until ? 'grace' : 'uncovered';
  return {
    businessId,
    state,
    via: null,
    scope: null,
    company,
    graceUntil: until,
  };
}

/** When each lapsed grant that would have covered the outlet stopped. */
function lapsedGrantTimes(
  grantRows: readonly CoverageGrantRow[],
  now: Date,
  company: boolean,
): Array<Date | null> {
  return grantRows
    .filter((g) => !grantIsLive(g, now) && grantCovers(g.slug, company))
    .map(grantLapsedAt);
}

/** When each coverage-tier subscription row stopped granting. */
function lapsedSubscriptionTimes(
  subscriptions: readonly CoverageSubscriptionRow[],
  now: Date,
  company: boolean,
): Date[] {
  const rule = coverageRule(company);
  return subscriptions
    .filter((r) => tierAtLeast(planSlugToTier(r.plan.slug), rule.tier))
    .map((r) => {
      // It no longer grants (or the outlet would be covered): an end still
      // ahead means it stopped early, at its last change.
      const at = subscriptionLapsedAt(r);
      return at > now ? (r.canceledAt ?? r.updatedAt) : at;
    });
}

/** When the read-only grace of a coverage that ended runs out, if still ahead. */
function coverageGraceUntil(
  rows: CoverageRows,
  window: CoverageWindow,
  company: boolean,
): Date | null {
  const { now, graceMs } = window;
  const times = [
    ...lapsedGrantTimes(rows.grantRows, now, company),
    ...lapsedSubscriptionTimes(rows.subscriptions, now, company),
  ].filter((d): d is Date => !!d && d <= now);
  if (!times.length) return null;
  const lapsed = Math.max(...times.map((d) => d.getTime()));
  const until = new Date(lapsed + graceMs);
  return until > now ? until : null;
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
  franchise: Pick<Prisma.TransactionClient['franchise'], 'findMany'>;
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

interface CompanyCandidate {
  id: string;
  ownerId: string;
  franchiseId: string;
}

/** The outlets that may be company outlets, with the brand to check. */
function companyCandidates(
  rows: ReadonlyArray<{
    id: string;
    ownerId: string;
    franchiseId: string | null;
    franchiseRelation: string | null;
  }>,
  joining?: JoiningOutlet,
): CompanyCandidate[] {
  return rows.flatMap((r): CompanyCandidate[] => {
    const franchiseId =
      r.franchiseId ??
      (joining?.businessId === r.id ? joining.franchiseId : null);
    // A franchisee outlet is never a company one, whoever owns it.
    if (!franchiseId || r.franchiseRelation === 'franchisee') return [];
    return [{ id: r.id, ownerId: r.ownerId, franchiseId }];
  });
}

/**
 * Pricing v4 L5: a business in no brand is its owner's own location, so the
 * company tools (Growth+) cover it, e.g. stock transfers between one
 * owner's outlets outside any brand (the partner rule already requires one
 * owner there). Never one joining a brand (that is checked as company).
 */
function soloOutletIds(
  rows: ReadonlyArray<{ id: string; franchiseId: string | null }>,
  joining?: JoiningOutlet,
): string[] {
  return rows
    .filter((r) => !r.franchiseId && joining?.businessId !== r.id)
    .map((r) => r.id);
}

/**
 * Pricing v4: which of `businessIds` are **same-owner company outlets**:
 * linked to a brand with `franchise_relation` company (NULL reads as
 * company, pre-LOC-1 rows) **and** owned by the brand's founder
 * (`businesses.owner_id = franchises.owner_id`, the ML-1 rule). A co-owner's
 * outlet, a franchisee outlet, or an outlet whose ownership moved away is
 * never a company outlet: it is priced as a franchise outlet (Enterprise).
 * Both facts are read from the database, never from the request. `joining`
 * is an outlet the caller has checked it owns and is adding to
 * `franchiseId` as company (it has no brand yet); it gets the same founder
 * check against that brand. An outlet in no brand is its owner's own
 * (`soloOutletIds`). Two queries; cross-tenant callers run it inside their
 * own `runCrossTenant`.
 */
export async function companyOutletIds(
  prisma: Pick<CoveragePrisma, 'business' | 'franchise'>,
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
  for (const id of soloOutletIds(rows, joining)) out.add(id);
  const candidates = companyCandidates(rows, joining);
  if (!candidates.length) return out;
  const brands = await prisma.franchise.findMany({
    where: { id: { in: [...new Set(candidates.map((c) => c.franchiseId))] } },
    select: { id: true, ownerId: true },
  });
  const founder = new Map(brands.map((b) => [b.id, b.ownerId]));
  for (const c of candidates) {
    // Never on a missing founder or owner (undefined === undefined).
    const f = founder.get(c.franchiseId);
    if (f && c.ownerId && f === c.ownerId) out.add(c.id);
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
        { businessId: id, company: company.has(id) },
        {
          subscriptions: subsBy.get(id) ?? [],
          grantRows: grantsBy.get(id) ?? [],
        },
        freePlan,
        { now, graceMs },
      ),
    );
  }
  return out;
}

/**
 * HQ may write (RX-36, pricing v4): an outlet is covered, and when the write
 * reaches franchisee outlets (`network`: a join code, or any brand-wide
 * write in a brand that has franchisees) it is covered by `franchise`
 * (Enterprise). A Growth company can't run a franchise network.
 */
export function hqWritable(
  coverage: Iterable<Pick<OutletCoverage, 'state' | 'scope'>>,
  network: boolean,
): boolean {
  for (const c of coverage) {
    if (c.state !== 'covered') continue;
    if (!network || c.scope === 'franchise') return true;
  }
  return false;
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
