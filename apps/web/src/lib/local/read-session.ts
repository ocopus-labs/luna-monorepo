import {
  adoptPersisted,
  isPersistablePolicy,
  namespaceActionForError,
  readPolicyOf,
  resetReadFreshness,
} from '@ocopus/client-core';
import type { QueryClient } from '@tanstack/svelte-query';
import { browser } from '$app/environment';
import { readCache, wipeBusinessLocal } from './store';
import { forgetImageRefs } from '$lib/pwa/offline-images';

/**
 * The read cache's session wiring (read-layer-brief §4.4, §5.6, §9.2): who
 * the cache belongs to, persistence off for support sessions and the admin
 * console, the 403 wipe, other tabs' notices, and the one-time
 * `navigator.storage.persist()` request.
 */

/** The signed-in staff user (the `(protected)` layout). */
export function bindReadSession(
  userId: string,
  opts: { impersonated: boolean; superAdmin: boolean; offline?: boolean },
): void {
  if (!readCache) return;
  // Impersonation and the platform console never persist anything (§4.4).
  if (opts.impersonated || opts.superAdmin) readCache.disable();
  // A cold offline start (READ-08) reads only, and never lifts a 401 lock.
  void readCache.setUser(userId, { offline: opts.offline === true });
}

let watching: QueryClient | null = null;

/**
 * Watch the query cache for a 403 or a blocked business on a class-A read
 * (§9.2): that business's namespace is wiped and its rooms released by the
 * shell. A 401 is handled by the staff client (lock, then sign-in). Other
 * tabs' notices are applied here too. Idempotent per client.
 */
export function watchReadCache(queryClient: QueryClient): void {
  if (!browser || !readCache || watching === queryClient) return;
  watching = queryClient;
  const cache = readCache;

  queryClient.getQueryCache().subscribe((event) => {
    if (event.type !== 'updated' || event.action.type !== 'error') return;
    const key = event.query.queryKey;
    if (key[0] !== 'biz' || typeof key[1] !== 'string') return;
    const action = namespaceActionForError(event.action.error);
    // Class A, and (OFF-04b) the owner figures a manager's device keeps.
    if (action !== 'wipe' || !isPersistablePolicy(readPolicyOf(key))) return;
    const userId = cache.currentUser;
    if (!userId) return;
    void wipeBusinessLocal(userId, key[1], true);
    forgetImageRefs(userId, key[1]);
  });

  cache.onNotice((notice) => {
    if (notice.type === 'signout') {
      // Another tab signed out: nothing of this user may stay on screen.
      window.location.assign('/login');
      return;
    }
    if (notice.type === 'wipe') {
      const sel = notice.selector;
      if ('all' in sel) {
        void queryClient.removeQueries({ queryKey: ['biz'] });
        resetReadFreshness();
      } else if (sel.businessId) {
        void queryClient.removeQueries({ queryKey: ['biz', sel.businessId] });
        resetReadFreshness(sel.businessId);
      }
      return;
    }
    void adoptPersisted(cache, queryClient, notice.businessId, notice.key);
  });

  // §4.6: ask once to keep this origin's data under storage pressure, after
  // the first class-A write, and only where it is meaningful (an installed
  // app; the native stores answer true). Firefox would prompt in a tab.
  let asked = false;
  cache.onWrite(() => {
    if (asked) return;
    asked = true;
    const installed =
      typeof matchMedia === 'function' && matchMedia('(display-mode: standalone)').matches;
    if (installed || cache.store.durable) void cache.store.requestPersistence();
  });
}
