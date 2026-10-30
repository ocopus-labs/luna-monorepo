import type { CapabilityReason } from '@ocopus/domain/browser';
import type { PageTab } from '@ocopus/ui';
import { m } from '@ocopus/i18n/messages';
import { tenantBase } from '$lib/tenant/paths';

/**
 * Campaigns and segments (customers-brief §3, §5.6-5.7) as plain flags from
 * `$lib/access/campaigns-access` (the capability map stays on the server).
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

/** The Campaigns area's pages (one route each). */
export type CampaignsSection = 'campaigns' | 'segments' | 'settings';

/**
 * The route tabs of the Campaigns area (UI-4e: in the shared `PageHeader`'s
 * `tabs` slot): Campaigns, Segments, Email settings, as the role allows.
 * None while the area is closed or only one would show.
 */
export function campaignsTabs(
  page: CampaignsPage,
  access: CampaignsAccess,
  current: CampaignsSection,
): PageTab[] {
  if (!access.read) return [];
  const tabs = [
    {
      id: 'campaigns' as const,
      href: `${page.tenant}/campaigns`,
      label: m.campaigns_title(),
      show: access.read,
    },
    {
      id: 'segments' as const,
      href: `${page.tenant}/campaigns/segments`,
      label: m.campaigns_tab_segments(),
      show: access.segments,
    },
    {
      id: 'settings' as const,
      href: `${page.tenant}/campaigns/settings`,
      label: m.mkt_u4_campaigns_tab_settings(),
      show: access.settings,
    },
  ]
    .filter((t) => t.show || t.id === current)
    .map((t) => ({ href: t.href, label: t.label, current: t.id === current }));
  return tabs.length > 1 ? tabs : [];
}
