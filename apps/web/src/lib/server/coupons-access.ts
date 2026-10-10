import type { BusinessContext } from '@ocopus/client-core';
import { businessRoute, can, type RouteRef } from '@ocopus/domain';
import { capabilityContext } from '$lib/nav/tenant-nav';
import type { CouponsAccess } from '$lib/coupons/access';

/**
 * Coupons capabilities (customers-brief §3), from the generated capability
 * map on the server so the manifest never reaches the browser. Every flag is
 * the API's own guard for that route (`@BusinessRoles` M+,
 * `@RequireBusinessFeature('coupons')`, grace).
 */
export function couponsAccess(context: BusinessContext): CouponsAccess {
  const ctx = capabilityContext(context);
  const check = (route: RouteRef) => can(ctx, { route, write: route.method !== 'GET' });
  const read = check(businessRoute('coupons'));
  const create = check(businessRoute('coupons', 'POST'));
  return {
    read: read.allowed,
    reason: read.allowed ? null : read.reason,
    graceReadOnly: read.allowed && !create.allowed && create.reason === 'grace_readonly',
    create: create.allowed,
    edit: check(businessRoute('coupons/:id', 'PATCH')).allowed,
    archive: check(businessRoute('coupons/:id/archive', 'POST')).allowed,
    remove: check(businessRoute('coupons/:id', 'DELETE')).allowed,
    canEnableFeature: can(ctx, { route: businessRoute('features/enable', 'POST') }).allowed,
    delivery: context.business.enabledFeatures.includes('delivery'),
    loyalty: context.business.enabledFeatures.includes('loyalty'),
    customers: check(businessRoute('customers/:customerId')).allowed,
    orders: check(businessRoute('orders/:orderId')).allowed,
  };
}
