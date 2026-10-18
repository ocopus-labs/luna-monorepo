import {
  APP_MODES,
  uiCapabilities,
  type AppMode,
  type UiCapabilitySet,
} from '@ocopus/domain/browser';
import type { ShellNav, ShellNavItem } from '$lib/nav/tenant-nav';
import { isAlertMoment } from '$lib/native/push-routing';

/**
 * Device modes in the staff app (native-apps-brief §2.1, NAT-04): Counter
 * POS, Captain, Kitchen display and Owner home. A mode is where the app
 * opens and which destinations sit in the bottom nav first. It never adds
 * or removes anything: every destination still comes from the caller's
 * capability set, and a mode the role can't use falls back to the business
 * home. Pure, so it is unit-tested.
 */

/** Roles that may open Owner home (brief §2.2: STAFF and ACCOUNTANT never). */
const OWNER_HOME_ROLES: ReadonlySet<string> = new Set([
  'super_admin',
  'franchise_owner',
  'restaurant_owner',
  'business_owner',
  'manager',
]);

export function canUseOwnerHome(role: string | null | undefined): boolean {
  return !!role && OWNER_HOME_ROLES.has(role);
}

/** Which modes the caller can use in one business, from its capability set. */
export function modeAvailability(
  role: string,
  set: UiCapabilitySet,
): Readonly<Record<AppMode, boolean>> {
  const caps = uiCapabilities(set);
  const sell = caps.allowed('pos.sell') && caps.allowed('pos.quote');
  return {
    counter: sell,
    // The table-first entry needs the floor and the till's dine-in.
    captain: sell && caps.allowed('pos.tables.list') && caps.allowed('pos.tables.start'),
    kitchen: caps.allowed('kds.view'),
    owner: canUseOwnerHome(role),
  };
}

/** The screen each mode opens, under the tenant base (`/restaurant/chai-point`). */
export const MODE_PATHS: Readonly<Record<AppMode, string>> = {
  counter: '/pos',
  captain: '/captain',
  kitchen: '/kitchen-display/orders',
  owner: '/owner',
};

/** Where the app opens for this mode in this business; the business home when the role can't use it. */
export function landingPath(
  base: string,
  mode: AppMode | null,
  available: Readonly<Record<AppMode, boolean>>,
): string {
  if (mode && available[mode]) return `${base}${MODE_PATHS[mode]}`;
  return `${base}/dashboard`;
}

/** A sensible first choice in the mode picker for a personal phone. */
export function suggestedMode(roles: readonly string[]): AppMode {
  return roles.some(canUseOwnerHome) ? 'owner' : 'captain';
}

/** Modes a personal phone offers this person: Owner home only to owners and managers. */
export function personalModes(roles: readonly string[]): AppMode[] {
  return APP_MODES.filter((m) => m !== 'owner' || roles.some(canUseOwnerHome));
}

/**
 * Bottom-nav slots per mode (before More). `captain` and `owner` are the
 * mode's own home screens; the rest are nav item ids. Anything the caller
 * can't open is skipped, so the role's own order fills the gaps.
 */
const MODE_BOTTOM: Readonly<Record<AppMode, readonly string[]>> = {
  counter: ['pos', 'orders', 'tables'],
  captain: ['captain', 'orders', 'kds'],
  kitchen: ['kds', 'orders', 'menu'],
  owner: ['owner', 'orders', 'dashboard'],
};

const SLOTS = 3;

/**
 * The shell nav with the mode's emphasis: its destinations first in the
 * bottom nav. The sidebar and More sheet are unchanged (everything the role
 * allows stays reachable). The mode's home (Floor, Home) is added only when
 * the role can use it, borrowing the tables / dashboard entry it stands for.
 */
export function modeNav(
  nav: ShellNav,
  mode: AppMode | null,
  base: string,
  available: Readonly<Record<AppMode, boolean>>,
): ShellNav {
  if (!mode) return nav;
  const all = new Map<string, ShellNavItem>();
  for (const group of nav.groups) {
    for (const item of group.items) if (item.visibility === 'shown') all.set(item.id, item);
  }
  const tables = all.get('tables');
  if (available.captain && tables) {
    all.set('captain', {
      ...tables,
      id: 'captain',
      label: 'Floor',
      icon: 'floor-plan',
      path: '/captain',
      href: `${base}/captain`,
    });
  }
  const dashboard = all.get('dashboard');
  if (available.owner && dashboard) {
    all.set('owner', {
      ...dashboard,
      id: 'owner',
      label: 'Home',
      icon: 'home',
      path: '/owner',
      href: `${base}/owner`,
    });
  }
  const slots: ShellNavItem[] = [];
  const take = (item: ShellNavItem | undefined) => {
    if (!item || slots.length >= SLOTS || slots.some((s) => s.href === item.href)) return;
    slots.push(item);
  };
  for (const id of MODE_BOTTOM[mode]) take(all.get(id));
  for (const item of nav.bottom) take(item);
  return { groups: nav.groups, bottom: slots };
}

/**
 * When the app may ask for notification permission on a navigation
 * (native-apps-brief §6.6: a useful moment, never first launch).
 *
 * - Counter: on the till or orders, where a QR order alert obviously helps.
 * - Captain: never on a navigation; it asks right after the first order is
 *   sent to the kitchen (`askForAlerts` from the till).
 * - Kitchen: never: a kitchen screen is in the foreground with its socket
 *   and sound, and doesn't rely on push (§6.7).
 * - Owner: never on a navigation; Owner home explains alerts and asks when
 *   the owner taps "Turn on alerts".
 * - No mode (the web app, or before a mode is chosen): the old stand-in,
 *   the orders, POS, tables and dashboard screens.
 */
export function promptOnNavigation(mode: AppMode | null, pathname: string): boolean {
  const area = pathname.split('/').filter(Boolean)[2];
  if (mode === 'counter') return area === 'pos' || area === 'orders';
  if (mode) return false;
  return isAlertMoment(pathname);
}
