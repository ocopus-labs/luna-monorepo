import { TABLES_API, type BusinessContext } from '@ocopus/client-core';
import { businessRoute, can, dineInCapabilities, type RouteRef } from '@ocopus/domain';
import { capabilityContext } from '$lib/nav/tenant-nav';
import type { TablesAccess } from '$lib/tables/access';

/**
 * What the caller may do in Tables, Reservations and the Waitlist (PRD 05
 * §2; tables-brief §2), from the generated capability map on the server so
 * the manifest never reaches the browser. A control renders only when its
 * route allows the caller. The read-only role (ACCOUNTANT) gets the pages
 * with no actions and no waitlist.
 */
const MANAGER_PLUS = new Set([
  'super_admin',
  'franchise_owner',
  'restaurant_owner',
  'business_owner',
  'manager',
]);

export function tablesAccess(context: BusinessContext): TablesAccess {
  const ctx = capabilityContext(context);
  const dine = dineInCapabilities(ctx.enabledFeatures);
  const check = (route: RouteRef, features: string[]) =>
    can(ctx, { route, features, write: route.method !== 'GET' });
  const allowed = (route: RouteRef, features: string[]) => check(route, features).allowed;
  const t = (rest: string, method: RouteRef['method'] = 'GET') =>
    businessRoute(`tables${rest}`, method);
  const r = (rest: string, method: RouteRef['method'] = 'GET') =>
    businessRoute(`reservations${rest}`, method);
  const w = (rest: string, method: RouteRef['method'] = 'GET') =>
    businessRoute(`waitlist${rest}`, method);
  const T = ['tables'];
  const R = ['tables', 'reservations'];
  const Q = ['tables', 'qr-ordering'];

  const read = check(t(''), T);
  const reservationsRead = check(r(''), R);
  const waitlistRead = check(w('/active'), R);
  const statusWrite = check(t('/:id/status', 'PATCH'), T);
  const graceReadOnly =
    read.allowed && !statusWrite.allowed && statusWrite.reason === 'grace_readonly';

  return {
    read: read.allowed,
    reason: read.allowed ? null : read.reason,
    role: context.role,
    graceReadOnly,
    features: dine,
    manage: allowed(t('', 'POST'), T),
    editLayout: allowed(t('/:id', 'PATCH'), T),
    remove: allowed(t('/:id', 'DELETE'), T),
    setStatus: allowed(t('/:id/status', 'PATCH'), T),
    endSession: allowed(t('/:id/session/end', 'POST'), T),
    maintenance: allowed(t('/:id/maintenance', 'POST'), T),
    startOrder: allowed(businessRoute('orders', 'POST'), T),
    takePayment: allowed(businessRoute('payments', 'POST'), []),
    transfer: allowed(businessRoute('orders/:orderId/transfer', 'POST'), ['orders', 'tables']),
    maskNames: context.role === 'accountant',
    qrView: dine.qr && allowed(businessRoute('qr/table/:tableId'), Q),
    qrManage: dine.qr && allowed(businessRoute('qr/table/:tableId', 'POST'), Q),
    qrRotate:
      dine.qr &&
      TABLES_API.rotateQr &&
      allowed(businessRoute('qr/table/:tableId', 'POST'), Q) &&
      MANAGER_PLUS.has(context.role),
    reservations: {
      read: reservationsRead.allowed,
      reason: reservationsRead.allowed ? null : reservationsRead.reason,
      write: allowed(r('', 'POST'), R),
      remove: allowed(r('/:id', 'DELETE'), R),
    },
    waitlist: {
      read: waitlistRead.allowed,
      reason: waitlistRead.allowed ? null : waitlistRead.reason,
      write: allowed(w('', 'POST'), R),
    },
  };
}
