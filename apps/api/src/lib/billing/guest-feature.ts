import {
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import type { Cache } from 'cache-manager';
import {
  featureGranted,
  getFeatureBySlug,
  type FeatureTier,
  type StorefrontPlan,
} from '@ocopus/domain';
import {
  loadBusinessAccessState,
  type BusinessAccessState,
} from 'src/lib/common/utils/access-cache.util';
import type { MembershipPrisma } from 'src/lib/common/utils/business-membership.util';
import type { EntitlementPrisma } from './entitlement';

/**
 * Plan gates on guest (public) paths (pricing v3 §0).
 *
 * `FeatureAccessGuard` stands aside when there is no `request.businessUser`,
 * so `@RequireBusinessFeature` does nothing on `/order-online/:slug/*`,
 * `/public/*` and `/customer-auth/*`. Those services call
 * `assertBusinessFeatureGranted` with the business's cached access state
 * (`loadGuestFeatureState`, the same `biz-features` entry the guard reads:
 * tier, grants, toggles, grace), so a downgrade reaches guests as soon as it
 * reaches staff.
 *
 * Guests never see plan language: a refusal is a guest-safe code
 * (`ONLINE_ORDERING_UNAVAILABLE`, …) with an outlet-voice message, never
 * `FEATURE_NOT_IN_PLAN`. The web maps each code to en/hi/mr copy.
 *
 * Plain functions, no `@Injectable` (src/lib).
 */

/** The guest-facing features a public path can be refused for. */
export type GuestFeatureSlug =
  'online-ordering' | 'online-bookings' | 'reviews';

interface GuestRefusal {
  status: 404 | 409;
  code: string;
  message: string;
}

/**
 * One guest-safe refusal per feature. 409 for an action the outlet doesn't
 * take (an order, a booking); 404 for a page that isn't there (reviews).
 */
export const GUEST_FEATURE_REFUSALS: Record<GuestFeatureSlug, GuestRefusal> = {
  'online-ordering': {
    status: 409,
    code: 'ONLINE_ORDERING_UNAVAILABLE',
    message:
      "This outlet isn't taking online orders. You can still browse the menu.",
  },
  'online-bookings': {
    status: 409,
    code: 'ONLINE_BOOKINGS_UNAVAILABLE',
    message: 'This outlet takes bookings by phone.',
  },
  reviews: {
    status: 404,
    code: 'REVIEWS_UNAVAILABLE',
    message: "This outlet isn't collecting reviews here.",
  },
};

/** The slice of the access state the guest gates read. */
export type GuestFeatureState = Pick<
  BusinessAccessState,
  'enabledFeatures' | 'featureGraceExpiresAt' | 'tier' | 'grants'
>;

/**
 * A feature is on for guests: the plan (or a grant) covers it AND, unless it
 * is plan-only, its toggle is on. The rule `FeatureAccessGuard` applies
 * ("a plan grants, a toggle enables", D7).
 */
export function businessFeatureGranted(
  state: GuestFeatureState | null | undefined,
  slug: string,
): boolean {
  if (!state) return false;
  const enabled = state.enabledFeatures ?? [];
  const tier: FeatureTier = state.tier ?? 'FREE';
  const toggleOn = !!getFeatureBySlug(slug)?.planOnly || enabled.includes(slug);
  return toggleOn && featureGranted(tier, slug, enabled, state.grants ?? []);
}

/** The business's feature grace window is open at `now`. */
export function businessInFeatureGrace(
  state: Pick<GuestFeatureState, 'featureGraceExpiresAt'> | null | undefined,
  now: Date = new Date(),
): boolean {
  const at = state?.featureGraceExpiresAt;
  return !!at && new Date(at).getTime() > now.getTime();
}

export function guestFeatureRefusal(
  slug: GuestFeatureSlug,
): ConflictException | NotFoundException {
  const r = GUEST_FEATURE_REFUSALS[slug];
  const body = { code: r.code, message: r.message };
  return r.status === 404
    ? new NotFoundException(body)
    : new ConflictException(body);
}

export interface AssertGuestFeatureOptions {
  /**
   * Let it through while the business's read-only grace window is open
   * even when no longer granted: reads, and finishing something a guest
   * already started (paying for an order placed before the downgrade). A
   * new order, booking or review is a write and is refused (the guard's
   * `FEATURE_GRACE_READONLY` rule, in guest language).
   */
  allowDuringGrace?: boolean;
  now?: Date;
}

/**
 * Throws the feature's guest-safe refusal unless the business has it
 * (`businessFeatureGranted`). Never plan language.
 */
export function assertBusinessFeatureGranted(
  state: GuestFeatureState | null | undefined,
  slug: GuestFeatureSlug,
  opts: AssertGuestFeatureOptions = {},
): void {
  if (businessFeatureGranted(state, slug)) return;
  if (
    opts.allowDuringGrace &&
    state?.enabledFeatures?.includes(slug) &&
    businessInFeatureGrace(state, opts.now)
  ) {
    return;
  }
  throw guestFeatureRefusal(slug);
}

/** A cache that never hits: services built without CACHE_MANAGER (scripts). */
const NO_CACHE: Pick<Cache, 'get' | 'set'> = {
  get: () => Promise.resolve(undefined),
  set: () => Promise.resolve(undefined),
};

/**
 * The cache with its failures swallowed: a store that throws reads as a
 * miss (resolved from the database) and a failed write is ignored, so an
 * unreachable Redis never turns a guest page or checkout into a 500.
 */
function forgiving(
  cache: Pick<Cache, 'get' | 'set'>,
): Pick<Cache, 'get' | 'set'> {
  return {
    get: <T>(key: string) => cache.get<T>(key).catch(() => undefined),
    set: <T>(key: string, value: T, ttl?: number) =>
      cache.set<T>(key, value, ttl).catch(() => value),
  };
}

/**
 * The business's access state for a guest gate: the guard's cached
 * `biz-features` entry (tier, grants, toggles, grace), resolved from the
 * database on a miss. Keyed on the business id the caller already resolved
 * from the slug.
 */
export function loadGuestFeatureState(
  cache: Pick<Cache, 'get' | 'set'> | undefined | null,
  prisma: Pick<MembershipPrisma, 'restaurant'> & EntitlementPrisma,
  restaurantId: string,
): Promise<BusinessAccessState> {
  return loadBusinessAccessState(
    cache ? forgiving(cache) : NO_CACHE,
    prisma,
    restaurantId,
  );
}

/**
 * What the business's plan lets its guest pages show (pricing v3 §3.5–3.6):
 * the themed keys with `guest-page-themes`, hiding "Powered by Luna" with
 * `white-label`. Both plan-only, so no toggle is read.
 */
export function storefrontPlanOf(
  state: GuestFeatureState | null | undefined,
): StorefrontPlan {
  return {
    themes: businessFeatureGranted(state, 'guest-page-themes'),
    poweredByRemovable: businessFeatureGranted(state, 'white-label'),
  };
}

/**
 * Staff side, for a check the decorator can't express (it depends on the
 * body, e.g. an accounting export's provider): the guard's
 * `FEATURE_NOT_IN_PLAN` refusal with `{feature, requiredTier}`. Plan
 * language is fine here: the caller is the business's own staff.
 */
export function assertStaffPlanFeature(
  state: GuestFeatureState | null | undefined,
  slug: string,
  details: Record<string, unknown> = {},
): void {
  if (businessFeatureGranted(state, slug)) return;
  const requiredTier = getFeatureBySlug(slug)?.minimumTier ?? 'ENTERPRISE';
  throw new ForbiddenException({
    code: 'FEATURE_NOT_IN_PLAN',
    feature: slug,
    requiredTier,
    details: { feature: slug, requiredTier, ...details },
    message: `"${slug}" isn't on this business's plan. The owner can upgrade to turn it on.`,
  });
}
