import { uiCapabilities, type UiCapabilitySet } from '@ocopus/domain/browser';
import type { CustomersAccess } from '$lib/customers/access';
import { customerLoyaltyAccess } from './loyalty-access';

/**
 * Customers capabilities (customers-brief §3), read from the caller's
 * evaluated capability set (`customers.*`), so the manifest never reaches a
 * client. Every flag is the API's own guard for that route.
 */
export function customersAccess(set: UiCapabilitySet): CustomersAccess {
  const caps = uiCapabilities(set);
  const allowed = caps.allowed;
  const read = caps.result('customers.list');
  const merge = allowed('customers.merge');
  return {
    read: read.allowed,
    reason: read.allowed ? null : read.reason,
    stats: allowed('customers.stats'),
    // The insights route (lifetime value, top spenders) admits exactly the
    // roles the API sends spend and order totals to.
    money: allowed('customers.money'),
    create: allowed('customers.create'),
    edit: allowed('customers.edit'),
    manage: merge,
    remove: allowed('customers.remove'),
    exportCsv: allowed('customers.export'),
    merge,
    erase: allowed('customers.erase'),
    dataExport: allowed('customers.dataExport'),
    recordConsent: allowed('customers.consents.record'),
    duplicates: allowed('customers.duplicates'),
    loyalty: customerLoyaltyAccess(set),
    account: allowed('receivables.read'),
    storeCredit: allowed('pos.storeCredit'),
    storeCreditTopUp: allowed('pos.walletTopUp'),
    storeCreditStatement: allowed('storedValue.statement'),
  };
}
