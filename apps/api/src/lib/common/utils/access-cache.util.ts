import { ForbiddenException, Logger, NotFoundException } from '@nestjs/common';
import type { Cache } from 'cache-manager';
import type { PrismaService } from 'src/modules/prisma';
import type { FeatureTier } from '@ocopus/domain';
import {
  resolveEntitlement,
  type EntitlementPrisma,
} from 'src/lib/billing/entitlement';
import {
  orderQuotaHintOf,
  type OrderQuotaHint,
} from 'src/lib/billing/order-quota';
import {
  resolveBusinessMembership,
  type BusinessMembership,
  type MembershipPrisma,
} from './business-membership.util';

/**
 * Keys and invalidation for the caches that answer "may this user act in this
 * business, and as what?".
 *
 * | Key                                   | Read by                          |
 * |---------------------------------------|----------------------------------|
 * | `biz-access:v5:{userId}:{businessId}` | BusinessAccessGuard, API keys    |
 * | `biz-features:{businessId}`           | BusinessAccessGuard (features +  |
 * |                                       | status), API keys                |
 * | `user-businesses:v2:{userId}`         | business switcher list           |
 * | `biz-ctx-ver:{slug}`                  | generation marker for every      |
 * |                                       | user's `biz-ctx:*` entry         |
 *
 * All four had a 5-minute TTL and most membership changes invalidated none of
 * them, so a removed or demoted member kept their old access for up to five
 * minutes (IDT-10). Every service that changes a membership, a business's
 * status/features, or a franchise link calls one of the helpers below instead
 * of deleting keys by hand.
 *
 * Plain functions, not a provider: `src/lib` holds no `@Injectable`s. Cache
 * failures are logged and swallowed — an unreachable cache must not fail the
 * mutation that already committed, and every entry still expires on its TTL.
 */

export const ACCESS_CACHE_TTL_MS = 300_000;

/** Must comfortably exceed the 5-min `biz-ctx` TTL; see BusinessService. */
export const CONTEXT_VERSION_TTL_MS = 86_400_000;

export const accessCacheKeys = {
  /**
   * `v3`: the cached semantics changed (franchise mapping, banned users,
   * franchise status, direct-vs-franchise ranking), so `v2` entries written by
   * the previous release must not be served after deploy.
   * `v4`: business VIEWER removed (2026-10-07); franchise viewers no longer
   * get location access, so cached `viewer` grants must not be served.
   * `v5`: RX-34 mapping (franchisee outlets give HQ MANAGER or nothing; area
   * managers), so cached FRANCHISE_OWNER grants must not be served.
   */
  membership: (userId: string, businessId: string) =>
    `biz-access:v5:${userId}:${businessId}`,
  /** Plan-feature answer used by API-key validation (60 s). */
  planFeature: (feature: string, businessId: string) =>
    `biz-plan:${feature}:${businessId}`,
  // v2: carries the plan `tier` (a plan grants, a toggle enables, D7).
  // v3: carries the business's feature `grants` (pricing v3 §2.2).
  // v4: carries the `businessKind` (RX-08: a warehouse sells nothing).
  businessFeatures: (businessId: string) => `biz-features:v4:${businessId}`,
  // v2: rows carry the caller's `role` and `franchiseAccess` (BE-34).
  // v3: business VIEWER removed; franchise viewers' locations are not listed.
  // v4: RX-34 mapping (franchisee console outlets, area managers).
  userBusinesses: (userId: string) => `user-businesses:v4:${userId}`,
  contextVersion: (slug: string) => `biz-ctx-ver:${slug}`,
  /**
   * The public order board's slug lookup, `{id, name, logo, status, settings,
   * timezone}` (BE-PUB-04, 30 s). Dropped with the context version, so a
   * settings save, a suspension or a restore reaches the board at once.
   */
  displayBoard: (slug: string) => `display-board:v1:${slug}`,
};

export type AccessCache = Pick<Cache, 'get' | 'set' | 'del'>;

/** The Prisma slice the fan-out helpers read to find who is affected. */
export type AccessCachePrisma = {
  business: Pick<PrismaService['business'], 'findUnique' | 'findMany'>;
  businessUser: Pick<PrismaService['businessUser'], 'findMany'>;
  franchiseUser: Pick<PrismaService['franchiseUser'], 'findMany'>;
};

const logger = new Logger('AccessCache');

async function safely(what: string, fn: () => Promise<unknown>) {
  try {
    await fn();
  } catch (err) {
    logger.warn(
      `Cache invalidation failed (${what}): ${err instanceof Error ? err.message : String(err)}`,
    );
  }
}

/**
 * Retire every user's cached `biz-ctx` entry for a business by bumping its
 * generation marker. The keys embed the version, so the old entries become
 * unreachable at once (most stores cannot pattern-delete).
 */
export async function bumpBusinessContextVersion(
  cache: AccessCache | undefined,
  slug: string | null | undefined,
): Promise<void> {
  if (!cache || !slug) return;
  await safely(`biz-ctx-ver:${slug}`, async () => {
    const key = accessCacheKeys.contextVersion(slug);
    const current = (await cache.get<number>(key)) ?? 0;
    await cache.set(key, current + 1, CONTEXT_VERSION_TTL_MS);
  });
  await safely(`display-board:${slug}`, () =>
    cache.del(accessCacheKeys.displayBoard(slug)),
  );
}

/** Drop the guard's per-business feature + status entry. */
export async function invalidateBusinessFeatureCache(
  cache: AccessCache | undefined,
  businessId: string,
): Promise<void> {
  if (!cache) return;
  await safely(`biz-features:${businessId}`, () =>
    cache.del(accessCacheKeys.businessFeatures(businessId)),
  );
}

/**
 * Drop the membership entry for each (user, business) pair and the switcher
 * list of each user involved. The narrowest helper — callers that already know
 * exactly who changed use this directly.
 */
export async function invalidateMembershipPairs(
  cache: AccessCache | undefined,
  pairs: ReadonlyArray<{ userId: string; businessId: string }>,
): Promise<void> {
  if (!cache || pairs.length === 0) return;
  const users = new Set<string>();
  const keys = new Set<string>();
  for (const { userId, businessId } of pairs) {
    if (!userId || !businessId) continue;
    keys.add(accessCacheKeys.membership(userId, businessId));
    users.add(userId);
  }
  for (const userId of users) keys.add(accessCacheKeys.userBusinesses(userId));
  await Promise.all([...keys].map((key) => safely(key, () => cache.del(key))));
}

async function slugsOf(
  prisma: AccessCachePrisma,
  businessIds: string[],
): Promise<string[]> {
  if (businessIds.length === 0) return [];
  const rows = await prisma.business.findMany({
    where: { id: { in: businessIds } },
    select: { slug: true },
  });
  return rows.map((r) => r.slug).filter(Boolean);
}

/**
 * One member's access to one business changed (added, removed, suspended,
 * reactivated, role or permissions edited). Drops their membership entry and
 * switcher list, and retires the business's `biz-ctx` generation so the role
 * shown by the frontend is not stale either.
 */
export async function invalidateMemberAccess(
  cache: AccessCache | undefined,
  prisma: AccessCachePrisma,
  userId: string,
  businessId: string,
): Promise<void> {
  if (!cache) return;
  await invalidateMembershipPairs(cache, [{ userId, businessId }]);
  await safely(`biz-ctx for ${businessId}`, async () => {
    const business = await prisma.business.findUnique({
      where: { id: businessId },
      select: { slug: true },
    });
    await bumpBusinessContextVersion(cache, business?.slug);
  });
}

/**
 * Everything about a business that access depends on changed: its status
 * (suspended / deleted / restored), its owner, or its franchise link. Drops the
 * feature/status entry and the membership + switcher entries of every direct
 * member and every member of its franchise (pass `franchiseIds` to include a
 * franchise the business has just *left*).
 */
export async function invalidateBusinessAccess(
  cache: AccessCache | undefined,
  prisma: AccessCachePrisma,
  businessId: string,
  opts: { franchiseIds?: Array<string | null | undefined> } = {},
): Promise<void> {
  if (!cache) return;
  await invalidateBusinessFeatureCache(cache, businessId);
  await safely(`business access for ${businessId}`, async () => {
    const business = await prisma.business.findUnique({
      where: { id: businessId },
      select: { slug: true, franchiseId: true },
    });
    const franchiseIds = [
      ...new Set(
        [business?.franchiseId, ...(opts.franchiseIds ?? [])].filter(
          (id): id is string => !!id,
        ),
      ),
    ];

    const [members, franchiseMembers] = await Promise.all([
      prisma.businessUser.findMany({
        where: { businessId },
        select: { userId: true },
      }),
      franchiseIds.length
        ? prisma.franchiseUser.findMany({
            where: { franchiseId: { in: franchiseIds } },
            select: { userId: true },
          })
        : Promise.resolve([] as { userId: string }[]),
    ]);

    const userIds = new Set(
      [...members, ...franchiseMembers].map((m) => m.userId),
    );
    await invalidateMembershipPairs(
      cache,
      [...userIds].map((userId) => ({ userId, businessId })),
    );
    await bumpBusinessContextVersion(cache, business?.slug);
  });
}

/**
 * A franchise membership or the franchise's set of locations changed. Drops
 * the membership entry for every (user, location) pair it could have granted.
 *
 * `userIds` defaults to every member of the franchise and `businessIds` to
 * every location currently linked; pass them explicitly when a user or a
 * location has just been removed and the query would no longer find it.
 */
export async function invalidateFranchiseAccess(
  cache: AccessCache | undefined,
  prisma: AccessCachePrisma,
  franchiseId: string,
  opts: { userIds?: string[]; businessIds?: string[] } = {},
): Promise<void> {
  if (!cache) return;
  await safely(`franchise access for ${franchiseId}`, async () => {
    const userIds =
      opts.userIds ??
      (
        await prisma.franchiseUser.findMany({
          where: { franchiseId },
          select: { userId: true },
        })
      ).map((u) => u.userId);

    const businesses = opts.businessIds
      ? opts.businessIds.map((id) => ({ id }))
      : await prisma.business.findMany({
          where: { franchiseId },
          select: { id: true },
        });
    const businessIds = businesses.map((b) => b.id);

    const pairs: { userId: string; businessId: string }[] = [];
    for (const userId of userIds) {
      for (const businessId of businessIds) pairs.push({ userId, businessId });
    }
    await invalidateMembershipPairs(cache, pairs);
    // Users with no location yet still have a stale (empty) switcher list.
    await Promise.all(
      userIds.map((userId) =>
        safely(`user-businesses:${userId}`, () =>
          cache.del(accessCacheKeys.userBusinesses(userId)),
        ),
      ),
    );
    for (const slug of await slugsOf(prisma, businessIds)) {
      await bumpBusinessContextVersion(cache, slug);
    }
  });
}

/**
 * A user's access changed everywhere at once (platform ban/unban, account
 * deletion, global role edits). Drops their entry for every business they
 * reach directly or through a franchise.
 */
export async function invalidateUserAccess(
  cache: AccessCache | undefined,
  prisma: AccessCachePrisma,
  userId: string,
): Promise<void> {
  if (!cache) return;
  await safely(`user access for ${userId}`, async () => {
    const [direct, franchises] = await Promise.all([
      prisma.businessUser.findMany({
        where: { userId },
        select: { businessId: true },
      }),
      prisma.franchiseUser.findMany({
        where: { userId },
        select: { franchiseId: true },
      }),
    ]);
    const viaFranchise = franchises.length
      ? await prisma.business.findMany({
          where: { franchiseId: { in: franchises.map((f) => f.franchiseId) } },
          select: { id: true },
        })
      : [];
    const businessIds = new Set([
      ...direct.map((d) => d.businessId),
      ...viaFranchise.map((b) => b.id),
    ]);
    await invalidateMembershipPairs(
      cache,
      [...businessIds].map((businessId) => ({ userId, businessId })),
    );
    await safely(`user-businesses:${userId}`, () =>
      cache.del(accessCacheKeys.userBusinesses(userId)),
    );
  });
}

/* -------------------------------------------------------------------------- *
 * Cached reads — shared by BusinessAccessGuard and API-key validation, so the
 * invalidations above reach both.
 * -------------------------------------------------------------------------- */

/** What is cached under `biz-features:{businessId}`. */
export interface BusinessAccessState {
  enabledFeatures: string[];
  featureGraceExpiresAt: Date | string | null;
  /** `Restaurant.status`: active / inactive / suspended / deleted. */
  status: string;
  /**
   * The plan tier the business is entitled to now (`resolveEntitlement`).
   * Optional only for entries a previous release wrote; those are misses.
   */
  tier?: FeatureTier;
  /**
   * Pricing v3 §2.2: the business's live feature grants (registry slugs and
   * `tier:<TIER>`), resolved with the tier; `tier` already includes a tier
   * grant. Pass both to `featureGranted`. Same invalidation as `tier`
   * (`invalidateBusinessBilling`, called on every grant write).
   */
  grants?: string[];
  /**
   * Compliance PR-3: deleted, inside its closing period, guest data not yet
   * erased. Routes marked `@AllowClosingBusiness()` (exports, cancel) run.
   */
  closing?: boolean;
  /**
   * Perf PR 2: the plan's monthly order limit and until when it holds, so
   * the order counter needn't resolve the plan inside the order transaction.
   * Same lifetime and invalidation as `tier` (`invalidateBusinessBilling`).
   */
  orderQuota?: OrderQuotaHint;
  /**
   * Perf PR 2: the business type, so `GET capabilities` needn't read it. A
   * type change invalidates `biz-features` (`BusinessService.update`).
   */
  type?: string;
  /**
   * RX-08: `store` or `warehouse`. Set at creation and never changed, so it
   * needs no invalidation of its own. Absent on a miss path only.
   */
  businessKind?: string;
}

/**
 * Whether a deleted business is still inside its closing period. A business
 * deleted before compliance PR-3 has no `closingPurgeAfter`: it isn't
 * closing (nothing to cancel), the offboarding sweep handles it.
 */
export function isBusinessClosing(
  row: {
    status?: string | null;
    closingPurgeAfter?: Date | string | null;
    piiErasedAt?: Date | string | null;
  },
  now: Date = new Date(),
): boolean {
  if (row.status !== 'deleted' || row.piiErasedAt || !row.closingPurgeAfter)
    return false;
  return new Date(row.closingPurgeAfter).getTime() > now.getTime();
}

/** True for the statuses BusinessAccessGuard refuses (IDT-03). */
export function isBusinessBlocked(status: string | undefined): boolean {
  return status === 'suspended' || status === 'deleted';
}

/** Status reported for a business id that matches no row (L2: fail closed). */
export const MISSING_BUSINESS_STATUS = 'deleted';

/**
 * For public (unauthenticated) business-scoped surfaces — storefront menu,
 * online ordering, order tracking (M4). A deleted or missing business is a 404
 * so its existence is not confirmed; a suspended one is a 403 with
 * `BUSINESS_SUSPENDED` so the storefront can say it is closed.
 */
export function assertBusinessPubliclyUsable(
  status: string | null | undefined,
): void {
  if (!status || status === 'deleted') {
    throw new NotFoundException({
      code: 'BUSINESS_NOT_FOUND',
      message: 'Business not found.',
    });
  }
  if (status === 'suspended') {
    throw new ForbiddenException({
      code: 'BUSINESS_SUSPENDED',
      message: 'This business is currently unavailable.',
    });
  }
}

/**
 * The business's status straight from the database, `deleted` when the row is
 * missing. For callers without the cache (socket gateways).
 */
export async function loadBusinessStatus(
  prisma: Pick<MembershipPrisma, 'business'>,
  businessId: string,
): Promise<string> {
  const row = await prisma.business.findUnique({
    where: { id: businessId },
    select: { status: true },
  });
  return row ? (row.status ?? 'active') : MISSING_BUSINESS_STATUS;
}

/**
 * A business's subscription changed (webhook, checkout result, cancel,
 * resume, trial or comp end): its plan tier rides in `biz-features`, the
 * `biz-ctx` payload embeds the entitlement, and API-key validation caches the
 * plan answer. Per business, never per owner (brief §3.1).
 */
export async function invalidateBusinessBilling(
  cache: AccessCache | undefined,
  prisma: { business: Pick<PrismaService['business'], 'findUnique'> },
  businessId: string | null | undefined,
): Promise<void> {
  if (!cache || !businessId) return;
  await invalidateBusinessFeatureCache(cache, businessId);
  await safely(`plan cache ${businessId}`, () =>
    cache.del(accessCacheKeys.planFeature('api', businessId)),
  );
  await safely(`biz-ctx for ${businessId}`, async () => {
    const business = await prisma.business.findUnique({
      where: { id: businessId },
      select: { slug: true },
    });
    await bumpBusinessContextVersion(cache, business?.slug);
  });
}

/**
 * A business owner's subscription changed (activated, renewed, cancelled,
 * past-due, plan change, grace expiry). Every business they own embeds the
 * subscription in its `biz-ctx` payload and API-key validation caches the plan
 * answer, so both are retired for each of them.
 */
export async function invalidateOwnerBusinesses(
  cache: AccessCache | undefined,
  prisma: { business: Pick<PrismaService['business'], 'findMany'> },
  ownerUserId: string,
): Promise<void> {
  if (!cache || !ownerUserId) return;
  await safely(`owner businesses for ${ownerUserId}`, async () => {
    const owned = await prisma.business.findMany({
      where: { ownerId: ownerUserId },
      select: { id: true, slug: true },
    });
    for (const business of owned) {
      await safely(`plan cache ${business.id}`, () =>
        cache.del(accessCacheKeys.planFeature('api', business.id)),
      );
      await bumpBusinessContextVersion(cache, business.slug);
    }
  });
}

/**
 * The business's feature set and status, from `biz-features` or the database.
 * An entry written before `status` joined the object is treated as a miss, so
 * it can never answer the status check as "active" by omission.
 */
export async function loadBusinessAccessState(
  cache: Pick<Cache, 'get' | 'set'>,
  prisma: Pick<MembershipPrisma, 'business'> & EntitlementPrisma,
  businessId: string,
): Promise<BusinessAccessState> {
  const key = accessCacheKeys.businessFeatures(businessId);
  const cached = await cache.get<BusinessAccessState>(key);
  if (cached && cached.status !== undefined && cached.tier !== undefined) {
    return cached;
  }

  const restaurant = await prisma.business.findUnique({
    where: { id: businessId },
    select: {
      enabledFeatures: true,
      featureGraceExpiresAt: true,
      status: true,
      closingPurgeAfter: true,
      piiErasedAt: true,
      type: true,
      businessKind: true,
    },
  });
  // L2: an id that matches no row is treated as deleted and NOT cached, so a
  // typo'd or purged id can neither pass as active nor poison the key.
  if (!restaurant) {
    return {
      enabledFeatures: [],
      featureGraceExpiresAt: null,
      status: MISSING_BUSINESS_STATUS,
      tier: 'FREE',
      grants: [],
    };
  }
  const entitlement = await resolveEntitlement(prisma, businessId);
  const state: BusinessAccessState = {
    enabledFeatures: restaurant.enabledFeatures ?? [],
    featureGraceExpiresAt: restaurant.featureGraceExpiresAt ?? null,
    status: restaurant.status ?? 'active',
    tier: entitlement.tier,
    grants: entitlement.grants,
    orderQuota: orderQuotaHintOf(entitlement),
    type: restaurant.type,
    businessKind: restaurant.businessKind ?? 'store',
    ...(isBusinessClosing(restaurant) && { closing: true }),
  };
  await cache.set(key, state, ACCESS_CACHE_TTL_MS);
  return state;
}

/**
 * `resolveBusinessMembership` behind the `biz-access:v5` cache. Only a granted
 * membership is cached; a refusal is re-checked every time.
 */
export async function loadCachedMembership(
  cache: Pick<Cache, 'get' | 'set'>,
  prisma: MembershipPrisma,
  userId: string,
  businessId: string,
): Promise<BusinessMembership | null> {
  const key = accessCacheKeys.membership(userId, businessId);
  const cached = await cache.get<BusinessMembership>(key);
  if (cached) return cached;

  const membership = await resolveBusinessMembership(
    prisma,
    userId,
    businessId,
  );
  if (membership) await cache.set(key, membership, ACCESS_CACHE_TTL_MS);
  return membership;
}
