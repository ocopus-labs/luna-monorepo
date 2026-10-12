/**
 * `/launch` and `/launch/<surface>` (pwa-brief §4.2, D-A7, PWA-03b): where
 * the installed app opens. Pure, so every row of the table is unit-tested;
 * the route (`src/routes/launch/[[surface]]/+server.ts`) only reads the
 * session, the cookies and the business context.
 */

export const LAUNCH_SURFACES = ['pos', 'orders', 'kds'] as const;
export type LaunchSurface = (typeof LAUNCH_SURFACES)[number];

/** What the `ocopus_last_surface` cookie records. */
export type LastSurface = 'pos' | 'orders' | 'kds' | 'board' | 'other';

export function isLaunchSurface(value: string | undefined): value is LaunchSurface {
  return (LAUNCH_SURFACES as readonly string[]).includes(value ?? '');
}

/** The work surface a tenant path belongs to (`rest` is the path after `/<type>/<slug>`). */
export function surfaceOf(rest: string): LastSurface {
  if (/^\/pos(?:\/|$)/.test(rest)) return 'pos';
  if (/^\/orders(?:\/|$)/.test(rest)) return 'orders';
  if (/^\/kitchen-display\/status(?:\/|$)/.test(rest)) return 'board';
  if (/^\/kitchen-display(?:\/|$)/.test(rest)) return 'kds';
  return 'other';
}

export function parseLastSurface(value: string | undefined): LastSurface | null {
  return value === 'pos' ||
    value === 'orders' ||
    value === 'kds' ||
    value === 'board' ||
    value === 'other'
    ? value
    : null;
}

/** `<type>/<slug>` from the `ocopus_last_ws` cookie. */
export function parseLastWorkspace(
  value: string | undefined,
): { type: string; slug: string } | null {
  const m = /^([a-z0-9_-]{1,40})\/([a-z0-9-]{1,120})$/.exec(value ?? '');
  return m ? { type: m[1]!, slug: m[2]! } : null;
}

export interface LaunchBusiness {
  readonly slug: string;
  readonly type: string;
  readonly status: string;
}

/**
 * The business to open: the cookie's, if the user still belongs to it;
 * else the only one; else none (the picker at `/dashboard`).
 */
export function pickBusiness<B extends LaunchBusiness>(
  businesses: readonly B[],
  last: { slug: string } | null,
): B | null {
  const active = businesses.filter((b) => b.status !== 'deleted');
  if (last) {
    const match = active.find((b) => b.slug === last.slug);
    if (match) return match;
  }
  return active.length === 1 ? active[0]! : null;
}

/** What the caller may open in that business (from the capability map, on the server). */
export interface LaunchAccess {
  readonly role: string;
  readonly pos: boolean;
  readonly orders: boolean;
  readonly kds: boolean;
  readonly board: boolean;
  /** The first Finance page this role can open (`/payments`, …), for an accountant. */
  readonly financeHome: string | null;
}

const MANAGER_PLUS = new Set([
  'super_admin',
  'franchise_owner',
  'restaurant_owner',
  'business_owner',
  'manager',
]);

const PATHS: Record<LaunchSurface | 'board', string> = {
  pos: '/pos',
  orders: '/orders',
  kds: '/kitchen-display/orders',
  board: '/kitchen-display/status',
};

/** The role's home (D-A7 table): STAFF → POS, ACCOUNTANT → Finance, MANAGER+ → dashboard. */
export function roleHome(access: LaunchAccess): string {
  if (MANAGER_PLUS.has(access.role)) return '/dashboard';
  if (access.role === 'accountant') return access.financeHome ?? '/dashboard';
  if (access.pos) return PATHS.pos;
  if (access.orders) return PATHS.orders;
  return '/dashboard';
}

/**
 * The tenant-relative target for a launch. A named surface the role can't
 * open falls back to the role home with `?notice=surface-unavailable`.
 * Without one, a kiosk reopens the KDS or hall board it was last on.
 */
export function launchTarget(
  surface: LaunchSurface | null,
  access: LaunchAccess,
  last: LastSurface | null,
): string {
  if (surface) {
    return access[surface] ? PATHS[surface] : `${roleHome(access)}?notice=surface-unavailable`;
  }
  if (last === 'kds' && access.kds) return PATHS.kds;
  if (last === 'board' && access.board) return PATHS.board;
  return roleHome(access);
}
