import {
  NAV_ITEMS,
  bottomNavItems,
  navCapabilityId,
  resolveNavFrom,
  uiCapabilities,
  type ResolvedNavGroup,
  type ResolvedNavItem,
  type UiCapabilitySet,
} from '@ocopus/domain/browser';
import type { BusinessContext } from '@ocopus/client-core';
import { activeHref, tenantBase } from '$lib/tenant/paths';

/**
 * The tenant shell's nav, built once from the business context and the
 * caller's evaluated capability set (`GET /business/:id/capabilities`,
 * PRD 00 §4.3, TAURI-01). Sidebar, bottom nav and the More sheet all read
 * this, so they can't disagree (`FND-FR-14`). Browser-safe: the SPA and the
 * native shells build the same nav from the same set.
 */

export interface ShellNavItem extends ResolvedNavItem {
  readonly href: string;
}

export interface ShellNavGroup extends Omit<ResolvedNavGroup, 'items'> {
  readonly items: readonly ShellNavItem[];
}

export interface ShellNav {
  readonly groups: readonly ShellNavGroup[];
  /** The 0–3 bottom-nav slots before More. */
  readonly bottom: readonly ShellNavItem[];
}

export function buildShellNav(ctx: BusinessContext, set: UiCapabilitySet): ShellNav {
  const caps = uiCapabilities(set);
  const base = tenantBase(ctx.business.type, ctx.business.slug);
  // GST exists only for a GST-registered business (finance-brief §2.1).
  const items = NAV_ITEMS.filter((item) => item.id !== 'gst' || ctx.business.gst);
  const resolved = resolveNavFrom(
    (item) => caps.result(navCapabilityId(item)),
    ctx.role,
    ctx.business.type,
    items,
  );
  const withHref = (item: ResolvedNavItem): ShellNavItem => ({
    ...item,
    href: `${base}${item.path}`,
  });
  return {
    groups: resolved.map((group) => ({ ...group, items: group.items.map(withHref) })),
    bottom: bottomNavItems(resolved, ctx.role).map(withHref),
  };
}

/** The href of the nav item the current page belongs to. */
export function activeNavHref(nav: ShellNav, pathname: string): string | null {
  return activeHref(
    pathname,
    nav.groups.flatMap((g) => g.items.map((i) => i.href)),
  );
}
