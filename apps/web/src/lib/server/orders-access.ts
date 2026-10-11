import { ORDERS_API, POS_API, type BusinessContext } from '@ocopus/client-core';
import { businessRoute, can, canSeeRevenue, type RouteRef } from '@ocopus/domain';
import { capabilityContext } from '$lib/nav/tenant-nav';
import { denialReason } from './plan-gate';
import type { KdsAccess, OrdersAccess } from '$lib/orders/access';

/**
 * What the caller may do in Orders and on the KDS (PRD 04 §2), worked out on
 * the server from the generated capability map so the manifest never reaches
 * the browser. A control renders only when its route allows the caller; a
 * read-only role (ACCOUNTANT) gets the same pages with no actions.
 */
const MANAGER_PLUS = new Set([
  'super_admin',
  'franchise_owner',
  'restaurant_owner',
  'business_owner',
  'manager',
]);

export function ordersAccess(context: BusinessContext): OrdersAccess {
  const ctx = capabilityContext(context);
  const check = (route: RouteRef, features: string[] = ['orders']) =>
    can(ctx, { route, features, write: route.method !== 'GET' });
  const allowed = (route: RouteRef, features?: string[]) => check(route, features).allowed;
  const order = (method: RouteRef['method'], rest: string) =>
    businessRoute(`orders/:orderId${rest}`, method);
  const read = check(businessRoute('orders'));
  const role = context.role;

  return {
    read: read.allowed,
    reason: read.allowed ? null : read.reason,
    role,
    // Revenue figures: MANAGER+ and ACCOUNTANT (Q33).
    // A hint for the skeleton only; the figures render when the server
    // sends them (BE-ORD-09 strips them for STAFF).
    revenue: canSeeRevenue(role),
    changeStatus: allowed(order('PATCH', '/status')),
    // STAFF and up may accept (the route's roles, so never ACCOUNTANT); which
    // orders a role decides is per order: `canDecidePendingOrder` (BE-QR-04,
    // table-QR dine-in STAFF+, online MANAGER+).
    approve: allowed(order('POST', '/accept')),
    editItems: allowed(order('POST', '/items')),
    itemStatus: allowed(order('PATCH', '/items/:itemId/status')),
    cancelItem: allowed(order('PATCH', '/items/:itemId/cancel')),
    discount: allowed(order('POST', '/discount')),
    managerApproval:
      POS_API.managerApproval &&
      role === 'staff' &&
      allowed(businessRoute('manager-approvals', 'POST'), []),
    staffDiscountCap: role === 'staff',
    transfer: allowed(order('POST', '/transfer'), ['orders', 'tables']),
    split: allowed(order('POST', '/split'), ['orders', 'tables']),
    merge: allowed(order('POST', '/merge')),
    remove: allowed(businessRoute('orders/:orderId', 'DELETE')),
    pay: allowed(businessRoute('payments', 'POST'), []),
    upiQr: allowed(businessRoute('qr/payment', 'POST'), []),
    selfReport: allowed(businessRoute('payments/self-reports/:paymentId/confirm', 'POST'), []),
    refund: allowed(businessRoute('payments/:paymentId/refund', 'POST'), []),
    restock: allowed(businessRoute('inventory/orders/:orderId/restock'), []),
    voidPayment: allowed(businessRoute('payments/:paymentId', 'DELETE'), []),
    einvoiceRead: allowed(businessRoute('tax/einvoice/status/:orderId'), []),
    einvoiceWrite: allowed(businessRoute('tax/einvoice/generate/:orderId', 'POST'), []),
    reprintKot: allowed(order('POST', '/reprint-kot')),
    sendReceipt: allowed(order('POST', '/send-receipt')),
    export: allowed(businessRoute('orders/export')),
    tables: allowed(businessRoute('tables'), ['tables']),
    // BE-POS-06 / ORD-FR-72: MANAGER+ (the route's roles) clear a stuck guard.
    clearGuard: ORDERS_API.gatewayAttempt && allowed(order('POST', '/gateway-attempt/clear'), []),
    gatewayAttempt: ORDERS_API.gatewayAttempt && allowed(order('GET', '/gateway-attempt'), []),
    kitchen: kitchenEntry(context),
    kitchenDisplay:
      context.business.enabledFeatures.includes('kds') &&
      context.subscription?.planFeatures?.kds !== false,
  };
}

/**
 * How the Orders area points to the kitchen display: the screen itself when
 * it's on; for owners and managers with it off, a quiet way to turn it on
 * (or say who can). STAFF see nothing when it's off, as in the nav.
 */
function kitchenEntry(context: BusinessContext): OrdersAccess['kitchen'] {
  const k = kdsAccess(context);
  if (k.view) return { state: 'on' };
  if (!MANAGER_PLUS.has(context.role)) return null;
  if (k.reason === 'deferred' || k.reason === 'unbacked') return null;
  if (k.reason === 'plan') return { state: 'plan' };
  if (k.reason === 'feature_disabled') {
    // The KDS is a Growth feature (`minimumTier: 'GROWTH'`): turning it on from a
    // plan without it would only 403, so point to the plans instead.
    const planHasIt = context.subscription?.planFeatures?.kds;
    if (planHasIt === false) return { state: 'plan' };
    return { state: k.canEnableFeature ? 'off-can-enable' : 'off' };
  }
  return null;
}

export function kdsAccess(context: BusinessContext): KdsAccess {
  const ctx = capabilityContext(context);
  const view = can(ctx, { route: businessRoute('kitchen-stations'), features: ['kds'] });
  const act = can(ctx, {
    route: businessRoute('orders/:orderId/items/:itemId/status', 'PATCH'),
    features: ['kds'],
    write: true,
  });
  return {
    view: view.allowed,
    reason: denialReason(context, view),
    act: act.allowed,
    complete: can(ctx, {
      route: businessRoute('orders/:orderId/status', 'PATCH'),
      features: ['kds'],
      write: true,
    }).allowed,
    reprintKot: can(ctx, {
      route: businessRoute('orders/:orderId/reprint-kot', 'POST'),
      write: true,
    }).allowed,
    canEnableFeature: can(ctx, { route: businessRoute('features/enable', 'POST') }).allowed,
  };
}
