import { unwrap, type Schema } from '@ocopus/contract';
import type { PolicyClient } from '../http/clients';

/**
 * `GET /business/:businessId/sync-state` (BE-READ-01, read-layer-brief §5.2):
 * per-family versions, so a device back from a blip refetches only what
 * moved. The reconcile loop that uses it (jitter, priorities) is READ-04;
 * this is the read and the pure diff.
 */
export type SyncState = Schema<'SyncStateResponseDto'>;

export const syncStateKeys = {
  state: (businessId: string) => ['biz', businessId, 'sync-state'] as const,
};

export interface TimedSyncState {
  readonly state: SyncState;
  /** Estimated `server − device` clock offset in ms (§5.4). */
  readonly skewMs: number;
}

/** Fetch the versions and estimate the clock skew from the round trip. */
export async function fetchSyncState(
  client: PolicyClient,
  businessId: string,
  now: () => number = Date.now,
): Promise<TimedSyncState> {
  const sentAt = now();
  const state = await unwrap(
    client.api.GET('/api/v1/business/{businessId}/sync-state', {
      params: { path: { businessId } },
    }),
  );
  return { state, skewMs: clockSkewMs(state.serverTime, sentAt, now()) };
}

/**
 * `serverTime − midpoint(send, receive)`; 0 when the server time doesn't
 * parse. Positive = the device clock is behind.
 */
export function clockSkewMs(serverTime: string, sentAt: number, receivedAt: number): number {
  const server = Date.parse(serverTime);
  if (!Number.isFinite(server)) return 0;
  return Math.round(server - (sentAt + receivedAt) / 2);
}

/** What moved between two sync states (`prev` null = first look: everything). */
export interface SyncStateDiff {
  readonly menu: boolean;
  /** Settings sections whose version moved. */
  readonly settings: readonly string[];
  /** Floor areas added, removed or re-versioned. */
  readonly floorAreas: readonly string[];
  readonly stations: boolean;
  /** The caller's capability set changed: the business namespace is wiped (§9.2). */
  readonly capabilities: boolean;
}

export function diffSyncState(prev: SyncState | null, next: SyncState): SyncStateDiff {
  if (!prev) {
    return {
      menu: true,
      settings: Object.keys(next.settings),
      floorAreas: Object.keys(next.floor.areas),
      stations: true,
      capabilities: true,
    };
  }
  const changedKeys = (a: Record<string, number>, b: Record<string, number>) =>
    [...new Set([...Object.keys(a), ...Object.keys(b)])].filter((k) => a[k] !== b[k]).sort();
  return {
    menu: prev.menu.revision !== next.menu.revision,
    settings: changedKeys(prev.settings, next.settings),
    floorAreas: changedKeys(prev.floor.areas, next.floor.areas),
    stations: prev.stations.version !== next.stations.version,
    capabilities: prev.capabilities.hash !== next.capabilities.hash,
  };
}
