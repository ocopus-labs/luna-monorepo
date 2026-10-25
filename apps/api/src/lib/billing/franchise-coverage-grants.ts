import { TIER_GRANT_PREFIX } from '@ocopus/domain';
import { DAY_MS } from './billing-config';
import {
  FRANCHISE_FEATURE,
  outletCoverage,
  type CoveragePrisma,
  type CoverageState,
} from './franchise-coverage';
import {
  addMonths,
  applyBusinessPlan,
  type ApplyMeta,
  type GrandfatherPrisma,
  type PlannedGrant,
} from './grandfather-v3';

/**
 * RX-36 (franchise-plan §3.6 "Grandfathering", retail-erp-plan RX-36 "comp
 * grant script for the pilot chain"): the grants that keep today's
 * franchise outlets working when coverage starts to count. Run once per
 * environment before deploying the gate (`pnpm --filter api
 * franchise:coverage-grants`, dry run unless `--apply`).
 *
 * For every active outlet of an active, finished franchise that isn't
 * covered yet:
 * - a **pilot** franchise (`pilotFranchiseIds`): a `tier:ENTERPRISE` comp
 *   for `pilotMonths` (the chain is Enterprise: HQ, transfers, everything);
 * - a design partner (a live `tier:PRO` comp, the pricing-v3 6-month comp):
 *   a `franchise` comp ending with that comp;
 * - anyone else: a 90-day `franchise` grandfather grant.
 *
 * Covered outlets get nothing. Idempotent: a (business, slug, source) row
 * that exists (live or ended) is never written again, so a second run, or a
 * grant an admin already ended, is left alone. Each business is written in
 * its own transaction under its billing lock with a tenant and a platform
 * audit row (`applyBusinessPlan`), and its cached access state is dropped
 * after commit by the caller. Reports ids, slugs and counts only.
 *
 * Plain functions, no `@Injectable` (src/lib).
 */

export const FRANCHISE_GRANDFATHER_DAYS = 90;
export const FRANCHISE_PILOT_MONTHS = 6;
export const FRANCHISE_COVERAGE_ACTOR = 'job:franchise-coverage';
const ENTERPRISE_GRANT = `${TIER_GRANT_PREFIX}ENTERPRISE`;
const PRO_GRANT = `${TIER_GRANT_PREFIX}PRO`;

export interface CoverageOutletSnapshot {
  businessId: string;
  franchiseId: string;
  coverage: CoverageState;
  /** End of a live `tier:PRO` comp (the design-partner comp), if any. */
  proCompUntil: Date | null;
  /** Every grant row it has, ended ones included: (slug, source). */
  grantRows: ReadonlyArray<{ slug: string; source: string }>;
}

export interface CoveragePlanOptions {
  now: Date;
  pilotFranchiseIds?: ReadonlySet<string>;
  pilotMonths?: number;
}

export interface CoverageGrantPlan {
  businessId: string;
  franchiseId: string;
  grants: PlannedGrant[];
  /** Why nothing is planned: `covered` or `exists:<slug>|<source>`. */
  skipped: string | null;
}

/** Pure: what one outlet gets. */
export function planCoverageGrant(
  o: CoverageOutletSnapshot,
  opts: CoveragePlanOptions,
): CoverageGrantPlan {
  const base = {
    businessId: o.businessId,
    franchiseId: o.franchiseId,
    grants: [] as PlannedGrant[],
  };
  if (o.coverage === 'covered') return { ...base, skipped: 'covered' };
  let g: PlannedGrant;
  if (opts.pilotFranchiseIds?.has(o.franchiseId)) {
    g = {
      slug: ENTERPRISE_GRANT,
      source: 'comp',
      expiresAt: addMonths(
        opts.now,
        opts.pilotMonths ?? FRANCHISE_PILOT_MONTHS,
      ),
      because: 'pilot',
    };
  } else if (o.proCompUntil && o.proCompUntil > opts.now) {
    g = {
      slug: FRANCHISE_FEATURE,
      source: 'comp',
      expiresAt: o.proCompUntil,
      because: 'design-partner',
    };
  } else {
    g = {
      slug: FRANCHISE_FEATURE,
      source: 'grandfather',
      expiresAt: new Date(
        opts.now.getTime() + FRANCHISE_GRANDFATHER_DAYS * DAY_MS,
      ),
      because: 'existing-outlet',
    };
  }
  if (o.grantRows.some((r) => r.slug === g.slug && r.source === g.source)) {
    return { ...base, skipped: `exists:${g.slug}|${g.source}` };
  }
  return { ...base, grants: [g], skipped: null };
}

export type CoverageGrantsPrisma = GrandfatherPrisma & CoveragePrisma;

/**
 * Every outlet of a franchise (not deleted), with its coverage, design-
 * partner comp and grant rows. Platform-wide read (a one-off job); every
 * write is scoped to one business.
 */
export async function loadCoverageSnapshots(
  prisma: CoverageGrantsPrisma,
  now: Date,
  onlyFranchiseIds?: readonly string[],
): Promise<CoverageOutletSnapshot[]> {
  const outlets = await prisma.business.findMany({
    where: {
      franchiseId: onlyFranchiseIds?.length
        ? { in: [...onlyFranchiseIds] }
        : { not: null },
      // Live outlets of live, finished brands only: a suspended or draft
      // brand, or a suspended / closing outlet, gets nothing.
      status: 'active',
      franchise: { status: 'active', incomplete: false },
    },
    select: { id: true, franchiseId: true },
    orderBy: { id: 'asc' },
  });
  const ids = outlets.map((o) => o.id);
  if (!ids.length) return [];
  const [coverage, rows] = await Promise.all([
    outletCoverage(prisma, ids, now),
    prisma.businessFeatureGrant.findMany({
      where: { businessId: { in: ids } },
      select: {
        businessId: true,
        slug: true,
        source: true,
        expiresAt: true,
        endedAt: true,
      },
    }),
  ]);
  return outlets.map((o) => {
    const mine = rows.filter((r) => r.businessId === o.id);
    const proComp = mine.find(
      (r) =>
        r.slug === PRO_GRANT &&
        r.source === 'comp' &&
        !r.endedAt &&
        r.expiresAt &&
        r.expiresAt > now,
    );
    return {
      businessId: o.id,
      franchiseId: o.franchiseId!,
      coverage: coverage.get(o.id)?.state ?? 'uncovered',
      proCompUntil: proComp?.expiresAt ?? null,
      grantRows: mine.map((r) => ({ slug: r.slug, source: r.source })),
    };
  });
}

export interface CoverageGrantsReport {
  dryRun: boolean;
  now: Date;
  franchises: number;
  outlets: number;
  covered: number;
  /** Planned (dry run) or inserted (apply) per `slug|source`. */
  grantCounts: Record<string, number>;
  perOutlet: Array<{
    businessId: string;
    franchiseId: string;
    grant: {
      slug: string;
      source: string;
      expiresAt: string;
      because: string;
    } | null;
    skipped: string | null;
  }>;
  unknownPilotIds: string[];
  inserted: number;
  failed: Array<{ businessId: string; error: string }>;
}

export interface CoverageGrantsOptions {
  apply: boolean;
  now?: Date;
  pilotFranchiseIds?: readonly string[];
  pilotMonths?: number;
  /** Limit to these franchises (a staged rollout, tests). */
  onlyFranchiseIds?: readonly string[];
  afterCommit?: (businessId: string) => Promise<void>;
}

const META: ApplyMeta = {
  actor: FRANCHISE_COVERAGE_ACTOR,
  reasonOf: (g) =>
    g.because === 'pilot'
      ? 'Franchise HQ: pilot chain Enterprise comp'
      : g.because === 'design-partner'
        ? 'Franchise HQ: design-partner franchise comp (ends with the Pro comp)'
        : `Franchise HQ: ${FRANCHISE_GRANDFATHER_DAYS}-day grandfather grant for an existing outlet`,
};

export async function runCoverageGrants(
  prisma: CoverageGrantsPrisma,
  opts: CoverageGrantsOptions,
): Promise<CoverageGrantsReport> {
  const now = opts.now ?? new Date();
  const snapshots = await loadCoverageSnapshots(
    prisma,
    now,
    opts.onlyFranchiseIds,
  );
  const pilot = new Set(opts.pilotFranchiseIds ?? []);
  const franchises = new Set(snapshots.map((s) => s.franchiseId));
  const report: CoverageGrantsReport = {
    dryRun: !opts.apply,
    now,
    franchises: franchises.size,
    outlets: snapshots.length,
    covered: snapshots.filter((s) => s.coverage === 'covered').length,
    grantCounts: {},
    perOutlet: [],
    unknownPilotIds: [...pilot].filter((id) => !franchises.has(id)),
    inserted: 0,
    failed: [],
  };
  const bump = (k: string) => {
    report.grantCounts[k] = (report.grantCounts[k] ?? 0) + 1;
  };
  for (const snap of snapshots) {
    const plan = planCoverageGrant(snap, {
      now,
      pilotFranchiseIds: pilot,
      pilotMonths: opts.pilotMonths,
    });
    const g = plan.grants[0];
    report.perOutlet.push({
      businessId: plan.businessId,
      franchiseId: plan.franchiseId,
      grant: g
        ? {
            slug: g.slug,
            source: g.source,
            expiresAt: g.expiresAt.toISOString(),
            because: g.because,
          }
        : null,
      skipped: plan.skipped,
    });
    if (!g) continue;
    if (!opts.apply) {
      bump(`${g.slug}|${g.source}`);
      continue;
    }
    try {
      const r = await applyBusinessPlan(
        prisma,
        { businessId: plan.businessId, grants: plan.grants, enable: [] },
        META,
      );
      for (const i of r.inserted) bump(`${i.slug}|${i.source}`);
      report.inserted += r.inserted.length;
      if (r.inserted.length && opts.afterCommit) {
        await opts.afterCommit(plan.businessId).catch(() => undefined);
      }
    } catch (err) {
      report.failed.push({
        businessId: plan.businessId,
        error: err instanceof Error ? err.name : 'Error',
      });
    }
  }
  return report;
}
