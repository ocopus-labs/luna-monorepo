import type { BusinessContext } from '@ocopus/client-core';
import type { CapabilityReason, DineInCapabilities } from '@ocopus/domain/browser';
import { tenantBase } from '$lib/tenant/paths';

/** What the caller may do in Tables (PRD 05 §2), from `$lib/access/tables-access`, as plain flags. */
export interface TablesAccess {
  readonly read: boolean;
  readonly reason: CapabilityReason | null;
  readonly role: string;
  /** Feature grace: writes visible but disabled, with the billing link. */
  readonly graceReadOnly: boolean;
  readonly features: DineInCapabilities;
  /** Add / edit tables (MANAGER+). */
  readonly manage: boolean;
  /** Drag tables on the floor plan (MANAGER+). */
  readonly editLayout: boolean;
  /** Delete a table (owners). */
  readonly remove: boolean;
  readonly setStatus: boolean;
  readonly endSession: boolean;
  /**
   * QA P1-4: end a session while a bill on the table is unpaid (MANAGER+;
   * the server refuses STAFF and asks a manager to confirm).
   */
  readonly endSessionUnpaid: boolean;
  readonly maintenance: boolean;
  readonly startOrder: boolean;
  readonly takePayment: boolean;
  readonly transfer: boolean;
  readonly maskNames: boolean;
  readonly qrView: boolean;
  readonly qrManage: boolean;
  readonly qrRotate: boolean;
  readonly reservations: {
    readonly read: boolean;
    readonly reason: CapabilityReason | null;
    readonly write: boolean;
    readonly remove: boolean;
    /** CX12: turn down an online booking request (STAFF+). */
    readonly reject: boolean;
    /** CX12: reject as spam (MANAGER+; blocks the phone and device here for 30 days). */
    readonly rejectSpam: boolean;
  };
  readonly waitlist: {
    readonly read: boolean;
    readonly reason: CapabilityReason | null;
    readonly write: boolean;
  };
}

export interface TablesPage {
  readonly businessId: string;
  readonly businessName: string;
  /** The business logo (Cloudinary URL), or null. */
  readonly businessLogo?: string | null;
  readonly slug: string;
  /** `/{type}/{slug}` */
  readonly tenant: string;
  readonly currency: string;
  readonly timezone: string;
  readonly access: TablesAccess;
}

export function tablesPage(data: {
  outcome: string;
  context?: BusinessContext;
  tables?: TablesAccess | null;
}): TablesPage | null {
  if (data.outcome !== 'ok' || !data.context || !data.tables) return null;
  const b = data.context.business;
  return {
    businessId: b.id,
    businessName: b.name,
    businessLogo: b.logo ?? null,
    slug: b.slug,
    tenant: tenantBase(b.type, b.slug),
    currency: b.currency,
    timezone: b.timezone,
    access: data.tables,
  };
}
