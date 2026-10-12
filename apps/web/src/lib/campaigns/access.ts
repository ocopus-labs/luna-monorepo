import type { CapabilityReason } from '@ocopus/domain/browser';
import { tenantBase } from '$lib/tenant/paths';

/**
 * Campaigns and segments (customers-brief §3, §5.6-5.7) as plain flags from
 * `$lib/server/campaigns-access` (the capability map stays on the server).
 * MANAGER+ only, behind the opt-in `campaigns` feature (D17).
 */
export interface CampaignsAccess {
  /** The feature is on and the caller may manage campaigns. */
  readonly read: boolean;
  readonly reason: CapabilityReason | null;
  readonly graceReadOnly: boolean;
  readonly create: boolean;
  readonly send: boolean;
  readonly segments: boolean;
  readonly createSegment: boolean;
  readonly settings: boolean;
  readonly editSettings: boolean;
  /** May switch the feature on (owners, Settings → Features). */
  readonly canEnableFeature: boolean;
  /** Loyalty is on, so segments may select by tier. */
  readonly loyalty: boolean;
}

export interface CampaignsPage {
  readonly businessId: string;
  readonly businessName: string;
  readonly tenant: string;
  readonly timezone: string;
  readonly currency: string;
}

export function campaignsPage(data: {
  outcome: string;
  context?: {
    business: {
      id: string;
      name: string;
      type: string;
      slug: string;
      timezone: string;
      currency: string;
    };
  };
}): CampaignsPage | null {
  if (data.outcome !== 'ok' || !data.context) return null;
  const b = data.context.business;
  return {
    businessId: b.id,
    businessName: b.name,
    tenant: tenantBase(b.type, b.slug),
    timezone: b.timezone,
    currency: b.currency,
  };
}
