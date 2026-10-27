import type { CapabilityReason } from '@ocopus/domain/browser';
import type { CustomerLoyaltyAccess } from '$lib/loyalty/access';
import { tenantBase } from '$lib/tenant/paths';

/**
 * Customers phase A (customers-brief §3), as plain flags computed on the
 * server from the capability map. STAFF read and edit (masked lists, audited
 * profiles); managers also merge, erase, export and record consent;
 * ACCOUNTANT reads the figure strip only.
 */
export interface CustomersAccess {
  readonly read: boolean;
  readonly reason: CapabilityReason | null;
  /** The figure strip (ACCOUNTANT too). */
  readonly stats: boolean;
  /**
   * Money figures: spend, average order and order totals (MANAGER+). STAFF
   * get them as null from the API, so the columns are not rendered at all.
   */
  readonly money: boolean;
  readonly create: boolean;
  readonly edit: boolean;
  /** Merge, erase, data export, consent writes, CSV (MANAGER+). */
  readonly manage: boolean;
  readonly remove: boolean;
  readonly exportCsv: boolean;
  readonly merge: boolean;
  readonly erase: boolean;
  readonly dataExport: boolean;
  readonly recordConsent: boolean;
  readonly duplicates: boolean;
  /** The profile's Loyalty section (phase B), when the feature is on. */
  readonly loyalty: CustomerLoyaltyAccess;
  /** RX-31: the profile's Account section (what they owe on account; MANAGER+). */
  readonly account: boolean;
  /** RX-48: the profile's Store credit section: balance (STAFF too). */
  readonly storeCredit: boolean;
  /** RX-48: top up the customer's store credit (STAFF+, they run the till). */
  readonly storeCreditTopUp: boolean;
  /** RX-48: the store credit statement (MANAGER+ and ACCOUNTANT). */
  readonly storeCreditStatement: boolean;
}

export interface CustomersPage {
  readonly businessId: string;
  readonly businessName: string;
  readonly tenant: string;
  readonly timezone: string;
  readonly currency: string;
  readonly role: string;
  /** Vertical label for "customers" (Members for a gym, Patients for a clinic). */
  readonly noun: string;
}

export function customersPage(data: {
  outcome: string;
  context?: {
    role: string;
    business: {
      id: string;
      name: string;
      type: string;
      slug: string;
      timezone: string;
      currency: string;
    };
  };
}): CustomersPage | null {
  if (data.outcome !== 'ok' || !data.context) return null;
  const b = data.context.business;
  return {
    businessId: b.id,
    businessName: b.name,
    tenant: tenantBase(b.type, b.slug),
    timezone: b.timezone,
    currency: b.currency,
    role: data.context.role,
    noun: b.type === 'gym' ? 'Members' : b.type === 'clinic' ? 'Patients' : 'Customers',
  };
}
