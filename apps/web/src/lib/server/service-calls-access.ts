import type { BusinessContext } from '@ocopus/client-core';
import { businessRoute, can } from '@ocopus/domain';
import { capabilityContext } from '$lib/nav/tenant-nav';
import type { ServiceCallsAccess } from '$lib/service-calls/state.svelte';

/**
 * Who hears guest calls from the table QR (restroiq-gaps-brief §2, D-WC-3):
 * the routes' roles over the capability map, on the `qr-ordering` feature.
 * STAFF and up see and answer them; MANAGER+ also mute a table and mark a
 * prank; an ACCOUNTANT gets nothing. Null when the caller can't read them.
 */
export function serviceCallsAccess(context: BusinessContext): ServiceCallsAccess | null {
  const ctx = capabilityContext(context);
  const F = ['qr-ordering'];
  const read = can(ctx, { route: businessRoute('service-requests'), features: F }).allowed;
  if (!read) return null;
  const write = (rest: string) =>
    can(ctx, { route: businessRoute(rest, 'POST'), features: F, write: true }).allowed;
  return {
    act: write('service-requests/:requestId/acknowledge'),
    manage: write('service-requests/:requestId/spam') && write('tables/:tableId/calls/mute'),
  };
}
