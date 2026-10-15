import type { PolicyClient } from '../http/clients';
import type { SyncHttpResponse, SyncTransport } from './replayer';

/**
 * `POST /api/v1/business/:businessId/sync/commands` over the staff client
 * (the device-bound bearer transport in the apps, which also adds the device
 * request signature). The body is the replayer's pre-built JSON string, sent
 * as is: `bodySerializer` returns it untouched, so the stored canonical bytes
 * are what the server receives.
 */
export function createSyncTransport(client: PolicyClient): SyncTransport {
  return {
    async send(businessId, body): Promise<SyncHttpResponse> {
      const res = await client.api.POST('/api/v1/business/{businessId}/sync/commands', {
        params: { path: { businessId } },
        // Typed as the DTO for the client; the serializer below sends `body`.
        body: { commands: [] },
        bodySerializer: () => body,
        headers: { 'content-type': 'application/json' },
      });
      return { status: res.response.status, body: res.data ?? res.error ?? null };
    },
  };
}
