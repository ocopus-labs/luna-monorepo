// CH-7: how a table operation replayed from a till is labelled in its audit
// (LAN-02): captured online or offline, and when.
import type { OfflineContext } from 'src/lib/sync/offline-context';

export interface OfflineStamp {
  source: 'online' | 'offline';
  capturedAt: string;
}

/** The audit keys an offline command adds, or nothing for a live request. */
export function offlineStamp(
  offline: OfflineContext | undefined,
): OfflineStamp | undefined {
  if (!offline) return undefined;
  return {
    source: offline.online ? 'online' : 'offline',
    capturedAt: offline.capturedAt.toISOString(),
  };
}
