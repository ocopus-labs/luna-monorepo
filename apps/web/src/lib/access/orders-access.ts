import { ORDERS_API, POS_API, type BusinessContext } from '@ocopus/client-core';
import { canSeeRevenue, uiCapabilities, type UiCapabilitySet } from '@ocopus/domain/browser';
import type { KdsAccess, OrdersAccess } from '$lib/orders/access';
import { returnsAccess } from './returns-access';

/**
 * What the caller may do in Orders and on the KDS (PRD 04 §2), read from the
 * caller's evaluated capability set (`orders.*`, `kds.*`): the API evaluates
 * the capability map, so the manifest never reaches a client. A control
 * renders only when its route allows the caller; a read-only role
 * (ACCOUNTANT) gets the same pages with no actions.
 */
const MANAGER_PLUS = new Set([
  'super_admin',
  'franchise_owner',
  'restaurant_owner',
  'business_owner',
  'manager',
]);

export function ordersAccess(context: BusinessContext, set: UiCapabilitySet): OrdersAccess {
  const caps = uiCapabilities(set);
  const allowed = caps.allowed;
  const read = caps.result('orders.list');
  const role = context.role;
  const ret = returnsAccess(context, allowed('orders.returns.create'));

  return {
    read: read.allowed,
    reason: read.allowed ? null : read.reason,
    role,
    // Revenue figures: MANAGER+ and ACCOUNTANT (Q33).
    // A hint for the skeleton only; the figures render when the server
    // sends them (BE-ORD-09 strips them for STAFF).
    revenue: canSeeRevenue(role),
    changeStatus: allowed('orders.status'),
    // QA P0-1: the server lets only MANAGER+ close an unpaid bill.
    closeUnpaid: allowed('orders.status') && MANAGER_PLUS.has(role),
    // STAFF and up may accept (the route's roles, so never ACCOUNTANT); which
    // orders a role decides is per order: `canDecidePendingOrder` (BE-QR-04,
    // table-QR dine-in STAFF+, online MANAGER+).
    approve: allowed('orders.approve'),
    editItems: allowed('orders.items.add'),
    itemStatus: allowed('orders.items.status'),
    cancelItem: allowed('orders.items.cancel'),
    discount: allowed('orders.discount'),
    managerApproval:
      POS_API.managerApproval && role === 'staff' && allowed('orders.approvals.request'),
    // CQ-11: or ask a manager's phone for a void or cancel (BE-NAT-01).
    remoteApproval: POS_API.managerApproval && role === 'staff' && allowed('pos.approvals.remote'),
    staffDiscountCap: role === 'staff',
    transfer: allowed('orders.transfer'),
    split: allowed('orders.split'),
    merge: allowed('orders.merge'),
    remove: allowed('orders.remove'),
    pay: allowed('orders.pay'),
    upiQr: allowed('orders.upiQr'),
    selfReport: allowed('orders.selfReport'),
    refund: allowed('orders.refund'),
    restock: allowed('orders.restock'),
    voidPayment: allowed('orders.voidPayment'),
    returns: ret.allowed,
    returnLimit: ret.limit,
    returnsRead: allowed('orders.returns.read'),
    tillSale: allowed('pos.sell') && allowed('pos.quote') && allowed('pos.pay'),
    alterationsRead: allowed('alterations.read'),
    alterationsCreate: allowed('alterations.create'),
    estimatesRead: allowed('estimates.read'),
    estimatesCreate: allowed('estimates.create'),
    estimatesUpdate: allowed('estimates.update'),
    estimatesStatus: allowed('estimates.status'),
    estimatesShare: allowed('estimates.share'),
    estimatesPdf: allowed('estimates.pdf'),
    estimatesConvert: allowed('estimates.convert'),
    estimatesDelete: allowed('estimates.delete'),
    estimatesSettings: allowed('estimates.settings'),
    estimatesCustomers: allowed('customers.list'),
    einvoiceRead: allowed('orders.einvoice.read'),
    einvoiceWrite: allowed('orders.einvoice.write'),
    ewayBillWrite: allowed('orders.ewayBill.write'),
    ewayBillRead: allowed('orders.ewayBill.read'),
    ewayBillFiles: allowed('gst.ewayBill.read'),
    einvoiceFiles: allowed('gst.einvoice.read'),
    reprintKot: allowed('orders.reprintKot'),
    sendReceipt: allowed('orders.sendReceipt'),
    export: allowed('orders.export'),
    tables: allowed('orders.tables'),
    offlineReview: allowed('orders.offlineReview'),
    offlineReviewResolve: allowed('orders.offlineReview.resolve'),
    // BE-POS-06 / ORD-FR-72: MANAGER+ (the route's roles) clear a stuck guard.
    clearGuard: ORDERS_API.gatewayAttempt && allowed('orders.guard.clear'),
    gatewayAttempt: ORDERS_API.gatewayAttempt && allowed('orders.guard.read'),
    kitchen: kitchenEntry(context, set),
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
function kitchenEntry(context: BusinessContext, set: UiCapabilitySet): OrdersAccess['kitchen'] {
  const k = kdsAccess(set);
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

export function kdsAccess(set: UiCapabilitySet): KdsAccess {
  const caps = uiCapabilities(set);
  return {
    view: caps.allowed('kds.view'),
    // `kds.view` names the plan when the tier can't grant the KDS (explainPlan).
    reason: caps.reason('kds.view'),
    act: caps.allowed('kds.act'),
    complete: caps.allowed('kds.complete'),
    reprintKot: caps.allowed('kds.reprintKot'),
    canEnableFeature: caps.allowed('business.features.enable'),
  };
}
