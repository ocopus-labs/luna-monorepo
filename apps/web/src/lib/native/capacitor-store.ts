import { OcopusStore } from '@ocopus/capacitor-store';
import type { NativeStoreBridge } from '@ocopus/client-core';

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
