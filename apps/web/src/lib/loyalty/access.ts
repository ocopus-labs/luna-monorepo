import type { CapabilityReason } from '@ocopus/domain/browser';
import { tenantBase } from '$lib/tenant/paths';
import { m } from '@ocopus/i18n/messages';

/**
 * Loyalty (customers-brief §3, §5.4) as plain flags computed on the server
 * from the capability map. Managers write tiers and promotions; STAFF and
 * the accountant read them; the overview's figures are for managers and the
 * accountant (top members managers only). The `loyalty` feature gates it all.
 */
export interface LoyaltyAccess {
  /** Off when the `loyalty` feature is off (every route says feature_disabled). */
  readonly featureOn: boolean;
  /** The plan doesn't include loyalty (Growth and up): say so, not "turn it on". */
  readonly planLocked: boolean;
  /** The overview (figures, weekly bars, members by tier). */
  readonly overview: boolean;
  readonly overviewReason: CapabilityReason | null;
  /** Top members by lifetime points (M+; absent for the accountant). */
  readonly topMembers: boolean;
  readonly tiers: boolean;
  readonly tiersReason: CapabilityReason | null;
  readonly editTiers: boolean;
  readonly promotions: boolean;
  readonly promotionsReason: CapabilityReason | null;
  readonly managePromotions: boolean;
  /** Settings → Loyalty (the programme rules). */
  readonly settings: boolean;
  /** Settings → Features, where an owner turns loyalty on. */
  readonly canEnableFeature: boolean;
  readonly graceReadOnly: boolean;
}

/** The profile's Loyalty section (customers-brief §5.2). */
export interface CustomerLoyaltyAccess {
  readonly read: boolean;
  readonly adjust: boolean;
  readonly generateReferral: boolean;
}

export interface LoyaltyPage {
  readonly businessId: string;
  readonly businessName: string;
  readonly tenant: string;
  readonly timezone: string;
  readonly currency: string;
  readonly role: string;
  /** Vertical label for "customers" (Members for a gym, Patients for a clinic). */
  readonly noun: string;
}

export function loyaltyPage(data: {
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
}): LoyaltyPage | null {
  if (data.outcome !== 'ok' || !data.context) return null;
  const b = data.context.business;
  return {
    businessId: b.id,
    businessName: b.name,
    tenant: tenantBase(b.type, b.slug),
    timezone: b.timezone,
    currency: b.currency,
    role: data.context.role,
    noun:
      b.type === 'gym'
        ? m.loyalty_noun_members()
        : b.type === 'clinic'
          ? m.loyalty_noun_patients()
          : m.loyalty_noun_customers(),
  };
}
