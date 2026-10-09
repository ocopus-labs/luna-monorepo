import type { CapabilityReason } from '@ocopus/domain';
import { tenantBase } from '$lib/tenant/paths';

/** Payments (finance-brief §3, §5.1), as plain flags from `$lib/server/finance-access`. */
export interface PaymentsAccess {
  /** The full page: summary, method mix, every payment (MANAGER+, ACCOUNTANT). */
  readonly full: boolean;
  /** The STAFF own-shift view (D12): their payments since clock-in, no figures. */
  readonly ownShift: boolean;
  readonly reason: CapabilityReason | null;
  readonly exportCsv: boolean;
  readonly refund: boolean;
}

/** The cash drawer (finance-brief §3, §5.2). */
export interface DrawerAccess {
  readonly read: boolean;
  readonly reason: CapabilityReason | null;
  readonly open: boolean;
  readonly close: boolean;
  /** History and session detail (MANAGER+). */
  readonly history: boolean;
  /** D7: the expected amount is hidden until the confirm step. */
  readonly blindCount: boolean;
}

/** Expenses (finance-brief §3, §5.3), as plain flags from `$lib/server/finance-access`. */
export interface ExpensesAccess {
  readonly read: boolean;
  /** Why `read` is false (`feature_disabled` renders the feature-off state). */
  readonly reason: CapabilityReason | null;
  /** The feature is in its grace period: reads stay, writes are disabled. */
  readonly graceReadOnly: boolean;
  readonly create: boolean;
  readonly edit: boolean;
  readonly approve: boolean;
  /** The approval queue (MANAGER+). */
  readonly queue: boolean;
  readonly markPaid: boolean;
  readonly remove: boolean;
  readonly stopRepeat: boolean;
  /** Add and edit categories (MANAGER+). */
  readonly categories: boolean;
  readonly deleteCategory: boolean;
  readonly exportCsv: boolean;
  readonly canEnableFeature: boolean;
}

export interface FinancePage {
  readonly businessId: string;
  readonly businessName: string;
  readonly tenant: string;
  readonly timezone: string;
  readonly currency: string;
  readonly userId: string;
  readonly role: string;
}

export function financePage(data: {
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
  user?: { id: string };
}): FinancePage | null {
  if (data.outcome !== 'ok' || !data.context || !data.user) return null;
  const b = data.context.business;
  return {
    businessId: b.id,
    businessName: b.name,
    tenant: tenantBase(b.type, b.slug),
    timezone: b.timezone,
    currency: b.currency,
    userId: data.user.id,
    role: data.context.role,
  };
}
