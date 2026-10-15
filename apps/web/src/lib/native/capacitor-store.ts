import { OcopusStore, type BackgroundDrainReport } from '@ocopus/capacitor-store';
import type { NativeStoreBridge, ReplayerLock } from '@ocopus/client-core';

/**
 * The Android app's local store (OFF-01, read-layer-brief §4.7): SQLCipher
 * with a database key wrapped by the Android Keystore
 * (`@ocopus/capacitor-store`). Loaded with a dynamic `import()` only in the
 * app, so a browser never downloads the plugin. Only allow-listed statement
 * ids cross the bridge; the SQL lives in the plugin.
 *
 * A plain object over the plugin: never hand the Capacitor proxy itself
 * through a promise (awaiting it calls `.then` on the proxy).
 */
export function storeBridge(): NativeStoreBridge {
  return {
    open: () => OcopusStore.open(),
    run: async (id, params) => (await OcopusStore.run({ id, params: [...params] })).rows,
    batch: (steps) =>
      OcopusStore.batch({ steps: steps.map((s) => ({ id: s.id, params: [...s.params] })) }),
    close: () => OcopusStore.close(),
  };
}

/**
 * The native drain lock (NAT-12, offline-write-brief §11): the JS replayer
 * takes it around every pass, the background drain worker around every
 * batch, so a command is never in flight from both. A lease: a page that
 * dies holding it loses it after `ttlMs`.
 */
export function drainLock(ttlMs = 120_000): ReplayerLock {
  const owner = `js:${crypto.randomUUID()}`;
  return {
    acquire: async () => (await OcopusStore.drainLock({ owner, ttlMs })).acquired,
    release: () => OcopusStore.drainUnlock({ owner }),
  };
}

/** Whose outbox the background drain sends, and to which API. */
export function configureBackgroundDrain(options: {
  apiBase: string;
  businessId: string;
  deviceId: string;
}): Promise<void> {
  return OcopusStore.configureBackgroundDrain({ ...options });
}

/** What background drains did since the last call (then reset), or null. */
export async function takeBackgroundDrainReport(): Promise<BackgroundDrainReport | null> {
  return (await OcopusStore.takeBackgroundDrainReport()).report;
}
