/**
 * `@ocopus/capacitor-store` (OFF-01 / READ-09, read-layer-brief §4.7,
 * native-apps-brief §4.4): our own first-party local store for the Android
 * staff app (the briefs' D18 principle: a small own plugin over a community
 * one). `@capacitor-community/sqlite` supports SQLCipher but exposes a
 * generic `execute(sql)`, which would turn any XSS into arbitrary SQL; this
 * plugin has none.
 *
 * - SQLCipher (`net.zetetic:sqlcipher-android`) in the app's private files;
 *   the 256-bit database key is random, wrapped by an AES-GCM key inside the
 *   Android Keystore and kept only as ciphertext in app-private preferences
 *   (backup is off for the app). A lost Keystore key (restore onto another
 *   device) sets the database aside (renamed, never deleted): the read cache is disposable, and the
 *   offline outbox in it (v2, OFF-03b) can't be read without that key anyway
 *   (the server shows the device's `seq` gap).
 * - v2 of the allow-list adds the outbox tables (`outbox`, `device_seq`,
 *   `orders_local`, `local_refs`); migrations are append-only by
 *   `PRAGMA user_version`, so an upgrade keeps the cached rows. A capture is
 *   one `batch` (one SQLite transaction).
 * - Only the named statements in client-core's `local-store/statements.json`
 *   run (a copy ships in this plugin's assets; a test keeps them identical).
 *   Unknown ids, a wrong parameter count or type reject with `STORE_BAD_CALL`.
 *
 * - NAT-12: the JS replayer and a WorkManager job (`OutboxDrainWorker`)
 *   share this store and one native lock (`drainLock`), so the outbox keeps
 *   draining after the app is backgrounded or killed, and a command is
 *   never in flight twice.
 *
 * Errors reject with a `code`: `STORE_BAD_CALL`, `STORE_UNAVAILABLE`,
 * `STORE_FULL`, `STORE_FAILED`, `STORE_UNSYNCED`.
 */

/** A parameter or column value: blobs travel as base64. */
export type StoreValue = string | number | null;

export interface StoreStep {
  id: string;
  params: StoreValue[];
}

export interface OcopusStorePlugin {
  /** Open (create, key, migrate) the database. Idempotent. */
  open(): Promise<void>;
  /** One allow-listed statement; rows are positional arrays. */
  run(options: StoreStep): Promise<{ rows: StoreValue[][] }>;
  /** Several allow-listed statements in one transaction. */
  batch(options: { steps: StoreStep[] }): Promise<void>;
  close(): Promise<void>;
  /**
   * Delete the database file and its key (remote wipe, a broken store).
   * OFF-04: refused with `STORE_UNSYNCED` while offline commands are unsent,
   * unless `discardUnsynced` (a manager chose to lose them).
   */
  wipe(options?: { discardUnsynced?: boolean }): Promise<void>;

  // ── NAT-12: one replayer, background drain (offline-write-brief §11) ──

  /**
   * Take the drain lock for one JS replayer pass (a lease of `ttlMs`,
   * default 2 min, clamped to 5 s–10 min). `acquired: false` while the
   * background drain worker is sending. `owner` is any id but `worker`.
   */
  drainLock(options: { owner: string; ttlMs?: number }): Promise<{ acquired: boolean }>;
  /** Release it (a no-op unless `owner` still holds it). */
  drainUnlock(options: { owner: string }): Promise<void>;
  /**
   * Tell the background drain whose outbox this is. It sends only to the API
   * origin pinned in the APK (`plugins.OcopusStore.apiBase`, written at
   * `cap sync` from the SPA's `PUBLIC_API_BASE`); `apiBase`, when given, must
   * equal it (`STORE_BAD_CALL` otherwise; `STORE_UNAVAILABLE` when the build
   * pins none). The token and device key stay native
   * (`@ocopus/capacitor-device`). After this, leaving the app or a capture
   * schedules a network-constrained WorkManager job that sends what the
   * WebView didn't.
   */
  configureBackgroundDrain(options: {
    apiBase?: string;
    businessId: string;
    deviceId: string;
  }): Promise<void>;
  /** Forget the config and the report and cancel a scheduled drain. A wipe does this too. */
  clearBackgroundDrain(): Promise<void>;
  /** Schedule a drain now (it waits for a network); a no-op with nothing to send. */
  scheduleBackgroundDrain(options?: { delayMs?: number }): Promise<void>;
  /**
   * What background drains did for the configured business and device
   * since the app last asked, then reset: the app rebuilds the local
   * projection of `orderIds`. Null when none ran.
   */
  takeBackgroundDrainReport(): Promise<{ report: BackgroundDrainReport | null }>;
}

export interface BackgroundDrainReport {
  lastRunAt: number;
  outcome:
    'drained' | 'retry' | 'busy' | 'unauthorized' | 'revoked' | 'client_too_old' | 'hub_holds';
  synced: number;
  rejected: number;
  orderIds: string[];
}
