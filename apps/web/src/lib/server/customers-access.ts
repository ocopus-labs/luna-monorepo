import type { BusinessContext } from '@ocopus/client-core';
import { businessRoute, can, type RouteRef } from '@ocopus/domain';
import { capabilityContext } from '$lib/nav/tenant-nav';
import type { CustomersAccess } from '$lib/customers/access';
import { customerLoyaltyAccess } from './loyalty-access';

/**
 * Customers capabilities (customers-brief §3), from the generated capability
 * map on the server so the manifest never reaches the browser. Every flag is
 * the API's own guard for that route.
 */
export function customersAccess(context: BusinessContext): CustomersAccess {
  const ctx = capabilityContext(context);
  const check = (route: RouteRef) => can(ctx, { route, write: route.method !== 'GET' });
  const read = check(businessRoute('customers'));
  const merge = check(businessRoute('customers/merge', 'POST')).allowed;
  return {
    read: read.allowed,
    reason: read.allowed ? null : read.reason,
    stats: check(businessRoute('customers/stats')).allowed,
    // The insights route (lifetime value, top spenders) admits exactly the
    // roles the API sends spend and order totals to.
    money: check(businessRoute('customers/insights')).allowed,
    create: check(businessRoute('customers', 'POST')).allowed,
    edit: check(businessRoute('customers/:customerId', 'PATCH')).allowed,
    manage: merge,
    remove: check(businessRoute('customers/:customerId', 'DELETE')).allowed,
    exportCsv: check(businessRoute('customers/export')).allowed,
    merge,
    erase: check(businessRoute('customers/:customerId/erase', 'POST')).allowed,
    dataExport: check(businessRoute('customers/:customerId/data-export')).allowed,
    recordConsent: check(businessRoute('customers/:customerId/consents', 'POST')).allowed,
    duplicates: check(businessRoute('customers/duplicates')).allowed,
    loyalty: customerLoyaltyAccess(context),
  };
}
