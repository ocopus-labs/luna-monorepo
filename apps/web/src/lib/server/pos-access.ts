import { POS_API, type BusinessContext } from '@ocopus/client-core';
import { businessRoute, can, type OrderType, type RouteRef } from '@ocopus/domain';
import { capabilityContext } from '$lib/nav/tenant-nav';
import type { PosAccess } from '$lib/pos/access';

/**
 * What the caller may do on the till (PRD 03 §2, POS-FR-01, -27), from the
 * generated capability map. The till belongs to the `pos` feature; sub-
 * features (tables) hide only their own control when off (POS-FR-02).
 *
 * Order types come from enabled features, not the business type: takeaway
 * always, dine-in iff `tables`. Delivery needs the address, map pin and zone
 * fee capture of PRD 07 (BE-24); it isn't offered from this till yet.
 */
export function posAccess(context: BusinessContext): PosAccess {
  const ctx = capabilityContext(context);
  const check = (route: RouteRef, features: string[] = ['pos']) =>
    can(ctx, { route, features, write: route.method !== 'GET' });
  const allowed = (route: RouteRef, features?: string[]) => check(route, features).allowed;

  const sell = check(businessRoute('orders', 'POST'));
  const quote = allowed(businessRoute('orders/quote', 'POST'));
  const tables =
    allowed(businessRoute('tables'), ['pos', 'tables']) &&
    allowed(businessRoute('tables/:id/session/start', 'POST'), ['pos', 'tables']);
  const orderTypes: OrderType[] = tables ? ['dine_in', 'takeaway'] : ['takeaway'];

  return {
    sell: sell.allowed && quote,
    reason: sell.allowed ? (quote ? null : 'role') : sell.reason,
    pay:
      allowed(businessRoute('payments', 'POST')) &&
      allowed(businessRoute('payments/split', 'POST')),
    orderTypes,
    tables,
    customers:
      allowed(businessRoute('customers/lookup', 'POST')) &&
      allowed(businessRoute('customers', 'POST')),
    loyalty:
      POS_API.loyaltyRedemption &&
      allowed(businessRoute('customers/lookup', 'POST')) &&
      allowed(businessRoute('loyalty/customers/:customerId'), ['pos', 'loyalty']),
    coupons: POS_API.couponCode && allowed(businessRoute('coupons/applicable'), ['pos', 'coupons']),
    managerApproval:
      POS_API.managerApproval &&
      context.role === 'staff' &&
      allowed(businessRoute('manager-approvals', 'POST')) &&
      allowed(businessRoute('manager-pin/approvers')),
    staffDiscountCap: context.role === 'staff',
    favorites: allowed(businessRoute('menu/favorites', 'POST')),
    toggleAvailability: allowed(businessRoute('menu/items/:itemId/toggle-availability', 'POST'), [
      'menu',
    ]),
    editLayout: allowed(businessRoute('menu/pos-layout', 'PUT'), ['menu']),
    upiQr: allowed(businessRoute('qr/payment', 'POST')),
    openOrders: allowed(businessRoute('orders/active')),
    addRounds: allowed(businessRoute('orders/:orderId/items', 'POST')),
    printKot: POS_API.printKot && allowed(businessRoute('orders/:orderId/print-kot', 'POST')),
    sendReceipt: allowed(businessRoute('orders/:orderId/send-receipt', 'POST')),
    canEnableFeature: can(ctx, { route: businessRoute('features/enable', 'POST') }).allowed,
  };
}
