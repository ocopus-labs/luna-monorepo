import type { BusinessContext } from '@ocopus/client-core';
import { businessRoute, can, type RouteRef } from '@ocopus/domain';
import { capabilityContext } from '$lib/nav/tenant-nav';
import type { DrawerAccess, PaymentsAccess } from '$lib/finance/access';

/**
 * What the caller may do in Finance phase A (finance-brief §3), from the
 * generated capability map on the server so the manifest never reaches the
 * browser. STAFF read payments only as their own shift (D12): the list route
 * admits them, the summary route doesn't, and that difference is the view.
 */
export function paymentsAccess(context: BusinessContext): PaymentsAccess {
  const ctx = capabilityContext(context);
  const check = (route: RouteRef) => can(ctx, { route, write: route.method !== 'GET' });
  const summary = check(businessRoute('payments/summary'));
  const list = check(businessRoute('payments'));
  return {
    full: summary.allowed,
    ownShift: !summary.allowed && list.allowed,
    reason: summary.allowed || list.allowed ? null : (summary.reason ?? list.reason),
    exportCsv: check(businessRoute('payments/export')).allowed,
    refund: check(businessRoute('payments/:paymentId/refund', 'POST')).allowed,
  };
}

export function drawerAccess(context: BusinessContext): DrawerAccess {
  const ctx = capabilityContext(context);
  const check = (route: RouteRef) => can(ctx, { route, write: route.method !== 'GET' });
  const current = check(businessRoute('cash-drawer/current'));
  return {
    read: current.allowed,
    reason: current.allowed ? null : current.reason,
    open: check(businessRoute('cash-drawer/open', 'POST')).allowed,
    close: check(businessRoute('cash-drawer/close', 'POST')).allowed,
    history: check(businessRoute('cash-drawer/history')).allowed,
    // D7: STAFF count blind; managers and owners see the expected amount while counting.
    blindCount: context.role === 'staff',
  };
}
