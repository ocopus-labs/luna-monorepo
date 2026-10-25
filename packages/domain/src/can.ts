import {
  findRouteCapability,
  type HttpMethod,
  type RouteCapability,
} from './capabilities';
import { featureSwitchedOn, getFeatureBySlug, getFeatureTypeConfig } from './feature-registry';
import { LAUNCH_CONFIG, type LaunchConfig } from './launch-config';
import { isStoreOnlyRoute, isWarehouse } from './business-kinds';

/**
 * Capability evaluation (PRD 00 §4.2): one `can()` used by route guards, both
 * navs and every action, so the UI offers exactly what the API's guards allow.
 *
 * A requirement points at the API route the surface depends on; the route's
 * generated guard metadata (`@BusinessRoles`, `@RequireBusinessFeature`,
 * `@RequireFeature`, `@AllowInactiveBusiness`) is the source of truth, plus any
 * extra feature slug the surface itself belongs to.
 */

export type CapabilityReason =
  | 'role'
  | 'permission'
  | 'feature_disabled'
  | 'feature_unavailable_for_type'
  | 'plan'
  | 'grace_readonly'
  | 'business_blocked'
  | 'unbacked'
  | 'deferred';

export type CapabilityResult =
  | { readonly allowed: true }
  | {
      readonly allowed: false;
      readonly reason: CapabilityReason;
      readonly feature?: string;
    };

export interface CapabilityContext {
  /** The caller's business role from the business context (`userRole`). */
  readonly role: string;
  readonly businessType: string;
  /**
   * `store` (default when absent) or `warehouse` (RX-08): a warehouse is
   * offered only `WAREHOUSE_FEATURES` and never the selling routes.
   */
  readonly businessKind?: string | null;
  /** `active`, `suspended`, `deleted`, … (`Restaurant.status`). */
  readonly businessStatus: string;
  /** Empty means none enabled, everywhere. */
  readonly enabledFeatures: readonly string[];
  /**
   * What this business's plan grants, keyed by registry slug (`kds`,
   * `ai-assistant`, `api`, `white-label`); derived from the server-resolved
   * tier and the Free picks (`featureGranted`, D7). null = Free, where a
   * plan-only feature is not granted and toggles are trusted.
   */
  readonly planFeatures?: Readonly<Record<string, unknown>> | null;
  readonly graceActive?: boolean;
  /** Effective permissions once BE-35 lands; until then permission checks are skipped. */
  readonly effectivePermissions?: readonly string[] | null;
  /** Override for tests; defaults to `LAUNCH_CONFIG`. */
  readonly launch?: LaunchConfig;
}

export interface RouteRef {
  readonly method: HttpMethod;
  /** Served path pattern, e.g. `/api/v1/business/:businessId/orders`. */
  readonly path: string;
}

export interface CapabilityRequirement {
  /** The API route the surface depends on. */
  readonly route?: RouteRef;
  /** Feature slugs the surface belongs to, on top of the route's own. */
  readonly features?: readonly string[];
  readonly permission?: string;
  /** True = a write, blocked while feature grace is read-only. */
  readonly write?: boolean;
  /** False = no working backend flow yet (hidden; never fake success). */
  readonly backed?: boolean;
}

const ALLOWED: CapabilityResult = { allowed: true };

function deny(reason: CapabilityReason, feature?: string): CapabilityResult {
  return feature
    ? { allowed: false, reason, feature }
    : { allowed: false, reason };
}

/** Resolve a requirement's route against the generated manifest (exact pattern first). */
export function resolveRoute(ref: RouteRef): RouteCapability | undefined {
  return findRouteCapability(ref.method, ref.path);
}

export function can(
  ctx: CapabilityContext,
  req: CapabilityRequirement,
): CapabilityResult {
  const launch = ctx.launch ?? LAUNCH_CONFIG;
  if (req.backed === false) return deny('unbacked');

  const route = req.route ? resolveRoute(req.route) : undefined;
  if (req.route && !route) return deny('unbacked');

  // The route's own slugs are an any-of (`@RequireBusinessFeature('menu',
  // 'services')`: one enabled slug opens it, as FeatureAccessGuard does); the
  // surface's extra slugs are all required. Deferred slugs are evaluated before
  // enabledFeatures (§4.2), so they stay hidden even for a business that has
  // them switched on; an any-of keeps its non-deferred slugs.
  const isDeferred = (f: string) => launch.deferredFeatures.includes(f);
  const routeFeatures = [...new Set(route?.features ?? [])];
  const surfaceFeatures = [...new Set(req.features ?? [])];

  const deferred = surfaceFeatures.find(isDeferred);
  if (deferred) return deny('deferred', deferred);
  const routeLive = routeFeatures.filter((f) => !isDeferred(f));
  if (routeFeatures.length > 0 && routeLive.length === 0) {
    return deny('deferred', routeFeatures[0]);
  }

  // RX-08: a warehouse sells nothing, so the ungated selling routes (orders,
  // payments, cash drawer, returns, customers) are closed by route; its gated
  // ones fall out of the narrowed type config below.
  if (isWarehouse(ctx.businessKind) && route && isStoreOnlyRoute(route.path)) {
    return deny('feature_unavailable_for_type');
  }

  if (ctx.businessStatus !== 'active' && !route?.allowInactiveBusiness) {
    return deny('business_blocked');
  }

  if (
    route &&
    route.roles !== null &&
    !(route.roles as readonly string[]).includes(ctx.role)
  ) {
    return deny('role');
  }

  if (
    req.permission &&
    ctx.effectivePermissions &&
    !ctx.effectivePermissions.includes(req.permission)
  ) {
    return deny('permission');
  }

  const typeConfig = getFeatureTypeConfig(ctx.businessType, ctx.businessKind);
  const offered = new Set([
    ...typeConfig.coreFeatures,
    ...typeConfig.availableFeatures,
  ]);
  // A plan grants, a toggle enables: an enabled feature the plan doesn't
  // grant is `plan` (the API's FEATURE_NOT_IN_PLAN). A plan-only feature
  // (`full-analytics`) has no toggle, so only the plan is checked.
  const featureDenial = (feature: string): CapabilityResult | undefined => {
    if (getFeatureBySlug(feature)?.planOnly) {
      return ctx.planFeatures?.[feature] ? undefined : deny('plan', feature);
    }
    // A `coveredBy` alias (`inventory` → `purchasing`) switches it on even
    // where the type doesn't offer the new slug as its own toggle, as the
    // API guard does.
    const switchedOn = featureSwitchedOn(feature, ctx.enabledFeatures);
    // An alias that is on counts even when the slug itself is listed too.
    const byAlias = !!getFeatureBySlug(feature)?.coveredBy?.some((alias) =>
      ctx.enabledFeatures.includes(alias),
    );
    if (!offered.has(feature) && !byAlias)
      return deny('feature_unavailable_for_type', feature);
    if (!switchedOn) return deny('feature_disabled', feature);
    // While the business's feature grace is open the API still serves reads
    // of a switched-on feature the plan dropped (FEATURE_GRACE_READONLY on
    // writes, below); outside it, FEATURE_NOT_IN_PLAN.
    if (ctx.planFeatures && ctx.planFeatures[feature] === false && !ctx.graceActive)
      return deny('plan', feature);
    return undefined;
  };
  for (const feature of surfaceFeatures) {
    const denial = featureDenial(feature);
    if (denial) return denial;
  }
  if (routeLive.length > 0) {
    const denials = routeLive
      .map(featureDenial)
      .filter((d): d is CapabilityResult => d !== undefined);
    if (denials.length === routeLive.length) {
      // Prefer "switched off" (actionable) over "not offered for this type".
      return (
        denials.find((d) => !d.allowed && d.reason === 'plan') ??
        denials.find((d) => !d.allowed && d.reason === 'feature_disabled') ??
        denials[0]
      );
    }
  }

  const planOnlyRoute = !!route?.plan && !!getFeatureBySlug(route.plan)?.planOnly;
  if (
    route?.plan &&
    !ctx.planFeatures?.[route.plan] &&
    (planOnlyRoute || !ctx.graceActive)
  )
    return deny('plan');

  if (
    req.write &&
    ctx.graceActive &&
    !route?.allowGraceWrites &&
    routeFeatures.length + surfaceFeatures.length > 0
  )
    return deny('grace_readonly');

  return ALLOWED;
}
