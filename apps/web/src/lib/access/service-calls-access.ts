import { uiCapabilities, type UiCapabilitySet } from '@ocopus/domain/browser';
import type { ServiceCallsAccess } from '$lib/service-calls/state.svelte';

/**
 * Who hears guest calls from the table QR (restroiq-gaps-brief §2, D-WC-3),
 * read from the caller's evaluated capability set (`serviceCalls.*`, the
 * routes' roles on the `qr-ordering` feature). STAFF and up see and answer
 * them; MANAGER+ also mute a table and mark a prank; an ACCOUNTANT gets
 * nothing. Null when the caller can't read them.
 */
export function serviceCallsAccess(set: UiCapabilitySet): ServiceCallsAccess | null {
  const caps = uiCapabilities(set);
  if (!caps.allowed('serviceCalls.read')) return null;
  return {
    act: caps.allowed('serviceCalls.acknowledge'),
    manage: caps.allowed('serviceCalls.spam') && caps.allowed('serviceCalls.mute'),
  };
}
