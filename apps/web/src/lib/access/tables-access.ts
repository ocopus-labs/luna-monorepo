import { TABLES_API, type BusinessContext } from '@ocopus/client-core';
import { dineInCapabilities, uiCapabilities, type UiCapabilitySet } from '@ocopus/domain/browser';
import type { TablesAccess } from '$lib/tables/access';

/**
 * What the caller may do in Tables, Reservations and the Waitlist (PRD 05
 * §2; tables-brief §2), read from the caller's evaluated capability set
 * (`tables.*`, `reservations.*`, `waitlist.*`). A control renders only when
 * its route allows the caller. The read-only role (ACCOUNTANT) gets the
 * pages with no actions and no waitlist.
 */
const MANAGER_PLUS = new Set([
  'super_admin',
  'franchise_owner',
  'restaurant_owner',
  'business_owner',
  'manager',
]);

export function tablesAccess(context: BusinessContext, set: UiCapabilitySet): TablesAccess {
  const caps = uiCapabilities(set);
  const allowed = caps.allowed;
  const dine = dineInCapabilities(context.business.enabledFeatures);

  const read = caps.result('tables.list');
  const reservationsRead = caps.result('reservations.list');
  const waitlistRead = caps.result('waitlist.list');
  const statusWrite = caps.result('tables.status');
  const graceReadOnly =
    read.allowed && !statusWrite.allowed && statusWrite.reason === 'grace_readonly';

  return {
    read: read.allowed,
    reason: read.allowed ? null : read.reason,
    role: context.role,
    graceReadOnly,
    features: dine,
    manage: allowed('tables.create'),
    editLayout: allowed('tables.edit'),
    remove: allowed('tables.remove'),
    setStatus: statusWrite.allowed,
    endSession: allowed('tables.session.end'),
    endSessionUnpaid: allowed('tables.session.end') && MANAGER_PLUS.has(context.role),
    maintenance: allowed('tables.maintenance'),
    startOrder: allowed('tables.startOrder'),
    takePayment: allowed('tables.pay'),
    transfer: allowed('tables.transfer'),
    maskNames: context.role === 'accountant',
    qrView: dine.qr && allowed('tables.qr.view'),
    qrManage: dine.qr && allowed('tables.qr.manage'),
    qrRotate:
      dine.qr &&
      TABLES_API.rotateQr &&
      allowed('tables.qr.manage') &&
      MANAGER_PLUS.has(context.role),
    reservations: {
      read: reservationsRead.allowed,
      reason: reservationsRead.allowed ? null : reservationsRead.reason,
      write: allowed('reservations.create'),
      remove: allowed('reservations.remove'),
      // CX12: the online request queue. Reject is STAFF+; reject as spam
      // (blocks the guest's phone and device for 30 days) is MANAGER+.
      reject: allowed('reservations.reject'),
      rejectSpam: allowed('reservations.reject') && MANAGER_PLUS.has(context.role),
    },
    waitlist: {
      read: waitlistRead.allowed,
      reason: waitlistRead.allowed ? null : waitlistRead.reason,
      write: allowed('waitlist.create'),
    },
  };
}
