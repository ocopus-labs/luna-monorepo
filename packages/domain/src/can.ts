import {
  findRouteCapability,
  type HttpMethod,
  type RouteCapability,
} from './capabilities';
import { getFeatureTypeConfig } from './feature-registry';
import { LAUNCH_CONFIG, type LaunchConfig } from './launch-config';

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
  /** `active`, `suspended`, `deleted`, … (`Restaurant.status`). */
  readonly businessStatus: string;
  /** Empty means none enabled, everywhere. */
  readonly enabledFeatures: readonly string[];
  /** The business owner's plan `features` map (`subscription.plan.features`); null = no plan. */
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

  const features = [
    ...new Set([...(route?.features ?? []), ...(req.features ?? [])]),
  ];

  // Deferred features are evaluated before enabledFeatures (§4.2), so they
  // stay hidden even for a business that has them switched on.
  const deferred = features.find((f) => launch.deferredFeatures.includes(f));
  if (deferred) return deny('deferred', deferred);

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

  const typeConfig = getFeatureTypeConfig(ctx.businessType);
  const offered = new Set([
    ...typeConfig.coreFeatures,
    ...typeConfig.availableFeatures,
  ]);
  for (const feature of features) {
    if (!offered.has(feature))
      return deny('feature_unavailable_for_type', feature);
    if (!ctx.enabledFeatures.includes(feature))
      return deny('feature_disabled', feature);
  }

  if (route?.plan && !ctx.planFeatures?.[route.plan]) return deny('plan');

  if (req.write && ctx.graceActive && features.length > 0)
    return deny('grace_readonly');

  return ALLOWED;
}
