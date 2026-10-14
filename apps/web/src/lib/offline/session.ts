import {
  STORAGE_KEYS,
  browserStorage,
  buildOfflineSession,
  canReadOffline,
  persistOfflineSession,
  persistShell,
  readOfflineSession,
  readShell,
  readStored,
  type BusinessContext,
  type BusinessSummary,
  type OfflineBusiness,
  type OfflineSession,
  type SavedShell,
} from '@ocopus/client-core';
import type { UiCapabilitySet } from '@ocopus/domain/browser';
import { browser } from '$app/environment';
import { IS_SPA } from '$lib/platform';
import { openBusinessOffline, readCache } from '$lib/local/store';

/**
 * Cold offline read for the app builds (READ-08, read-layer-brief §6.3).
 *
 * Online, the protected and tenant layouts remember who is signed in and the
 * business shell they opened (`rememberOfflineSession`, `rememberShell`).
 * With no network, the same layouts ask `offlineSession` / `offlineShell`:
 * the saved identity is accepted only for the device's last signed-in user,
 * inside its `offlineReadUntil` window (the server's session expiry, at most
 * 72 h), and only for a business in its list. Nothing here authenticates
 * anyone or unlocks a write; the SSR web never takes this path (§6.2).
 */

/** Only the app builds have a cold offline start; the SSR web keeps `offline.html`. */
export const offlineReadSupported = (): boolean => IS_SPA && browser;

function lastUser(): string | null {
  return readStored<string>(browserStorage(), STORAGE_KEYS.lastUser) ?? null;
}

/** Online: remember who is signed in here, for an offline start (§6.3). */
export async function rememberOfflineSession(input: {
  userId: string;
  displayName: string;
  sessionExpiresAt: string | null;
  businesses: readonly BusinessSummary[] | null;
  current: BusinessContext;
}): Promise<void> {
  const cache = readCache;
  if (!offlineReadSupported() || !cache?.enabled || cache.isOffline) return;
  const known = new Map<string, OfflineBusiness>();
  // The previous list keeps businesses this load couldn't list (a failed switcher read).
  const previous = await readOfflineSession(cache).catch(() => null);
  if (previous?.userId === input.userId) for (const b of previous.businesses) known.set(b.id, b);
  for (const b of input.businesses ?? []) {
    if (b.status !== 'active' || !b.role) continue;
    known.set(b.id, { id: b.id, slug: b.slug, type: b.type, name: b.name, role: b.role });
  }
  const c = input.current.business;
  known.set(c.id, { id: c.id, slug: c.slug, type: c.type, name: c.name, role: input.current.role });
  const session = buildOfflineSession({
    userId: input.userId,
    displayName: input.displayName,
    businesses: [...known.values()],
    sessionExpiresAt: input.sessionExpiresAt,
    now: cache.now(),
    skewMs: cache.now() - Date.now(),
  });
  await persistOfflineSession(cache, session).catch(() => false);
}

/** Online: save the business shell (after the layout's reconcile opened the gate). */
export async function rememberShell(
  businessId: string,
  context: BusinessContext,
  capabilities: UiCapabilitySet,
): Promise<void> {
  const cache = readCache;
  if (!offlineReadSupported() || !cache?.enabled || cache.isOffline) return;
  await persistShell(cache, businessId, { context, capabilities }).catch(() => false);
}

/** The person this device may show saved data for with no network, or null. */
export async function offlineSession(): Promise<OfflineSession | null> {
  const cache = readCache;
  if (!offlineReadSupported() || !cache) return null;
  const user = lastUser();
  if (!user) return null;
  await cache.setUser(user, { offline: true });
  const session = await readOfflineSession(cache).catch(() => null);
  const gate = canReadOffline(session, { lastUser: user, now: Date.now() });
  return gate.ok ? session : null;
}

/** A business shell saved on this device, when the gate allows it. */
export async function offlineShell(
  session: OfflineSession,
  slug: string,
): Promise<(SavedShell & { business: OfflineBusiness }) | null> {
  const cache = readCache;
  if (!cache) return null;
  const gate = canReadOffline(session, { lastUser: lastUser(), now: Date.now(), slug });
  if (!gate.ok || !gate.business) return null;
  if (!(await openBusinessOffline(session.userId, gate.business.id))) return null;
  const shell = await readShell(cache, gate.business.id);
  // The saved context must be the business the gate named, in the same role.
  if (!shell || shell.context.business.slug !== slug || shell.context.role !== gate.business.role) {
    return null;
  }
  return { ...shell, business: gate.business };
}
