import {
  businessSignalHandlers,
  createFreshness,
  drainChanges,
  fetchSyncState,
  ordersSocketManager,
  resetReadFreshness,
} from '@ocopus/client-core';
import { useQueryClient, useRoom } from '@ocopus/client-core/svelte';
import { toast } from '@ocopus/ui';
import { browser } from '$app/environment';
import { invalidate } from '$app/navigation';
import { appLock } from '$lib/device/app-lock.svelte';
import { publicEnv } from '$lib/env';
import { readCache, wipeBusinessLocal } from '$lib/local/store';
import { forgetImageRefs } from '$lib/pwa/offline-images';
import { browserStaffClient } from '$lib/session/staff';

/**
 * The tenant shell's hold on the business room (FND-FR-57, -63;
 * read-layer-brief §5): it lives as long as the business is open, so
 * leaving the KDS or the till never drops these signals.
 *
 * - `menu:published` / `catalog:changed` (BE-READ-02): the menu and catalog
 *   queries refetch (coalesced 250 ms), so a price edited on one device
 *   reaches every open till without a reload; the till re-resolves its cart
 *   against the new menu by itself.
 * - `settings:changed` (BE-READ-03): the business context reloads; the till
 *   refetches its tender list when `paymentMethods` moved.
 * - `subscription:plan_changed`: the business context and capability set
 *   reload (nav and access update in place) and the change is announced.
 * - `member:changed` (BE-READ-05, the caller's own room): that business's
 *   saved data is wiped at once; the open business reloads its context.
 * - Freshness (§5.3, §5.7): when the room comes back live (or the browser
 *   comes back online) the device asks `sync-state` after a jitter and
 *   refetches only the families whose versions moved plus the volatile
 *   ones on screen; stable families are checked every 30 min while live,
 *   every 60 s while not, and on focus after 10 min away.
 *
 * The room is the business's own (`business:<id>`, membership checked by
 * the server at join); a payload naming another business is ignored.
 */
/** Where this device's change-feed cursor is kept (business scope, like the data it covers). */
const CHANGES_CURSOR_KEY = 'changes-cursor';
/** The feed keeps 7 days of changes (§5.2); an older cursor is useless anyway. */
const CHANGES_CURSOR_MAX_AGE_MS = 7 * 24 * 3_600_000;

export function useBusinessSignals(
  businessId: () => string | null,
  slug: () => string | null,
): void {
  const queryClient = useQueryClient();
  const reloadContext = () => {
    const s = slug();
    if (s) void invalidate(`app:business-context:${s}`);
  };
  const signals = businessSignalHandlers({
    queryClient,
    businessId,
    onPlanChanged: () => {
      reloadContext();
      toast.info('Plan updated', {
        description: 'Features on this business now follow the new plan.',
      });
    },
    onSettingsChanged: () => reloadContext(),
    // BE-READ-05: the caller's role or access in a business moved. Its saved
    // copy goes now (every tab of this user), not on the next 403; the open
    // business reloads its context (a new role, or the no-access screen).
    onMemberChanged: (changedId) => {
      const userId = readCache?.currentUser;
      if (userId) {
        void wipeBusinessLocal(userId, changedId, true);
        forgetImageRefs(userId, changedId);
      }
      if (changedId === businessId()) reloadContext();
    },
  });

  const room = useRoom(
    () => (browser && businessId() ? ordersSocketManager(publicEnv().PUBLIC_API_BASE ?? '') : null),
    () => {
      const id = businessId();
      return id ? { kind: 'business', id } : null;
    },
    () => signals.handlers,
  );

  const freshness = browser
    ? createFreshness({
        queryClient,
        businessId,
        fetchSyncState: (id) => fetchSyncState(browserStaffClient(), id),
        onSkew: (ms) => {
          readCache?.setSkew(ms);
          // The server's clock re-anchors the device's high-water mark (OFF-02c).
          void appLock.tickClock(Date.now() + ms).catch(() => undefined);
        },
        // OFF-02c: a reconnect catches up through the change feed when this
        // device's cursor is still served (offline-write-brief §5.5).
        changes: {
          read: async (id) =>
            (await readCache?.read<string>(id, CHANGES_CURSOR_KEY))?.value ?? null,
          write: async (id, cursor) => {
            await readCache?.write(id, CHANGES_CURSOR_KEY, cursor, CHANGES_CURSOR_MAX_AGE_MS);
          },
          drain: (id, since) => drainChanges(browserStaffClient(), id, since),
        },
        onSettingsMoved: () => reloadContext(),
        onCapabilitiesMoved: () => reloadContext(),
        hidden: () => document.visibilityState === 'hidden',
      })
    : null;

  // A new business: a fresh baseline (and its own skew estimate).
  let last: string | null = null;
  $effect(() => {
    const id = businessId();
    if (!freshness || id === last) return;
    if (last) resetReadFreshness(last);
    last = id;
    freshness.reset();
    if (id) void freshness.check('boot');
  });

  $effect(() => {
    freshness?.setLive(room.state.connection);
  });

  $effect(() => {
    if (!freshness) return;
    const online = () => freshness.online();
    const visibility = () => freshness.visibility(document.visibilityState === 'visible');
    window.addEventListener('online', online);
    document.addEventListener('visibilitychange', visibility);
    return () => {
      window.removeEventListener('online', online);
      document.removeEventListener('visibilitychange', visibility);
    };
  });

  $effect(() => () => {
    signals.dispose();
    freshness?.dispose();
  });
}
