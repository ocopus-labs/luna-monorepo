import type { BusinessContext } from '@ocopus/client-core';
import { businessRoute, can, type RouteRef } from '@ocopus/domain';
import { capabilityContext } from '$lib/nav/tenant-nav';
import { denialReason } from './plan-gate';
import type { CustomerLoyaltyAccess, LoyaltyAccess } from '$lib/loyalty/access';

/**
 * Loyalty capabilities (customers-brief §3), from the generated capability
 * map on the server so the manifest never reaches the browser. Every flag is
 * the API's own guard (`@BusinessRoles`, `@RequireBusinessFeature('loyalty')`,
 * grace).
 */
export function loyaltyAccess(context: BusinessContext): LoyaltyAccess {
  const ctx = capabilityContext(context);
  const check = (route: RouteRef) => can(ctx, { route, write: route.method !== 'GET' });
  const overview = check(businessRoute('loyalty/overview'));
  const tiers = check(businessRoute('loyalty/tiers'));
  const promotions = check(businessRoute('loyalty/promotions'));
  const editTiers = check(businessRoute('loyalty/tiers', 'PUT'));
  return {
    featureOn: context.business.enabledFeatures.includes('loyalty'),
    planLocked: !tiers.allowed && denialReason(context, tiers) === 'plan',
    overview: overview.allowed,
    overviewReason: denialReason(context, overview),
    topMembers: check(businessRoute('loyalty/leaderboard')).allowed,
    tiers: tiers.allowed,
    tiersReason: denialReason(context, tiers),
    editTiers: editTiers.allowed,
    promotions: promotions.allowed,
    promotionsReason: denialReason(context, promotions),
    managePromotions: check(businessRoute('loyalty/promotions', 'POST')).allowed,
    settings: check(businessRoute('loyalty/settings')).allowed,
    canEnableFeature: can(ctx, { route: businessRoute('features/enable', 'POST') }).allowed,
    graceReadOnly: tiers.allowed && !editTiers.allowed && editTiers.reason === 'grace_readonly',
  };
}

/** The profile sheet's Loyalty section flags. */
export function customerLoyaltyAccess(context: BusinessContext): CustomerLoyaltyAccess {
  const ctx = capabilityContext(context);
  const check = (route: RouteRef) => can(ctx, { route, write: route.method !== 'GET' });
  return {
    read: check(businessRoute('loyalty/customers/:customerId')).allowed,
    adjust: check(businessRoute('loyalty/customers/:customerId/adjust', 'POST')).allowed,
    generateReferral: check(businessRoute('loyalty/referrals', 'POST')).allowed,
  };
}
