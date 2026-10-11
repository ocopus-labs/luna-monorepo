import type { BusinessContext } from '@ocopus/client-core';
import { businessRoute, can, type RouteRef } from '@ocopus/domain';
import { capabilityContext } from '$lib/nav/tenant-nav';
import { denialReason } from './plan-gate';
import type { CampaignsAccess } from '$lib/campaigns/access';

/**
 * Campaigns capabilities (customers-brief §3), from the generated capability
 * map on the server so the manifest never reaches the browser. Every flag is
 * the API's own guard (`@BusinessRoles` M+, `@RequireBusinessFeature('campaigns')`,
 * grace).
 */
export function campaignsAccess(context: BusinessContext): CampaignsAccess {
  const ctx = capabilityContext(context);
  const check = (route: RouteRef) => can(ctx, { route, write: route.method !== 'GET' });
  const read = check(businessRoute('campaigns'));
  const create = check(businessRoute('campaigns', 'POST'));
  return {
    read: read.allowed,
    reason: denialReason(context, read),
    graceReadOnly: read.allowed && !create.allowed && create.reason === 'grace_readonly',
    create: create.allowed,
    send: check(businessRoute('campaigns/:id/send', 'POST')).allowed,
    segments: check(businessRoute('customers/segments')).allowed,
    createSegment: check(businessRoute('customers/segments', 'POST')).allowed,
    settings: check(businessRoute('campaigns/settings')).allowed,
    editSettings: check(businessRoute('campaigns/settings', 'PUT')).allowed,
    canEnableFeature: can(ctx, { route: businessRoute('features/enable', 'POST') }).allowed,
    loyalty: context.business.enabledFeatures.includes('loyalty'),
  };
}
