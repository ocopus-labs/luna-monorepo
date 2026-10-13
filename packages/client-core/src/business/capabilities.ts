import { unwrap, type Schema } from '@ocopus/contract';
import type { CapabilityReason, UiCapabilityId, UiCapabilitySet } from '@ocopus/domain/browser';
import type { PolicyClient } from '../http/clients';

/**
 * The caller's evaluated UI capability set in one business (TAURI-01,
 * BE-TAURI-01): `GET /business/:businessId/capabilities`. Every client reads
 * this instead of evaluating the capability manifest, which never ships to
 * a client; `uiCapabilities(set)` from `@ocopus/domain` answers questions
 * about it.
 *
 * Per user and business, `Cache-Control: private, no-store`: never put it in
 * a shared or service-worker cache. A native client may keep it in its own
 * store scoped to user + business and revalidate with its `version` (ETag).
 */

export type UiCapabilitiesResponse = Schema<'UiCapabilitiesResponseDto'>;

/** The wire body as the typed set (ids and reasons are the domain's unions). */
export function parseUiCapabilities(raw: UiCapabilitiesResponse): UiCapabilitySet {
  return {
    version: raw.version,
    role: raw.role,
    tier: raw.tier,
    grace: raw.grace,
    allowed: raw.allowed as UiCapabilityId[],
    denied: raw.denied as Partial<Record<UiCapabilityId, CapabilityReason>>,
  };
}

export async function fetchUiCapabilities(
  client: PolicyClient,
  businessId: string,
): Promise<UiCapabilitySet> {
  const raw = await unwrap(
    client.api.GET('/api/v1/business/{businessId}/capabilities', {
      params: { path: { businessId } },
    }),
  );
  return parseUiCapabilities(raw);
}
