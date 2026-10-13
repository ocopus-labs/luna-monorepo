import type { BusinessContext } from '@ocopus/client-core';
import { uiCapabilities, type UiCapabilitySet } from '@ocopus/domain/browser';
import type { CustomerLoyaltyAccess, LoyaltyAccess } from '$lib/loyalty/access';

/**
 * Loyalty capabilities (customers-brief §3), read from the caller's
 * evaluated capability set (`loyalty.*`). Every flag is the API's own guard
 * (`@BusinessRoles`, `@RequireBusinessFeature('loyalty')`, grace); the
 * overview, tiers and promotions name the plan when the tier can't grant
 * loyalty (explainPlan).
 */
export function loyaltyAccess(context: BusinessContext, set: UiCapabilitySet): LoyaltyAccess {
  const caps = uiCapabilities(set);
  const allowed = caps.allowed;
  const tiers = caps.result('loyalty.tiers');
  const editTiers = caps.result('loyalty.tiers.edit');
  return {
    featureOn: context.business.enabledFeatures.includes('loyalty'),
    planLocked: !tiers.allowed && tiers.reason === 'plan',
    overview: allowed('loyalty.overview'),
    overviewReason: caps.reason('loyalty.overview'),
    topMembers: allowed('loyalty.leaderboard'),
    tiers: tiers.allowed,
    tiersReason: caps.reason('loyalty.tiers'),
    editTiers: editTiers.allowed,
    promotions: allowed('loyalty.promotions'),
    promotionsReason: caps.reason('loyalty.promotions'),
    managePromotions: allowed('loyalty.promotions.create'),
    settings: allowed('loyalty.settings'),
    canEnableFeature: allowed('business.features.enable'),
    graceReadOnly: tiers.allowed && !editTiers.allowed && editTiers.reason === 'grace_readonly',
  };
}

/** The profile sheet's Loyalty section flags. */
export function customerLoyaltyAccess(set: UiCapabilitySet): CustomerLoyaltyAccess {
  const caps = uiCapabilities(set);
  return {
    read: caps.allowed('loyalty.customer.read'),
    adjust: caps.allowed('loyalty.customer.adjust'),
    generateReferral: caps.allowed('loyalty.referrals.create'),
  };
}
