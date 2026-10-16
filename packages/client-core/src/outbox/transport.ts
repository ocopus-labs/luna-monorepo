import { isHubHeldAnswer } from '@ocopus/domain/browser';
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

/**
 * What the apps' native hub link offers (LAN-01): hand a batch to the outlet
 * hub, get the cloud's answer back. `null` when there is no connected hub for
 * that business (no hub designated, this device is the hub, a browser).
 */
export interface HubSender {
  sender(businessId: string): ((body: string) => Promise<{ status: number; body: string }>) | null;
}

/**
 * Checks the cloud's signed receipt on a hub's answer (`verifySyncReceipt`
 * from @ocopus/domain with the device's trusted grant keys and the hub's id).
 */
export type HubReceiptCheck = (
  businessId: string,
  answer: unknown,
  commandIds: readonly string[],
) => Promise<boolean>;

function commandIdsOf(body: string): string[] | null {
  try {
    const parsed = JSON.parse(body) as { commands?: Array<{ id?: unknown }> };
    const ids = (parsed.commands ?? []).map((c) => c?.id);
    return ids.every((id): id is string => typeof id === 'string') ? ids : null;
  } catch {
    return null;
  }
}

/**
 * Through the outlet hub first, else directly (offline-write-brief §10.4).
 *
 * LAN-02: while the hub is authority it answers 202 with every command
 * `held` (`isHubHeldAnswer`); that answer is passed to the replayer as is
 * (it marks the commands held, never synced).
 *
 * The hub forwards the stored bytes to the cloud at once inside a `via`
 * envelope and answers with the cloud's own answer, which the replayer reads
 * exactly as a direct one, but only once `checkReceipt` confirms the cloud
 * signed it for every command sent: the pinned key proves the hub is the
 * designated one, not that it really forwarded the batch. Anything else (no
 * hub, no or a bad receipt, the hub can't reach the cloud or was refused, a
 * LAN error) falls back to the direct call with the same bytes: the server
 * dedupes by command id, so a batch that reached the cloud through the hub
 * and is sent again directly applies once.
 */
export function createHubFirstTransport(
  hub: HubSender,
  direct: SyncTransport,
  checkReceipt: HubReceiptCheck,
): SyncTransport {
  return {
    async send(businessId, body): Promise<SyncHttpResponse> {
      const send = hub.sender(businessId);
      const ids = send ? commandIdsOf(body) : null;
      if (send && ids?.length) {
        try {
          const res = await send(body);
          if (res.status === 200) {
            const answer = JSON.parse(res.body) as unknown;
            if (await checkReceipt(businessId, answer, ids)) return { status: 200, body: answer };
          }
          // LAN-02: the hub is authority and holds the batch (no cloud
          // receipt: the cloud hasn't seen it). The replayer keeps every
          // command and marks it held; it still reaches the cloud later.
          if (res.status === 202) {
            const answer = JSON.parse(res.body) as unknown;
            if (isHubHeldAnswer(answer, ids)) return { status: 202, body: answer };
          }
        } catch {
          // The LAN path failed: the direct call below.
        }
      }
      return direct.send(businessId, body);
    },
  };
}
