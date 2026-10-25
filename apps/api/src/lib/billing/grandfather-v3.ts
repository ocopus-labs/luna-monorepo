import {
  featureGranted,
  getDependencies,
  getFeatureBySlug,
  getFeatureTypeConfig,
  resolveStorefrontSettings,
  tierGrantSlug,
  tierWithGrants,
  type FeatureGrantSource,
  type FeatureTier,
} from '@ocopus/domain';
import type { Prisma } from '@prisma/client';
import { DAY_MS } from './billing-config';
import { resolveEntitlement } from './entitlement';
import { liveGrantsOf } from './feature-grants';
import { writePlatformAudit } from './platform-audit';
import { PLANS_V3_LIMITS } from './plans-v3';

/**
 * Pricing v3 P3 (`tmp-inv/pricing-v3/IMPLEMENTATION.md` §7, PLANS.md §8 and
 * §10): the one-off grandfather run that must happen before the P4 gates
 * ship. For every business it
 *
 * 1. reads what the business is **using** today that v3 moves above its
 *    plan (usage signals, below);
 * 2. plans a `grandfather` grant per such feature for 90 days and a 6-month
 *    `comp` `tier:PRO` grant for the businesses the operator names. User
 *    decisions 2026-10-24: a business on a **trial** gets no grandfather
 *    grant (a trial ending is the normal moment to pick a plan), and more
 *    paired devices than the tier's v3 limit gets **no** grant either: the
 *    devices keep working and are never revoked, new pairing is refused
 *    (`DEVICE_LIMIT`, P4) until the owner upgrades. Those businesses are
 *    listed in the report (`devicesOverLimit`), report-only;
 * 3. switches the guest channels it was already running (online ordering,
 *    reviews, online bookings) on in `enabledFeatures`, so the P4 gates,
 *    which read the toggle too, don't refuse an existing user.
 *
 * Dry run by default. Idempotent: a grant is only ever inserted when no row
 * exists for (business, slug, source), ended rows included, so a second run
 * (or a run after an admin revoked a grant) inserts nothing. Each business is
 * one transaction under its billing lock, with a tenant audit row and a
 * platform audit row per grant (actor: the job, `createdBy`
 * `GRANDFATHER_ACTOR`), like the admin grants API.
 *
 * Plain functions, no `@Injectable` (src/lib).
 */

export const GRANDFATHER_DAYS = 90;
export const COMP_MONTHS = 6;
export const COMP_TIER: FeatureTier = 'PRO';
/** `createdBy` of every grant this job writes (no user: the job). */
export const GRANDFATHER_ACTOR = 'job:pricing-v3-grandfather';
/** Clock-ins inside this window count as using attendance. */
export const CLOCK_IN_WINDOW_DAYS = 30;
/** The one accounting export that stays on every plan. */
export const CSV_ACCOUNTING_PROVIDER = 'generic';

/** What a business is using today, as read from its data. */
export interface UsageSignals {
  /** `settings.ordering.onlineOrdering.enabled`. */
  onlineOrdering: boolean;
  /** Any visit or dish review, or the public reviews page switched on. */
  reviews: boolean;
  /** `settings.onlineBooking` saved (any value). */
  onlineBookings: boolean;
  /** A storefront theme, announcement, featured row or menu link saved. */
  guestTheme: boolean;
  /** Paired shared devices not revoked. */
  activeDevices: number;
  /** A clock-in in the last `CLOCK_IN_WINDOW_DAYS`. */
  recentClockIns: boolean;
  /** An accounting export with a provider other than generic CSV. */
  nonCsvAccountingExport: boolean;
  /** A live device designated as the LAN hub. */
  lanHub: boolean;
  /** An enabled auto-reorder rule. */
  autoReorderRules: boolean;
}

/**
 * Signal → the registry slug it uses. Not here on purpose:
 * - `ai-assistant` moved **down** (PRO → GROWTH), nobody loses it;
 * - `white-label` moved down (ENTERPRISE → PRO) and nobody can remove
 *   "Powered by Luna" today (`STOREFRONT_PLAN_POLICY.poweredByRemovable`
 *   is false), so it can't be in use.
 */
export const SIGNAL_SLUGS: ReadonlyArray<
  [Exclude<keyof UsageSignals, 'activeDevices'>, string]
> = [
  ['onlineOrdering', 'online-ordering'],
  ['reviews', 'reviews'],
  ['onlineBookings', 'online-bookings'],
  ['guestTheme', 'guest-page-themes'],
  ['recentClockIns', 'attendance'],
  ['nonCsvAccountingExport', 'accounting-integrations'],
  ['lanHub', 'lan-hub'],
  ['autoReorderRules', 'inventory-automation'],
];

/** The guest channels whose toggle the run switches on (step 3). */
export const CHANNEL_SLUGS = [
  'online-ordering',
  'reviews',
  'online-bookings',
] as const;

const obj = (v: unknown): Record<string, unknown> =>
  v && typeof v === 'object' && !Array.isArray(v)
    ? (v as Record<string, unknown>)
    : {};

/** Pure: the settings-only signals of a business. */
export function settingsSignals(settings: unknown): Pick<
  UsageSignals,
  'onlineOrdering' | 'onlineBookings' | 'guestTheme'
> & {
  publicReviews: boolean;
} {
  const s = obj(settings);
  const online = obj(obj(s.ordering).onlineOrdering);
  const rawStorefront = obj(s.storefront);
  const storefront = resolveStorefrontSettings(s.storefront);
  const theme = storefront.theme;
  const guestTheme =
    theme.basePalette !== null ||
    theme.accent !== null ||
    theme.mode !== 'auto' ||
    theme.font !== 'default' ||
    storefront.announcement !== null ||
    storefront.featured.itemIds.length > 0 ||
    !!storefront.featured.title ||
    storefront.links.length > 0;
  return {
    onlineOrdering: online.enabled === true,
    onlineBookings:
      s.onlineBooking !== undefined &&
      s.onlineBooking !== null &&
      typeof s.onlineBooking === 'object',
    guestTheme,
    publicReviews: obj(rawStorefront.reviews).public === true,
  };
}

/** The v3 device limit of a tier (-1 unlimited). */
export function deviceLimitOf(tier: FeatureTier): number {
  return PLANS_V3_LIMITS[tier.toLowerCase()]?.maxDevices ?? -1;
}

export interface BusinessSnapshot {
  id: string;
  slug: string;
  type: string;
  /** RX-08: `warehouse` narrows what is offered (absent = store). */
  businessKind?: string;
  enabledFeatures: string[];
  /** The tier the business keeps without grants (a trial counts as FREE). */
  baseTier: FeatureTier;
  /** On an app-side trial now: no grandfather grants (decision 2026-10-24). */
  trial?: boolean;
  /** Its live grant slugs now (feature and `tier:` slugs). */
  liveGrants: string[];
  /** Every grant row it has, ended ones included: (slug, source). */
  grantRows: ReadonlyArray<{ slug: string; source: string }>;
  signals: UsageSignals;
}

export interface PlannedGrant {
  slug: string;
  source: FeatureGrantSource;
  expiresAt: Date;
  /** Why: the signal, `devices:<n>` or `comp`. */
  because: string;
}

export interface SkippedGrant {
  slug: string;
  reason:
    | 'covered' // the plan or a live grant already gives it
    | 'exists' // a row for (slug, source) exists (maybe ended)
    | 'not-offered' // the business type doesn't offer it
    | 'trial'; // on a trial: it picks a plan when the trial ends
}

/** More paired devices than the tier allows: reported, never granted. */
export interface DevicesOverLimit {
  used: number;
  limit: number;
}

export interface BusinessPlan {
  businessId: string;
  slug: string;
  baseTier: FeatureTier;
  grants: PlannedGrant[];
  skipped: SkippedGrant[];
  /** Channel toggles to switch on. */
  enable: string[];
  /** Channels in use but left off (a dependency is off). */
  enableSkipped: Array<{ slug: string; reason: 'dependency-off' }>;
  /** Report-only: over the v3 device limit (pairing new ones is refused). */
  devicesOverLimit: DevicesOverLimit | null;
}

export interface PlanOptions {
  now: Date;
  /** The businesses that get the 6-month Pro comp. */
  compIds: ReadonlySet<string>;
  /** Plan the channel toggles too (default true). */
  enableChannels?: boolean;
}

/** `date` + n calendar months (UTC), clamped to the month's last day. */
export function addMonths(date: Date, months: number): Date {
  const d = new Date(date.getTime());
  const day = d.getUTCDate();
  d.setUTCDate(1);
  d.setUTCMonth(d.getUTCMonth() + months);
  const last = new Date(
    Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0),
  ).getUTCDate();
  d.setUTCDate(Math.min(day, last));
  return d;
}

/** Whether a business type offers a slug (plan-only features: every type). */
function offered(type: string, slug: string, businessKind?: string): boolean {
  const def = getFeatureBySlug(slug);
  if (!def) return false;
  if (def.planOnly) return true;
  const cfg = getFeatureTypeConfig(type, businessKind);
  return (
    cfg.coreFeatures.includes(slug) || cfg.availableFeatures.includes(slug)
  );
}

/**
 * Pure: what the run would do for one business. Comp first (it covers
 * everything up to Pro, so a comped business gets no grandfather grant for
 * those), then one grant per feature in use that the plan, a live grant or
 * the comp doesn't cover. A trial gets no grandfather grant. Devices over
 * the limit are only reported.
 */
export function planBusiness(
  b: BusinessSnapshot,
  opts: PlanOptions,
): BusinessPlan {
  const hasRow = (slug: string, source: string) =>
    b.grantRows.some((r) => r.slug === slug && r.source === source);
  // What already covers a feature: the live grants and the comp.
  const pool = new Set(b.liveGrants);
  const grandfatherEnds = new Date(
    opts.now.getTime() + GRANDFATHER_DAYS * DAY_MS,
  );
  const out: BusinessPlan = {
    businessId: b.id,
    slug: b.slug,
    baseTier: b.baseTier,
    grants: [],
    skipped: [],
    enable: [],
    enableSkipped: [],
    devicesOverLimit: null,
  };
  const grant = (
    slug: string,
    source: FeatureGrantSource,
    expiresAt: Date,
    because: string,
  ) => {
    out.grants.push({ slug, source, expiresAt, because });
    pool.add(slug);
  };

  // 1. The comp (an explicit operator list).
  if (opts.compIds.has(b.id)) {
    const slug = tierGrantSlug(COMP_TIER);
    if (hasRow(slug, 'comp')) out.skipped.push({ slug, reason: 'exists' });
    else grant(slug, 'comp', addMonths(opts.now, COMP_MONTHS), 'comp');
  }

  // 2. Devices over the tier's v3 limit (the comp's tier counts): reported
  // only. They keep working; pairing another is refused until an upgrade.
  const effective = tierWithGrants(b.baseTier, [...pool]);
  const limit = deviceLimitOf(effective);
  if (limit !== -1 && b.signals.activeDevices > limit) {
    out.devicesOverLimit = { used: b.signals.activeDevices, limit };
  }

  // 3. Every feature in use that the plan and the grants above don't cover.
  // A trial gets none: its end is the moment to pick a plan.
  for (const [signal, slug] of SIGNAL_SLUGS) {
    if (!b.signals[signal]) continue;
    if (!offered(b.type, slug, b.businessKind)) {
      out.skipped.push({ slug, reason: 'not-offered' });
      continue;
    }
    if (featureGranted(b.baseTier, slug, b.enabledFeatures, [...pool])) {
      out.skipped.push({ slug, reason: 'covered' });
      continue;
    }
    if (b.trial) {
      out.skipped.push({ slug, reason: 'trial' });
      continue;
    }
    if (hasRow(slug, 'grandfather')) {
      out.skipped.push({ slug, reason: 'exists' });
      continue;
    }
    grant(slug, 'grandfather', grandfatherEnds, signal);
  }

  // 4. The guest channels it was running before the slugs existed.
  if (opts.enableChannels !== false) {
    const channelSignal: Record<(typeof CHANNEL_SLUGS)[number], boolean> = {
      'online-ordering': b.signals.onlineOrdering,
      reviews: b.signals.reviews,
      'online-bookings': b.signals.onlineBookings,
    };
    const core = getFeatureTypeConfig(b.type, b.businessKind).coreFeatures;
    for (const slug of CHANNEL_SLUGS) {
      if (!channelSignal[slug]) continue;
      if (b.enabledFeatures.includes(slug)) continue;
      if (!offered(b.type, slug, b.businessKind)) continue;
      const depsOn = getDependencies(slug).every(
        (d) => b.enabledFeatures.includes(d) || core.includes(d),
      );
      if (!depsOn) {
        out.enableSkipped.push({ slug, reason: 'dependency-off' });
        continue;
      }
      out.enable.push(slug);
    }
  }
  return out;
}

// ── Reading the database ──────────────────────────────────────────────

type CountRow = { businessId: string | null; _count: { _all: number } };

/** Narrow client the run needs (the real PrismaClient satisfies it). */
export type GrandfatherPrisma = Prisma.TransactionClient & {
  $transaction: <T>(
    fn: (tx: Prisma.TransactionClient) => Promise<T>,
  ) => Promise<T>;
};

const countMap = (rows: ReadonlyArray<CountRow>) => {
  const m = new Map<string, number>();
  for (const r of rows) if (r.businessId) m.set(r.businessId, r._count._all);
  return m;
};

/**
 * Read every business's snapshot. Platform-wide reads (a one-off platform
 * job, like the trim and lapse crons): every count is grouped by
 * `businessId`, and every write below is scoped to one business.
 */
export async function loadSnapshots(
  prisma: GrandfatherPrisma,
  now: Date,
  onlyIds?: readonly string[],
): Promise<BusinessSnapshot[]> {
  const idFilter = onlyIds?.length ? { in: [...onlyIds] } : undefined;
  const scoped = idFilter ? { businessId: idFilter } : {};
  const businesses = await prisma.business.findMany({
    where: {
      status: { not: 'deleted' },
      ...(idFilter ? { id: idFilter } : {}),
    },
    select: {
      id: true,
      slug: true,
      type: true,
      businessKind: true,
      enabledFeatures: true,
      settings: true,
    },
    orderBy: { createdAt: 'asc' },
  });
  const since = new Date(now.getTime() - CLOCK_IN_WINDOW_DAYS * DAY_MS);
  const [visits, dishes, devices, hubs, clockIns, exportRows, rules, grants] =
    await Promise.all([
      prisma.businessReview.groupBy({
        by: ['businessId'],
        where: scoped,
        _count: { _all: true },
      }),
      prisma.menuItemReview.groupBy({
        by: ['businessId'],
        where: scoped,
        _count: { _all: true },
      }),
      prisma.device.groupBy({
        by: ['businessId'],
        where: { revokedAt: null, businessId: idFilter ?? { not: null } },
        _count: { _all: true },
      }),
      prisma.device.groupBy({
        by: ['businessId'],
        where: {
          revokedAt: null,
          isHub: true,
          businessId: idFilter ?? { not: null },
        },
        _count: { _all: true },
      }),
      prisma.staffShift.groupBy({
        by: ['businessId'],
        where: { ...scoped, clockInAt: { gte: since } },
        _count: { _all: true },
      }),
      prisma.accountingExport.groupBy({
        by: ['businessId'],
        where: { ...scoped, provider: { not: CSV_ACCOUNTING_PROVIDER } },
        _count: { _all: true },
      }),
      prisma.autoReorderRule.groupBy({
        by: ['businessId'],
        where: { ...scoped, enabled: true },
        _count: { _all: true },
      }),
      prisma.businessFeatureGrant.findMany({
        where: scoped,
        select: {
          businessId: true,
          slug: true,
          source: true,
          expiresAt: true,
          endedAt: true,
        },
      }),
    ]);
  const [visitN, dishN, deviceN, hubN, clockN, exportN, ruleN] = [
    visits,
    dishes,
    devices,
    hubs,
    clockIns,
    exportRows,
    rules,
  ].map((rows) => countMap(rows as unknown as CountRow[]));

  const out: BusinessSnapshot[] = [];
  for (const b of businesses) {
    // The tier without grants; a trial ends on Free (PLANS.md §8), so the
    // features it uses are judged against Free.
    const ent = await resolveEntitlement(
      {
        subscription: prisma.subscription,
        subscriptionPlan: prisma.subscriptionPlan,
      },
      b.id,
      now,
    );
    const trial = ent.entitled === 'trial';
    const baseTier: FeatureTier = trial ? 'FREE' : ent.tier;
    const rows = grants.filter((g) => g.businessId === b.id);
    const live = liveGrantsOf(
      rows.filter((g) => !g.endedAt && (!g.expiresAt || g.expiresAt > now)),
    );
    const s = settingsSignals(b.settings);
    out.push({
      id: b.id,
      slug: b.slug,
      type: b.type,
      businessKind: b.businessKind,
      enabledFeatures: b.enabledFeatures,
      baseTier,
      trial,
      liveGrants: live.slugs,
      grantRows: rows.map((g) => ({ slug: g.slug, source: g.source })),
      signals: {
        onlineOrdering: s.onlineOrdering,
        reviews:
          (visitN.get(b.id) ?? 0) + (dishN.get(b.id) ?? 0) > 0 ||
          s.publicReviews,
        onlineBookings: s.onlineBookings,
        guestTheme: s.guestTheme,
        activeDevices: deviceN.get(b.id) ?? 0,
        recentClockIns: (clockN.get(b.id) ?? 0) > 0,
        nonCsvAccountingExport: (exportN.get(b.id) ?? 0) > 0,
        lanHub: (hubN.get(b.id) ?? 0) > 0,
        autoReorderRules: (ruleN.get(b.id) ?? 0) > 0,
      },
    });
  }
  return out;
}

// ── Applying ──────────────────────────────────────────────────────────

export interface ApplyResult {
  inserted: Array<{ slug: string; source: string }>;
  enabled: string[];
}

/**
 * Apply one business's plan in one transaction under its billing lock (the
 * lock the admin grants API takes). Re-checks every row inside the lock, so
 * a concurrent run or admin grant never makes a duplicate: what already
 * exists is left alone. The caller drops the business's cached access state
 * after commit (`invalidateBusinessBilling`).
 */
export interface ApplyMeta {
  /** `created_by` / `byJob` marker. */
  actor: string;
  /** The platform audit reason for one grant. */
  reasonOf: (g: PlannedGrant) => string;
}

const PRICING_V3_META: ApplyMeta = {
  actor: GRANDFATHER_ACTOR,
  reasonOf: (g) =>
    g.source === 'comp'
      ? `Pricing v3: ${COMP_MONTHS}-month design-partner comp`
      : `Pricing v3: ${GRANDFATHER_DAYS}-day grandfather grant`,
};

export async function applyBusinessPlan(
  prisma: GrandfatherPrisma,
  plan: Pick<BusinessPlan, 'businessId' | 'grants' | 'enable'>,
  meta: ApplyMeta = PRICING_V3_META,
): Promise<ApplyResult> {
  const businessId = plan.businessId;
  return prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`billing:${businessId}`}))`;
    const result: ApplyResult = { inserted: [], enabled: [] };
    for (const g of plan.grants) {
      const exists = await tx.businessFeatureGrant.findUnique({
        where: {
          businessId_slug_source: {
            businessId,
            slug: g.slug,
            source: g.source,
          },
        },
        select: { id: true },
      });
      if (exists) continue;
      const saved = await tx.businessFeatureGrant.create({
        data: {
          businessId,
          slug: g.slug,
          source: g.source,
          expiresAt: g.expiresAt,
          createdBy: meta.actor,
        },
      });
      const details = {
        grantId: saved.id,
        slug: saved.slug,
        source: saved.source,
        expiresAt: g.expiresAt.toISOString(),
        renewed: false,
        because: g.because,
      };
      await tx.auditLog.create({
        data: {
          businessId,
          userId: null,
          action: 'billing.feature_grant',
          resource: 'subscription',
          resourceId: saved.id,
          details: { ...details, byJob: meta.actor },
        },
      });
      await writePlatformAudit(tx, {
        actorUserId: null,
        action: 'billing.feature_grant',
        targetType: 'business',
        targetId: businessId,
        businessId,
        reason: meta.reasonOf(g),
        before: null,
        after: details,
      });
      result.inserted.push({ slug: g.slug, source: g.source });
    }

    if (plan.enable.length > 0) {
      await tx.$queryRaw`SELECT id FROM "businesses" WHERE id = ${businessId} FOR UPDATE`;
      const row = await tx.business.findUnique({
        where: { id: businessId },
        select: { enabledFeatures: true },
      });
      const current = row?.enabledFeatures ?? [];
      const toEnable = plan.enable.filter((s) => !current.includes(s));
      if (row && toEnable.length > 0) {
        await tx.business.update({
          where: { id: businessId },
          data: { enabledFeatures: [...current, ...toEnable] },
        });
        await tx.auditLog.create({
          data: {
            businessId,
            userId: null,
            action: 'business.feature_enabled',
            resource: 'business',
            resourceId: businessId,
            details: { enabled: toEnable, byJob: GRANDFATHER_ACTOR },
          },
        });
        result.enabled = toEnable;
      }
    }
    return result;
  });
}

// ── The run ───────────────────────────────────────────────────────────

export interface GrandfatherReport {
  dryRun: boolean;
  now: Date;
  businesses: number;
  /** Planned (dry run) or inserted (apply) grants per `slug|source`. */
  grantCounts: Record<string, number>;
  /** Channel toggles planned / switched on, per slug. */
  enableCounts: Record<string, number>;
  /** Comp ids the operator passed that matched no business. */
  unknownCompIds: string[];
  /**
   * Report-only (decision 2026-10-24): businesses with more paired devices
   * than their tier's v3 limit. No grant; their devices keep working and
   * new pairing is refused until they upgrade.
   */
  devicesOverLimit: Array<{ businessId: string; used: number; limit: number }>;
  perBusiness: Array<{
    businessId: string;
    slug: string;
    baseTier: FeatureTier;
    grants: Array<{
      slug: string;
      source: string;
      expiresAt: string;
      because: string;
    }>;
    skipped: SkippedGrant[];
    enable: string[];
    enableSkipped: string[];
  }>;
  inserted: number;
  enabled: number;
  failed: Array<{ businessId: string; error: string }>;
}

export interface RunOptions {
  apply: boolean;
  compIds: readonly string[];
  enableChannels?: boolean;
  now?: Date;
  /** Limit the run to these businesses (tests, a staged rollout). */
  onlyIds?: readonly string[];
  /** After a business commits (cache invalidation). */
  afterCommit?: (businessId: string) => Promise<void>;
}

export async function runGrandfather(
  prisma: GrandfatherPrisma,
  opts: RunOptions,
): Promise<GrandfatherReport> {
  const now = opts.now ?? new Date();
  const snapshots = await loadSnapshots(prisma, now, opts.onlyIds);
  const compIds = new Set(opts.compIds);
  const known = new Set(snapshots.map((s) => s.id));
  const report: GrandfatherReport = {
    dryRun: !opts.apply,
    now,
    businesses: snapshots.length,
    grantCounts: {},
    enableCounts: {},
    unknownCompIds: [...compIds].filter((id) => !known.has(id)),
    devicesOverLimit: [],
    perBusiness: [],
    inserted: 0,
    enabled: 0,
    failed: [],
  };
  const bump = (m: Record<string, number>, k: string) => {
    m[k] = (m[k] ?? 0) + 1;
  };
  for (const snap of snapshots) {
    const plan = planBusiness(snap, {
      now,
      compIds,
      enableChannels: opts.enableChannels,
    });
    if (plan.devicesOverLimit) {
      report.devicesOverLimit.push({
        businessId: plan.businessId,
        ...plan.devicesOverLimit,
      });
    }
    const nothing =
      plan.grants.length === 0 &&
      plan.enable.length === 0 &&
      plan.skipped.length === 0 &&
      plan.enableSkipped.length === 0;
    if (!nothing) {
      report.perBusiness.push({
        businessId: plan.businessId,
        slug: plan.slug,
        baseTier: plan.baseTier,
        grants: plan.grants.map((g) => ({
          slug: g.slug,
          source: g.source,
          expiresAt: g.expiresAt.toISOString(),
          because: g.because,
        })),
        skipped: plan.skipped,
        enable: plan.enable,
        enableSkipped: plan.enableSkipped.map((e) => `${e.slug}:${e.reason}`),
      });
    }
    if (!opts.apply) {
      for (const g of plan.grants)
        bump(report.grantCounts, `${g.slug}|${g.source}`);
      for (const s of plan.enable) bump(report.enableCounts, s);
      continue;
    }
    if (plan.grants.length === 0 && plan.enable.length === 0) continue;
    try {
      const r = await applyBusinessPlan(prisma, plan);
      for (const g of r.inserted)
        bump(report.grantCounts, `${g.slug}|${g.source}`);
      for (const s of r.enabled) bump(report.enableCounts, s);
      report.inserted += r.inserted.length;
      report.enabled += r.enabled.length;
      if ((r.inserted.length > 0 || r.enabled.length > 0) && opts.afterCommit) {
        // Committed: a cache miss here is not a failure (it expires in 5 min).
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
