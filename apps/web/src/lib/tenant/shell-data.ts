import { billingBanner, type BillingBanner, type BusinessContext } from '@ocopus/client-core';
import { OWNER_ROLES, getRoleDisplayName, type UserRole } from '@ocopus/domain/browser';
import { tenantBase } from './paths';
import { grantBannerView } from '$lib/billing/grant-banner';

/**
 * Shell facts derived from the business context on the server, so the browser
 * receives plain values and never needs the capability manifest itself.
 */

/** The plan banner in the business shell (pa24); `href` only for owners. */
export interface PlanBanner {
  readonly banner: BillingBanner;
  /** The business's billing page, for whoever may act on it; null = text only. */
  readonly href: string | null;
  /**
   * Set only for the grant notice (pricing v3 P3, decision 2026-10-24): the
   * owner may hide it; the key is per business and milestone, so it comes
   * back once at 7 days before the end and again on the last day. Billing
   * states are never dismissible.
   */
  readonly dismissKey?: string | null;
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
  const billing = billingBanner(ctx.billing, now);
  const grant =
    !billing && isOwner(ctx.role)
      ? grantBannerView(ctx.billing, ctx.business.type, ctx.business.id, now)
      : null;
  const banner = billing ?? grant?.banner ?? null;
  if (!banner) return null;
  return {
    banner,
    href: isOwner(ctx.role)
      ? `${tenantBase(ctx.business.type, ctx.business.slug)}/settings/billing`
      : null,
    dismissKey: grant?.dismissKey ?? null,
  };
}
