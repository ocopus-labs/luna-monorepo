import { billingBanner, type BillingBanner, type BusinessContext } from '@ocopus/client-core';
import { OWNER_ROLES, getRoleDisplayName, type UserRole } from '@ocopus/domain/browser';
import { tenantBase } from './paths';
import { grantBanner } from '$lib/billing/grant-banner';

/**
 * Shell facts derived from the business context on the server, so the browser
 * receives plain values and never needs the capability manifest itself.
 */

/** The plan banner in the business shell (pa24); `href` only for owners. */
export interface PlanBanner {
  readonly banner: BillingBanner;
  /** The business's billing page, for whoever may act on it; null = text only. */
  readonly href: string | null;
}

export function roleLabel(role: string): string {
  return getRoleDisplayName(role as UserRole) || role;
}

export function isOwner(role: string): boolean {
  return OWNER_ROLES.includes(role as UserRole);
}

/** Plan badge (FND-FR-116): owners only; an unknown or missing plan is Free. */
export function planBadge(ctx: BusinessContext): string | null {
  if (!isOwner(ctx.role)) return null;
  return ctx.subscription?.planName ?? (ctx.tier === 'FREE' ? 'Free' : ctx.tier);
}

/**
 * pa24: the one banner for this business, from its plan summary
 * (`billingBanner`, worst first). Every member sees it; owners also get the
 * action into the business's billing page, and (pricing v3 P3) the notice
 * about their grandfather or comp grants (`grantBanner`).
 */
export function planBanner(ctx: BusinessContext, now: Date = new Date()): PlanBanner | null {
  // Pricing v3 P3: the grandfather / comp grant notice is the owners' alone,
  // and any billing state outranks it.
  const banner =
    billingBanner(ctx.billing, now) ??
    (isOwner(ctx.role) ? grantBanner(ctx.billing, ctx.business.type, now) : null);
  if (!banner) return null;
  return {
    banner,
    href: isOwner(ctx.role)
      ? `${tenantBase(ctx.business.type, ctx.business.slug)}/settings/billing`
      : null,
  };
}
