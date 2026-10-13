import type { BusinessContext } from '@ocopus/client-core';
import { uiCapabilities, type UiCapabilitySet } from '@ocopus/domain/browser';
import type { CouponsAccess } from '$lib/coupons/access';

/**
 * Coupons capabilities (customers-brief §3), read from the caller's
 * evaluated capability set (`coupons.*`). Every flag is the API's own guard
 * for that route (`@BusinessRoles` M+, `@RequireBusinessFeature('coupons')`,
 * grace).
 */
export function couponsAccess(context: BusinessContext, set: UiCapabilitySet): CouponsAccess {
  const caps = uiCapabilities(set);
  const allowed = caps.allowed;
  const read = caps.result('coupons.list');
  const create = caps.result('coupons.create');
  return {
    read: read.allowed,
    reason: read.allowed ? null : read.reason,
    graceReadOnly: read.allowed && !create.allowed && create.reason === 'grace_readonly',
    create: create.allowed,
    edit: allowed('coupons.edit'),
    archive: allowed('coupons.archive'),
    remove: allowed('coupons.remove'),
    canEnableFeature: allowed('business.features.enable'),
    delivery: context.business.enabledFeatures.includes('delivery'),
    loyalty: context.business.enabledFeatures.includes('loyalty'),
    customers: allowed('coupons.customers'),
    orders: allowed('coupons.orders'),
  };
}
