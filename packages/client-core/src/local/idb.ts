import { openDB, type DBSchema, type IDBPDatabase } from 'idb';
import {
  READ_SCHEMA,
  namespaceKey,
  selectorMatches,
  type NamespaceSelector,
  type StorageAdapter,
  type StoredEntry,
  type Usage,
} from './store';
import type { UserKeyVault } from './cipher';

/** The one IndexedDB database of the local store (read-layer-brief §4.6). */
export const LOCAL_DB_NAME = 'ocopus-local';

interface Row extends StoredEntry {
  readonly ns: string;
  readonly key: string;
}

interface LocalDb extends DBSchema {
  entries: { key: [string, string]; value: Row; indexes: { ns: string } };
  /** Per-namespace bookkeeping (usage, role, last opened); filled by the read cache. */
  meta: { key: string; value: { ns: string } & Record<string, unknown> };
  /** Per-user non-extractable `CryptoKey`s for the value cipher (§4.5, part B). */
  'device-keys': { key: string; value: { userId: string; key: CryptoKey } };
}

/** Upper bound for a prefix key range. */
const HIGH = '￿';

export interface IdbAdapterOptions {
  /** Database name; tests use their own. */
  readonly name?: string;
  /** Database version; tests simulate an envelope upgrade. Default {@link READ_SCHEMA}. */
  readonly version?: number;
  /** Injected in tests; defaults to `navigator.storage`. */
  readonly storageManager?: Pick<StorageManager, 'estimate' | 'persist' | 'persisted'> | null;
}

/**
 * The IndexedDB adapter (web/PWA). One store `entries` keyed `[ns, key]`
 * with an index on `ns`, so a namespace wipe or usage scan reads one key
 * range, never the whole database. Transactions are short and per call.
 * An upgrade from an older {@link READ_SCHEMA} drops the read-cache rows
 * instead of migrating them: they are disposable (A1).
 */
export interface IdbAdapter extends StorageAdapter {
  /** The per-user value keys (`device-keys`), for the read cache's cipher. */
  readonly keyVault: UserKeyVault;
}

export function createIdbAdapter(opts: IdbAdapterOptions = {}): IdbAdapter {
  const name = opts.name ?? LOCAL_DB_NAME;
  let db: IDBPDatabase<LocalDb> | null = null;

  const storage = (): IdbAdapterOptions['storageManager'] => {
    if (opts.storageManager !== undefined) return opts.storageManager;
    return typeof navigator !== 'undefined' && navigator.storage ? navigator.storage : null;
  };

  const handle = (): IDBPDatabase<LocalDb> => {
    if (!db) throw new Error('Local store is not open');
    return db;
  };

  const nsRange = (prefix: string) => IDBKeyRange.bound(prefix, prefix + HIGH);

  /** The narrowest `ns` index range covering a selector. */
  const rangeFor = (selector?: NamespaceSelector): IDBKeyRange | undefined => {
    if (!selector || 'all' in selector) return undefined;
    const user = `u/${encodeURIComponent(selector.userId)}/`;
    if (selector.businessId === undefined) return nsRange(user);
    return nsRange(`${user}b/${encodeURIComponent(selector.businessId)}/`);
  };

  const strip = (row: Row): StoredEntry => {
    const { ns: _ns, key: _key, ...entry } = row;
    return entry;
  };

  return {
    kind: 'idb',
    durable: false,
    // Values are sealed by the read cache's per-user AES-GCM key (§9.3).
    atRest: 'webcrypto-values',

    keyVault: {
      async get(userId) {
        return (await handle().get('device-keys', userId))?.key;
      },
      async put(userId, key) {
        await handle().put('device-keys', { userId, key });
      },
      async delete(userId) {
        await handle().delete('device-keys', userId);
      },
    },

    async open() {
      if (db) return;
      if (typeof indexedDB === 'undefined') throw new Error('IndexedDB is unavailable');
      db = await openDB<LocalDb>(name, opts.version ?? READ_SCHEMA, {
        upgrade(database, oldVersion) {
          if (oldVersion > 0 && database.objectStoreNames.contains('entries')) {
            database.deleteObjectStore('entries');
          }
          const entries = database.createObjectStore('entries', { keyPath: ['ns', 'key'] });
          entries.createIndex('ns', 'ns');
          if (!database.objectStoreNames.contains('meta')) {
            database.createObjectStore('meta', { keyPath: 'ns' });
          }
          if (!database.objectStoreNames.contains('device-keys')) {
            database.createObjectStore('device-keys', { keyPath: 'userId' });
          }
        },
        blocking() {
          // A newer tab wants to upgrade: let it.
          db?.close();
          db = null;
        },
      });
    },

    async close() {
      db?.close();
      db = null;
    },

    async get(ns, key) {
      const row = await handle().get('entries', [namespaceKey(ns), key]);
      return row ? strip(row) : undefined;
    },

    async getMany(ns, keys) {
      const tx = handle().transaction('entries');
      const nsKey = namespaceKey(ns);
      const rows = await Promise.all(keys.map((k) => tx.store.get([nsKey, k])));
      await tx.done;
      return rows.map((r) => (r ? strip(r) : undefined));
    },

    async set(ns, key, entry) {
      await handle().put('entries', { ...entry, ns: namespaceKey(ns), key });
    },

    async setMany(ns, entries) {
      const tx = handle().transaction('entries', 'readwrite');
      const nsKey = namespaceKey(ns);
      await Promise.all([
        ...entries.map(([key, entry]) => tx.store.put({ ...entry, ns: nsKey, key })),
        tx.done,
      ]);
    },

    async delete(ns, key) {
      await handle().delete('entries', [namespaceKey(ns), key]);
    },

    async keys(ns, prefix = '') {
      const keys = await handle().getAllKeysFromIndex('entries', 'ns', namespaceKey(ns));
      return keys
        .map((k) => k[1])
        .filter((k) => k.startsWith(prefix))
        .sort();
    },

    async clear(selector) {
      const tx = handle().transaction(['entries', 'meta'], 'readwrite');
      let entries = 0;
      let cursor = await tx.objectStore('entries').index('ns').openCursor(rangeFor(selector));
      while (cursor) {
        if (selectorMatches(selector, cursor.value.ns)) {
          await cursor.delete();
          entries += 1;
        }
        cursor = await cursor.continue();
      }
      let meta = await tx.objectStore('meta').openCursor();
      while (meta) {
        if (selectorMatches(selector, meta.value.ns)) await meta.delete();
        meta = await meta.continue();
      }
      await tx.done;
      // A whole user (sign-out, identity switch): crypto-shred their value
      // key too, so a wipe interrupted halfway leaves only unreadable rows.
      if ('all' in selector) {
        await handle().clear('device-keys');
      } else if (selector.businessId === undefined && selector.area === undefined) {
        await handle().delete('device-keys', selector.userId);
      }
      return { entries };
    },

    async usage(selector): Promise<Usage> {
      let bytes = 0;
      let entries = 0;
      let cursor = await handle()
        .transaction('entries')
        .store.index('ns')
        .openCursor(rangeFor(selector));
      while (cursor) {
        if (!selector || selectorMatches(selector, cursor.value.ns)) {
          bytes += cursor.value.bytes;
          entries += 1;
        }
        cursor = await cursor.continue();
      }
      return { bytes, entries };
    },

    async quota() {
      const sm = storage();
      if (!sm) return null;
      try {
        const [estimate, persisted] = await Promise.all([sm.estimate(), sm.persisted()]);
        return { usage: estimate.usage ?? 0, quota: estimate.quota ?? 0, persisted };
      } catch {
        return null;
      }
    },

    async requestPersistence() {
      const sm = storage();
      if (!sm) return false;
      try {
        return await sm.persist();
      } catch {
        return false;
      }
    },
  };
}
