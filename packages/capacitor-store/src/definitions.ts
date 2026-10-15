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
 *   device) drops the database: the read cache is disposable, and the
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
 * Errors reject with a `code`: `STORE_BAD_CALL`, `STORE_UNAVAILABLE`,
 * `STORE_FULL`, `STORE_FAILED`.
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
}
