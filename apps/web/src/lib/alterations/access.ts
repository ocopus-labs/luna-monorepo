import type { CapabilityReason } from '@ocopus/domain/browser';
import { tenantBase } from '$lib/tenant/paths';

/** RX-49: what the caller may do with alteration tickets, as plain flags. */
export interface AlterationsAccess {
  readonly read: boolean;
  /** Why `read` is false (`feature_disabled` renders the feature-off state). */
  readonly reason: CapabilityReason | null;
  readonly create: boolean;
  readonly update: boolean;
  readonly move: boolean;
  readonly collect: boolean;
  /** MANAGER+. */
  readonly cancel: boolean;
  readonly canEnableFeature: boolean;
}

export interface AlterationsPage {
  readonly businessId: string;
  readonly businessName: string;
  readonly tenant: string;
  readonly timezone: string;
  readonly currency: string;
  readonly role: string;
}

/** The tenant facts the alterations screens need, or null while the layout renders an outcome. */
export function alterationsPage(data: {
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
}): AlterationsPage | null {
  if (data.outcome !== 'ok' || !data.context) return null;
  const b = data.context.business;
  return {
    businessId: b.id,
    businessName: b.name,
    tenant: tenantBase(b.type, b.slug),
    timezone: b.timezone,
    currency: b.currency,
    role: data.context.role,
  };
}
