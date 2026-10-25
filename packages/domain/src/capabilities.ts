import manifest from '../generated/capabilities.json';
import type { UserRole } from './roles';

/**
 * Typed access to the generated capability manifest
 * (`generated/capabilities.json`, written by `tools/capabilities` from the API
 * controllers' decorators). It records, per route, exactly what the API's
 * guards enforce; the web app's capability map (PRD 00 §4) is built on it, so
 * UI gates match the backend by construction.
 */

export type HttpMethod = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE' | 'ALL' | 'OPTIONS' | 'HEAD';

export interface ThrottleLimit {
  readonly ttl: number;
  readonly limit: number;
}

export interface RouteCapability {
  readonly method: HttpMethod;
  /** Path as served, including the global prefix unless excluded (e.g. `/api/v1/business/:businessId/orders`). */
  readonly path: string;
  /** Path without the global prefix, as written in the controller. */
  readonly routePath: string;
  readonly controller: string;
  readonly handler: string;
  /** Source file, relative to `apps/api`. */
  readonly file: string;
  /** False for a controller no module reachable from `AppModule` registers. */
  readonly mounted: boolean;
  /** `@AllowAnonymous()`: no session needed. */
  readonly public: boolean;
  readonly optionalAuth: boolean;
  /**
   * `@BusinessRoles` list: an exact-match list, not a hierarchy (`manager`
   * does not imply `staff`). `null` = no role restriction beyond membership.
   */
  readonly roles: readonly UserRole[] | null;
  /** `@Roles` (platform `User.role`), e.g. `['super_admin']`. */
  readonly platformRoles: readonly string[] | null;
  readonly permissions: readonly string[] | null;
  /** `@RequireBusinessFeature` slugs (feature registry). */
  readonly features: readonly string[];
  /** `@RequireFeature` plan feature (subscription `features` key). */
  readonly plan: string | null;
  readonly allowInactiveBusiness: boolean;
  /** `@AllowGraceWrites()`: writes stay open during feature grace (clock in / out). */
  readonly allowGraceWrites?: boolean;
  /** `@Throttle` overrides of the global per-IP limits. */
  readonly throttle: Readonly<Record<string, ThrottleLimit>> | null;
  readonly skipThrottle: boolean;
  /**
   * `@ActorThrottle`: limits per signed-in user + business, applied after the
   * per-IP ones. Routes in one `scope` share counters. Absent when unset.
   */
  readonly actorThrottle?: {
    readonly scope: string;
    readonly limits: Readonly<Record<string, ThrottleLimit>>;
    /** Who is counted: the signed-in user (default) or the verified device. */
    readonly by?: 'actor' | 'device';
    /**
     * Name of the predicate that decides which requests count (e.g.
     * `carriesSettle`: only an order create that settles). Absent = all.
     */
    readonly when?: string;
  };
  readonly cacheTtlSeconds: number | null;
}

export interface CapabilityManifest {
  readonly globalPrefix: string;
  readonly prefixExclusions: readonly string[];
  readonly routeCount: number;
  readonly routes: readonly RouteCapability[];
}

export const CAPABILITY_MANIFEST = manifest as unknown as CapabilityManifest;

/** Every mounted route (the ones the API actually serves). */
export const ROUTE_CAPABILITIES: readonly RouteCapability[] = /* @__PURE__ */ mountedRoutes();

// A function call marked pure, so bundlers drop the ~330 KB manifest from
// browser bundles that never touch the route table (they import @ocopus/domain
// for labels and constants only).
function mountedRoutes(): readonly RouteCapability[] {
  return CAPABILITY_MANIFEST.routes.filter((r) => r.mounted);
}

function matches(pattern: string, path: string): boolean {
  const a = pattern.split('/');
  const b = path.split('?')[0].split('/');
  return a.length === b.length && a.every((seg, i) => seg.startsWith(':') || seg === b[i]);
}

/**
 * The capability for a concrete request, e.g.
 * `findRouteCapability('POST', '/api/v1/business/abc/orders')`. Literal
 * segments win over parameters (`/orders/active` before `/orders/:id`).
 */
export function findRouteCapability(
  method: HttpMethod,
  path: string,
): RouteCapability | undefined {
  // The route table is static, so a lookup is memoised: `can()` resolves the
  // same few hundred route refs for every capability evaluation, and each
  // uncached lookup scans every route. Bounded, because the API also looks
  // up concrete request paths (ids in them).
  const key = `${method} ${path}`;
  if (routeLookups.has(key)) return routeLookups.get(key);
  const candidates = ROUTE_CAPABILITIES.filter(
    (r) => (r.method === method || r.method === 'ALL') && matches(r.path, path),
  );
  const params = (r: RouteCapability) => r.path.split('/').filter((s) => s.startsWith(':')).length;
  const found = candidates.sort((x, y) => params(x) - params(y))[0];
  if (routeLookups.size >= ROUTE_LOOKUP_CACHE_MAX) routeLookups.clear();
  routeLookups.set(key, found);
  return found;
}

const ROUTE_LOOKUP_CACHE_MAX = 4096;
const routeLookups = new Map<string, RouteCapability | undefined>();

/** Whether `role` passes the route's `@BusinessRoles` list (null = any member). */
export function roleAllowedFor(route: RouteCapability, role: string): boolean {
  return route.roles === null || (route.roles as readonly string[]).includes(role);
}
