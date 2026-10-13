import { can, type CapabilityContext } from './can';
import {
  NAV_ITEMS,
  navVisibilityFor,
  resolveNavFrom,
  type NavItem,
  type NavVisibility,
  type ResolvedNavGroup,
} from './nav';
import type { CapabilityReason, CapabilityRequirement } from './can';

/**
 * Server-only half of `nav.ts`: the nav evaluated with `can()` over the
 * generated manifest. Clients resolve the same list from the evaluated
 * capability set instead (`resolveNavFrom`), so this stays out of the
 * browser entry.
 */

/** The requirement a nav item is evaluated under: its route plus its feature. */
export function navRequirement(item: NavItem): CapabilityRequirement {
  return { route: item.route, features: item.feature ? [item.feature] : [] };
}

/** How a nav entry renders for a capability outcome (§4.3 table). */
export function navVisibility(
  ctx: CapabilityContext,
  item: NavItem,
): { visibility: NavVisibility; reason?: CapabilityReason } {
  return navVisibilityFor(can(ctx, navRequirement(item)), ctx.role);
}

/** The capability-filtered, grouped nav; groups with no visible item disappear. */
export function resolveNav(
  ctx: CapabilityContext,
  items: readonly NavItem[] = NAV_ITEMS,
): ResolvedNavGroup[] {
  return resolveNavFrom(
    (item) => can(ctx, navRequirement(item)),
    ctx.role,
    ctx.businessType,
    items,
  );
}
