import type { BusinessContext } from '@ocopus/client-core';
import { uiCapabilities, type UiCapabilitySet } from '@ocopus/domain/browser';
import type { CampaignsAccess } from '$lib/campaigns/access';

/**
 * Campaigns capabilities (customers-brief §3), read from the caller's
 * evaluated capability set (`campaigns.*`). Every flag is the API's own
 * guard (`@BusinessRoles` M+, `@RequireBusinessFeature('campaigns')`,
 * grace); the page's reason names the plan when the tier can't grant
 * campaigns (explainPlan).
 */
export function campaignsAccess(context: BusinessContext, set: UiCapabilitySet): CampaignsAccess {
  const caps = uiCapabilities(set);
  const allowed = caps.allowed;
  const read = caps.result('campaigns.list');
  const create = caps.result('campaigns.create');
  return {
    read: read.allowed,
    reason: caps.reason('campaigns.list'),
    graceReadOnly: read.allowed && !create.allowed && create.reason === 'grace_readonly',
    create: create.allowed,
    send: allowed('campaigns.send'),
    segments: allowed('campaigns.segments'),
    createSegment: allowed('campaigns.segments.create'),
    settings: allowed('campaigns.settings'),
    editSettings: allowed('campaigns.settings.edit'),
    canEnableFeature: allowed('business.features.enable'),
    loyalty: context.business.enabledFeatures.includes('loyalty'),
  };
}
