import { POS_API, type BusinessContext } from '@ocopus/client-core';
import { uiCapabilities, type OrderType, type UiCapabilitySet } from '@ocopus/domain/browser';
import type { PosAccess } from '$lib/pos/access';

/**
 * What the caller may do on the till (PRD 03 §2, POS-FR-01, -27), read from
 * the caller's evaluated capability set (`GET /business/:id/capabilities`,
 * `pos.*` in `@ocopus/domain` `ui-capabilities.ts`). The till belongs to the
 * `pos` feature; sub-features (tables) hide only their own control when off
 * (POS-FR-02).
 *
 * Order types come from enabled features, not the business type: takeaway
 * always, dine-in iff `tables`, counter (paid now, ORD-3b) iff the caller
 * records payments. Delivery needs the address, map pin and zone
 * fee capture of PRD 07 (BE-24); it isn't offered from this till yet.
 */
export function posAccess(context: BusinessContext, set: UiCapabilitySet): PosAccess {
  const caps = uiCapabilities(set);
  const allowed = caps.allowed;

  const sell = caps.result('pos.sell');
  const quote = allowed('pos.quote');
  const tables = allowed('pos.tables.list') && allowed('pos.tables.start');
  const pay = allowed('pos.pay') && allowed('pos.pay.split');
  // ORD-3b: a counter sale is paid as it is rung up (one instant sale), so
  // it is offered only to someone who records payments.
  const orderTypes: OrderType[] = [
    ...(tables ? (['dine_in'] as const) : []),
    'takeaway',
    ...(pay ? (['counter'] as const) : []),
  ];

  return {
    sell: sell.allowed && quote,
    reason: sell.allowed ? (quote ? null : 'role') : sell.reason,
    pay,
    orderTypes,
    tables,
    customers: allowed('pos.customers.lookup') && allowed('pos.customers.create'),
    loyalty: POS_API.loyaltyRedemption && allowed('pos.customers.lookup') && allowed('pos.loyalty'),
    coupons: POS_API.couponCode && allowed('pos.coupons'),
    managerApproval:
      POS_API.managerApproval &&
      context.role === 'staff' &&
      allowed('pos.approvals.request') &&
      allowed('pos.approvals.approvers'),
    // BE-NAT-01: or ask a manager's phone instead of the PIN.
    remoteApproval:
      POS_API.managerApproval && context.role === 'staff' && allowed('pos.approvals.remote'),
    staffDiscountCap: context.role === 'staff',
    favorites: allowed('pos.favorites'),
    toggleAvailability: allowed('pos.availability'),
    editLayout: allowed('pos.layout.edit'),
    upiQr: allowed('pos.upiQr'),
    returnCredit: pay && allowed('pos.returnCredit'),
    openOrders: allowed('pos.openOrders'),
    addRounds: allowed('pos.addRounds'),
    printKot: POS_API.printKot && allowed('pos.printKot'),
    sendReceipt: allowed('pos.sendReceipt'),
    openDrawer: allowed('pos.openDrawer'),
    canEnableFeature: allowed('business.features.enable'),
  };
}
