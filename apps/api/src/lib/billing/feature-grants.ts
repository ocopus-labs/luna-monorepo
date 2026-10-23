import type { Prisma } from '@prisma/client';

/**
 * Per-business feature grants (pricing v3 §2.2): grandfathering, comps and
 * (later) add-ons on top of the plan. A grant's `slug` is a registry feature
 * or a whole tier (`tier:PRO`, see `TIER_GRANT_PREFIX` in @ocopus/domain).
 *
 * Read with the subscription by `resolveEntitlement` and cached with the tier
 * in the business access state (`biz-features`), so every write must call
 * `invalidateBusinessBilling` for the business.
 *
 * Plain functions, no `@Injectable` (src/lib).
 */

export type FeatureGrantPrisma = {
  businessFeatureGrant: Pick<
    Prisma.TransactionClient['businessFeatureGrant'],
    'findMany'
  >;
};

/** A grant counts: not ended (revoked / expiry processed) and not past its end. */
export function liveGrantWhere(
  restaurantId: string,
  now: Date,
): Prisma.BusinessFeatureGrantWhereInput {
  return {
    restaurantId,
    endedAt: null,
    OR: [{ expiresAt: null }, { expiresAt: { gt: now } }],
  };
}

export interface LiveGrants {
  /** Distinct live grant slugs (feature slugs and `tier:<TIER>`), sorted. */
  slugs: string[];
  /** The earliest end among them; null when none ends. */
  validUntil: Date | null;
}

export const NO_GRANTS: LiveGrants = { slugs: [], validUntil: null };

/** The business's live grants at `now` (tenant-scoped by `restaurantId`). */
export async function loadLiveGrants(
  prisma: Partial<FeatureGrantPrisma>,
  restaurantId: string,
  now: Date,
): Promise<LiveGrants> {
  // A narrowed client or a test stub without the table has no grants.
  if (!prisma.businessFeatureGrant) return NO_GRANTS;
  const rows = await prisma.businessFeatureGrant.findMany({
    where: liveGrantWhere(restaurantId, now),
    select: { slug: true, expiresAt: true },
  });
  return liveGrantsOf(rows ?? []);
}

/** Pure: rows already filtered to live ones → slugs + earliest end. */
export function liveGrantsOf(
  rows: ReadonlyArray<{ slug: string; expiresAt: Date | null }>,
): LiveGrants {
  const slugs = [...new Set(rows.map((r) => r.slug))].sort();
  let validUntil: Date | null = null;
  for (const r of rows) {
    if (r.expiresAt && (!validUntil || r.expiresAt < validUntil)) {
      validUntil = r.expiresAt;
    }
  }
  return { slugs, validUntil };
}
